"""Check JSON Schema 2020-12 examples against both public CLI schemas.

Requires Python 3.11+ and jsonschema 4. Tests with devices are schema-only.
Even a change to reported side effects cannot make this test open an adapter.
"""

import json
import os
import re
import subprocess
from pathlib import Path

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
BIN = Path(os.environ.get("WRAITH_BIN_DIR", ROOT / "target" / "debug"))
CLI = BIN.resolve() / ("wraith.exe" if os.name == "nt" else "wraith")


def run(mode, request=None):
    reply = subprocess.run(
        [str(CLI), mode],
        input=b"" if request is None else json.dumps(request).encode(),
        capture_output=True,
        timeout=20,
        check=False,
    )
    if mode == "stream":
        return reply.returncode, reply.stdout.decode("utf-8")
    return reply.returncode, json.loads(reply.stdout)


exit_code, schema_reply = run("schema")
assert exit_code == 0
schema = schema_reply["result"]
for key in ("requestSchema", "responseSchema"):
    Draft202012Validator.check_schema(schema[key])

requests = Draft202012Validator(schema["requestSchema"])
responses = Draft202012Validator(schema["responseSchema"])
responses.validate(schema_reply)
effects = {row["command"]: row["sideEffects"] for row in schema["commands"]}
assert len(effects) == len(schema["commands"])
seen = set()


def example(name, args=None):
    req = {"id": "schema-example", "protocolVersion": 1, "command": name}
    if args is not None:
        req["args"] = args
    requests.validate(req)
    assert not requests.is_valid({**req, "additional": 0})
    assert not requests.is_valid({**req, "args": {"unexpected": 1}})
    assert not requests.is_valid({**req, "args": []})
    seen.add(name)
    return req


def offline(name, args=None):
    assert effects[name] == "none"
    code, reply = run("request", example(name, args))
    responses.validate(reply)
    assert code == 0 and reply["ok"] and reply["id"] == "schema-example", reply.get("error")
    return reply["result"]


def check_replays():
    """Every offline scenario should have the same outcome via request and stream."""
    variants = schema["requestSchema"]["oneOf"]
    replay = next(v["properties"] for v in variants if v["properties"]["command"]["const"] == "obd.replay")
    scenarios = replay["args"]["properties"]["scenario"]["enum"]
    errors = {
        "vpw-multiple": "ambiguous_ecu", "adapter-silent": "adapter_timeout",
        "vpw-rejected": "adapter_error", "vpw-no-ecu": "no_data", "vpw-bus-busy": "adapter_status",
    }
    partial = {"vpw-corrupt": ("checksum_mismatch", 3), "vpw-reset": ("adapter_status", 4)}
    assert set(scenarios) == {"vpw", "vpw-missing", "vpw-key-on", "can", *errors, *partial}
    cases = [(s, None) for s in scenarios] + [("vpw-multiple", ecu) for ecu in ("10", "18")]
    for scenario, ecu in cases:
        args = {"scenario": scenario}
        if ecu:
            args["ecuSource"] = ecu
        request = example("obd.replay", args)
        code, reply = run("request", request)
        responses.validate(reply)
        stream_code, text = run("stream", request)
        events = [json.loads(line) for line in text.splitlines()]
        assert stream_code == code and reply["id"] == request["id"], args
        if scenario in errors and ecu is None:
            assert code == 1 and not reply["ok"] and reply["error"]["code"] == errors[scenario], args
            assert events == [reply], args
            if scenario == "vpw-bus-busy":
                assert reply["error"]["details"] == {"adapterCommand": "0100", "adapterAlert": "bus_busy"}
            continue

        assert reply["ok"] and code == int(scenario in partial), args
        result = reply["result"]
        if ecu:
            assert result["header"]["connection"]["ecuSource"] == ecu
        if scenario in partial:
            issue, count = partial[scenario]
            assert result["summary"]["issue"]["code"] == issue
            assert len(result["observations"]) == count
        assert all(e["id"] == request["id"] and e["protocolVersion"] == 1 for e in events)
        expected = [
            {"type": "session_start", "data": result["header"]},
            *({"type": "observation", "data": obs} for obs in result["observations"]),
            {"type": "session_end", "data": result["summary"]},
        ]
        assert [e["event"] for e in events] == expected, args
        review = offline("obd.review", {"text": text})
        assert review == offline("obd.review", {"text": json.dumps(reply)}), args
        assert review["complete"] == (scenario not in partial)
        if scenario == "vpw-reset":
            assert review["adapterAlert"] == "low_voltage_reset"
    print(f"PASS {len(cases)} offline JSON/NDJSON cases, including interrupted logs and both ECU choices.")


