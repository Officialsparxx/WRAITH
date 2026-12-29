"""Check a locally built ZIP, its expanded files and the offline examples.

Only run against your own build. A package and its bundled checksums cannot
authenticate each other. Never dispatch arbitrary requests from the package.
"""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


def require(condition, description):
    if not condition:
        raise ValueError(description)


def check_files(folder):
    archive = folder.with_name(folder.name + ".zip")
    checksum = archive.with_name(archive.name + ".sha256")
    expected = f"{sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n"
    require(checksum.read_bytes() == expected.encode(), "ZIP checksum mismatch")
    files = {}
    for file in folder.rglob("*"):
        require(not file.is_symlink() and file.resolve() == file, "Unexpected link in package")
        if file.is_file():
            files[file.relative_to(folder).as_posix()] = file
    require(len({name.casefold() for name in files}) == len(files), "Filename collision")
    with ZipFile(archive) as zipped:
        require(sorted(zipped.namelist()) == sorted(f"{folder.name}/{key}" for key in files),
                "ZIP members and expanded files differ")
        hashes = []
        for key in sorted(files):
            file = files[key]
            data = file.read_bytes()
            info = zipped.getinfo(f"{folder.name}/{key}")
            require(info.file_size == len(data) and zipped.read(info) == data, f"ZIP differs for {key}")
            if key != "SHA256SUMS.txt":
                hashes.append(f"{sha256(data).hexdigest()}  {key}\n")
    require(files["SHA256SUMS.txt"].read_bytes() == "".join(hashes).encode(), "File hashes differ")
    for name in ("wraith.exe", "wraith-desktop.exe"):
        require(files[name].read_bytes() == (ROOT / "target/release" / name).read_bytes(),
                f"{name} differs from local release")
    for key in ("START-HERE.md", "LICENSE", "THIRD-PARTY-NOTICES.txt", "docs/first-session.md",
                "source/README.md", "source/Cargo.lock", "source/package-lock.json"):
        require(files[key].stat().st_size > 0, f"Missing {key}")
    for key, file in files.items():
        if key.startswith("source/"):
            origin = ROOT / key.removeprefix("source/")
            require(origin.read_bytes() == file.read_bytes(), f"Source changed since packaging: {key}")
    print(f"PASS {len(files)} expanded files, ZIP, source snapshot, release executables and hashes")


def check_examples(folder):
    def read(filename):
        return (folder / "examples" / filename).read_text("utf-8")

    def call(command, *, expected_exit=0, **args):
        request = dict(protocolVersion=1, command=command, args=args)
        response = subprocess.run(
            [str(folder / "wraith.exe"), "request"], input=json.dumps(request).encode(),
            cwd=folder, timeout=15, stdout=subprocess.PIPE, check=False,
        )
        require(response.returncode == expected_exit, f"Unexpected exit for {command}")
        reply = json.loads(response.stdout)
        require(reply["ok"] is True, f"Command failed: {command}")
        return reply["result"]

    replay = json.loads(read("replay.request.json"))
    require(replay == dict(protocolVersion=1, command="obd.replay", args={"scenario": "vpw-key-on"}),
            "Unexpected offline request")
    log = read("key-on.log.json")
    require(call("obd.replay", scenario="vpw-key-on") == json.loads(log), "Key-on example differs")
    key_on = call("obd.review", text=log)
    require((key_on["validObservations"], key_on["missingObservations"]) == (48, 12),
            "Unexpected key-on counts")
    missing = call("obd.review", text=read("missing.ndjson"))
    require((missing["coverage"]["pairs"], missing["coverage"]["cyclesMissingPair"]) == (9, 3),
            "Unexpected stream coverage")
    call("obd.review_status", text=read("emissions.json"))
    saved = call("obd.review_discovery", text=read("discovery.json"))
    require(saved["supportPayloadsChecked"] and saved["calibrationIdCount"] == 1
            and saved["emissionsIncluded"] and not saved["identityVerified"],
            "Discovery summary did not match the example")
    proposal = read("demo.proposal.json")
    review = call("map.review_proposal", project=json.loads(read("demo.wraith.json")), text=proposal)
    require(review == json.loads(proposal) and len(review["changes"]) == 2 and not review["applied"],
            "Proposal did not match")
    before = (folder / "examples/surface.bin").read_bytes()
    after = (folder / "examples/changed.bin").read_bytes()
    definition = json.loads(read("surface.definition.json"))
    preview = call("firmware.decode", bytes=list(before), definition=definition)
    fixture = json.loads((folder / "source/src/diagnostics/table.json").read_text("utf-8"))
    require(preview == fixture["preview"], "Decoded table does not match its example")
    diff = call("firmware.compare", baselineHex=before.hex(), candidateHex=after.hex())
    require(diff["changedBytes"] == 2, "Expected two changed bytes")
    manifest = json.loads(read("surface.manifest.json"))
    require(call("backup.verify", manifest=manifest, bytes=list(before))["matches"],
            "The original file should match")
    mismatch = call("backup.verify", expected_exit=1, manifest=manifest, bytes=list(after))
    require(not mismatch["matches"], "A changed file should fail verification")
    print("PASS packaged CLI, both log formats, status, two-cell proposal, table, diff and manifest")


if __name__ == "__main__":
    if not os.environ.get("WRAITH_BIN_DIR"):
        raise SystemExit("Set WRAITH_BIN_DIR to the expanded directory from npm run package:windows.")
    package = Path(os.environ["WRAITH_BIN_DIR"]).resolve(strict=True)
    require(package.parent == (ROOT / "artifacts").resolve(), "Expected a local build in artifacts/")
    check_files(package)
    check_examples(package)
