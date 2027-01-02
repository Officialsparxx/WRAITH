"""Optional offline interoperability check. Use a trusted local sibling checkout.

Compiles just the native Link command parser and its pipe test. No ESP SDK or
serial port. The standard WRAITH tests are self-contained without this step.
"""
from pathlib import Path
import argparse
import json
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
COMMANDS = [b"ATZ", b"ATI", b"ATM0", b"ATE0", b"ATL0", b"ATS1", b"ATH1", b"ATTP2", b"ATDPN"]
RX = b"ELM327-compatible WRAITH-Link RX"
FRAMES = b"48 6B 10 41 00 08 10 80 00 BB\r28 99 10 81 41 0C 00 04 B9\r"


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--link", type=Path, default=ROOT.parent / "WRAITH-Link")
    args = parser.parse_args()
    src = args.link.resolve(strict=True) / "vpw-revc/elm-serial"
    compiler = os.environ.get("CC", "clang")
    with tempfile.TemporaryDirectory(prefix="wraith-rx-") as d:
        def peer(name, source, parts, extra=()):
            exe = Path(d) / (name + ".exe")
            subprocess.run([compiler, "-std=c11", "-Wall", "-Wextra", "-Werror", *extra,
                            "-I", str(src / "firmware/main"), str(source), "-o", str(exe)],
                           check=True, timeout=60)
            return subprocess.check_output([str(exe)], input=b"\r".join(parts)+b"\r", timeout=5)

        plain = src / "tests/peer.c"
        sim = peer("sim", plain, [b"ATZ", b"ATI"], ["-DWL_TEST_PEER"])
        if sim != b"ATZ\rELM327-compatible WRAITH-Link SIM\r>ATI\rELM327-compatible WRAITH-Link SIM\r>":
            raise RuntimeError("Link simulator identity changed")
        for profile, defines in [(b"RX", []), (b"SIM", ["-DWL_TEST_PEER"])]:
            banner = b"ELM327-compatible WRAITH-Link " + profile + b" VBAT-SIM"
            result = peer(profile.decode() + "-voltage", plain, [b"ATZ", b"ATI", b"ATRV"],
                          [*defines, "-DWL_BENCH_VBAT"])
            if result != b"ATZ\r"+banner+b"\r>ATI\r"+banner+b"\r>ATRV\r12.6V\r>":
                raise RuntimeError("The simulated voltage profile lost its distinct identity")
        commands = COMMANDS + [b"ATMA", b""]
        idle = peer("idle", plain, commands)
        injected = peer("observed", ROOT / "scripts/link-rx-peer.c", commands)
        replies = [b"ATZ\r"+RX+b"\r>", b"ATI\r"+RX+b"\r>", b"ATM0\rOK\r>", b"ATE0\rOK\r>",
                   b"OK\r>", b"OK\r>", b"OK\r>", b"OK\r>", b"2\r>"]
        if idle != b"".join(replies)+b"STOPPED\r>" or injected != b"".join(replies)+FRAMES+b"STOPPED\r>":
            raise RuntimeError("Unexpected receiver startup, stream bytes or stop contract")
        capture = Path(d) / "responses.json"
        capture.write_text(json.dumps([list(x) for x in replies+[FRAMES, b"STOPPED\r>"]]), "utf8")
        env = dict(os.environ, WRAITH_LINK_RX_REPLAY=str(capture))
        subprocess.run(["cargo", "test", "--locked", "-p", "wraith-obd", "--lib", "input_monitor_has_no_vehicle_commands"],
                       cwd=ROOT, env=env, check=True, timeout=300)
        print("PASS distinct simulator, both VBAT-SIM profiles, quiet RX and traffic RX peers. Two intact frames, one bad CRC omitted, no OBD query.")


if __name__ == "__main__":
    run()