offline("schema")
assert set(offline("capabilities")["commands"]) == set(effects)
project = offline("project.create_demo")["project"]
for operation in ("project.validate", "maps.list"):
    offline(operation, {"project": project})
base = {"project": project, "mapId": project["maps"][0]["id"]}
offline("map.get", base)
edit = {"row": 0, "col": 0, "value": 67.25}
offline("map.edit", {**base, **edit})
proposal = offline("map.patch", {**base, "changes": [edit]})["proposal"]
offline("map.review_proposal", {"project": project, "text": json.dumps(proposal)})
offline("session.plan", {"mode": "dyno"})
offline("session.plan", {"mode": "closed-course"})
offline("telemetry.simulate", {"count": 2})
offline("firmware.read_plan", {"target": "buick-riviera-1997-l67"})
offline("firmware.inspect", {"name": "fixture.bin", "bytes": [1, 2]})
offline("firmware.compare", {"baselineHex": "00FEFF", "candidateHex": "00FF"})
fixture = json.loads((ROOT / "src/diagnostics/table.json").read_text(encoding="utf-8"))
offline("firmware.decode", fixture["args"])
data = [1, 2, 3]
coverage = {
    "context": {
        "vehicleLabel": "None",
        "controllerLabel": "Fixture",
        "adapterLabel": "None",
        "acquisitionTool": "Local test",
        "capturedAtUnixMs": 0,
        "source": "scripted-fixture",
    },
    "regions": [{"name": "example", "startAddress": 16, "length": len(data)}],
}
manifest = offline("backup.manifest", {**coverage, "bytes": data})
offline("backup.verify", {"manifest": manifest, "bytes": data})
assembled = offline(
    "backup.assemble",
    {**coverage, "blockSize": 16, "chunks": [{"address": 16, "bytes": data}]},
)
assert assembled["manifest"] == manifest

offline("obd.catalog")
for scenario in ("vpw-id", "vpw-unadvertised", "vpw-silent"):
    offline("obd.replay_ids", {"scenario": scenario})
code, failure = run("request", example("obd.replay_ids", {"scenario": "vpw-truncated"}))
responses.validate(failure)
assert code == 1 and not failure["ok"] and "result" not in failure
check_replays()
for scenario in ("vpw-zero", "vpw-missing", "vpw-codes", "can"):
    status = offline("obd.replay_status", {"scenario": scenario})
    offline("obd.review_status", {"text": json.dumps(status)})

# Never execute the following examples. Verify the user's supported serial
# choices at the schema boundary only, without even enumerating local ports.
discovery = offline("obd.replay")["header"]["connection"]
report = offline("obd.review_discovery", {"text": json.dumps(discovery)})
assert report["supportPayloadsChecked"] and not report["identityVerified"]
assert 12 in report["availableMeasurementPids"]
assert "ecuSource" not in report and "adapterIdentity" not in report
broken = dict(discovery, supportedPids=[])
code, failure = run("request", example("obd.review_discovery", {"text": json.dumps(broken)}))
assert code == 1 and failure["error"]["code"] == "invalid_discovery"
discovery["port"] = "SCHEMA_ONLY"
connection = {
    "port": discovery["port"],
    "expectedPortFingerprint": "a" * 64,
    "ecuSource": discovery["ecuSource"],
    "protocol": discovery["protocol"],
    "baudRate": discovery["baudRate"],
    "commandTimeoutMs": 1500,
}
selected = {"connection": connection, "expectedDiscovery": discovery}
example("adapters.list")
assert not requests.is_valid({"protocolVersion": 1, "command": "obd.adapter",
                              "args": {"connection": {**connection, "expectedPortFingerprint": "bad"}}})
example("obd.adapter", {"connection": connection})
once = {"connection": {"port": "MOCK", "expectedPortFingerprint": "a" * 64, "protocol": "j1850-vpw"},
        "expectedAdapterIdentity": "ELM327 v2.3"}
example("obd.vpw_check", once)
rx = {**once, "expectedAdapterIdentity": "ELM327-compatible WRAITH-Link RX", "seconds": 30}
example("obd.link_monitor", rx)
for bad in ({"seconds": 0}, {"seconds": 61}, {"expectedAdapterIdentity": "ELM327-compatible WRAITH-Link SIM"},
            {"connection": {**rx["connection"], "baudRate": 115200}}):
    assert not requests.is_valid({"protocolVersion": 1, "command": "obd.link_monitor", "args": {**rx, **bad}})
for detail in ({"kind": "current", "pid": 12}, {"kind": "pending"}, {"kind": "freeze-index"},
               {"kind": "freeze-value", "pid": 12, "trigger": 768}):
    example("obd.vpw_detail", {**selected, "request": detail})
for bad in ({"kind": "pending", "data": "00"}, {"kind": "current", "pid": 32}, {"kind": "write"},
            {"kind": "freeze-value", "pid": 2, "trigger": 768}, {"kind": "freeze-value", "pid": 12, "trigger": 0}):
    assert not requests.is_valid({"protocolVersion": 1, "command": "obd.vpw_detail",
                                  "args": {**selected, "request": bad}})
for invalid in ({"protocol": "auto"}, {"expectedPortFingerprint": None}, {"ecuSource": "10"}):
    assert not requests.is_valid({"protocolVersion": 1, "command": "obd.vpw_check",
                                  "args": {**once, "connection": {**once["connection"], **invalid}}})
example("obd.probe", {"connection": connection, "expectedAdapterIdentity": discovery["adapterIdentity"]})
example("obd.status", selected)
example("obd.calibration_ids", selected)
example("obd.read", {**selected, "pids": [12, 5]})
example("obd.log", {**selected, "config": {"pids": [12, 5], "cycles": 2}})
assert not requests.is_valid({"protocolVersion": 1, "command": "obd.status", "args": {"connection": connection}})
assert not requests.is_valid({"protocolVersion": 1, "command": "obd.replay", "args": {"connection": connection}})
assert not requests.is_valid({"protocolVersion": 1, "command": "obd.read", "args": {**selected, "pids": [12, 12]}})
assert seen == set(effects), seen ^ set(effects)
assert {name for name, action in effects.items() if action != "none"} == {
    "adapters.list", "obd.adapter", "obd.vpw_check", "obd.link_monitor", "obd.vpw_detail", "obd.probe", "obd.status", "obd.calibration_ids", "obd.log", "obd.read",
}
invalid = {"protocolVersion": 1, "command": "obd.replay", "args": {"scenario": "bogus"}}
assert not requests.is_valid(invalid)
code, failure = run("request", invalid)
responses.validate(failure)
assert code == 1 and not failure["ok"]

# Check documented protocol requests without dispatching them. A published
# example can contain a real connection command and a placeholder COM port.
count = 0
for document in [ROOT / "README.md", *sorted((ROOT / "docs").glob("*.md"))]:
    raw = document.read_text("utf-8")
    for block in re.findall(r"^```json[ \t]*\n(.*?)\n```[ \t]*$", raw, re.MULTILINE | re.DOTALL):
        item = json.loads(block)
        if isinstance(item, dict) and "command" in item:
            assert requests.is_valid(item), f"{document.name} example for {item['command']}"
            count += 1
assert count > 0, "No documentation requests found"
print(f"PASS {count} documented JSON requests, validation only.")
print(f"PASS {len(seen)} command schemas, reply envelopes and side-effect declarations. No ports accessed.")
