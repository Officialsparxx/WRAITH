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
from package_qbd import bundle as qbd_bundle, FILES as qbd_files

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
    require(files["NEXT-VISIT.md"].read_bytes() == files["docs/next-visit.md"].read_bytes(),
            "Visit guide differs from the source")
    field = files["WRAITH-Diagnostics.html"].read_bytes()
    require(field == (ROOT / "artifacts/WRAITH-Diagnostics.html").read_bytes() and
            b"connect-src 'none'" in field and b"__TAURI_INTERNALS__" not in field,
            "Field viewer differs or has unexpected network or desktop access")
    target = files["BUILD-TARGET.txt"].read_text("ascii").strip()
    require(target in ("x86_64-pc-windows-gnu", "x86_64-pc-windows-msvc"), "Unknown toolchain")
    require(target == (ROOT / "target/release/wraith-build-target.txt").read_text("ascii").strip(),
            "Build target changed since packaging")
    if target.endswith("-gnu"):
        require(sha256(files["WebView2Loader.dll"].read_bytes()).hexdigest() ==
                "86545b66cdb0603bc26b626fb9ad610cb6e71f28d468f5ea66df23b03dda96d5",
                "Wrong WebView2 loader")
    else:
        require("WebView2Loader.dll" not in files, "Unexpected dynamic loader")
    for name in ("wraith.exe", "wraith-desktop.exe"):
        require(files[name].read_bytes() == (ROOT / "target/release" / name).read_bytes(),
                f"{name} differs from local release")
    for name in ("Check-OBD.cmd", "Trace-QBD.cmd", "Identify-QBD.cmd", "Ready-QBD.cmd",
                 "USB-Headers.cmd", "USB-Data.cmd", "USB-Rate.cmd", "scripts/trace-usb.ps1", "scripts/read-qbd-trace.ps1",
                 "scripts/check-obd.ps1", "scripts/PortTrace.cs"):
        require(files[name].read_bytes() == files["source/" + name].read_bytes(),
                f"Portable {name} differs from the source snapshot")
    members = {"source/" + path: files["source/" + path].read_bytes() for path in qbd_files.values()}
    require(files["WRAITH-QBD.pyz"].read_bytes() == qbd_bundle(members),
            "QBD USB probe differs from its source files")
    for key in ("START-HERE.md", "LICENSE", "THIRD-PARTY-NOTICES.txt", "docs/first-session.md",
                "source/README.md", "source/Cargo.lock", "source/package-lock.json",
                "source/scripts/check-obd.ps1", "source/scripts/test-obd.ps1"):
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

    snapshots = json.loads((ROOT / "src/diagnostics/synthetic-snapshots.json").read_bytes())
    for key, n in (("all", 17), ("short", 3), ("status", 17)):
        data = (folder / "examples" / f"synthetic-{key}.snapshot.tsv").read_bytes()
        require(data == snapshots[key].encode("ascii") and b"\r" not in data and
                data.endswith(b"\n") and data.count(b"\n") == n + 1,
                f"Synthetic snapshot file changed: {key}")
    fragments = json.loads((ROOT / "src/diagnostics/synthetic-codes.json").read_bytes())
    for key in ("empty", "one", "two", "three"):
        data = (folder / "examples" / f"synthetic-{key}.codes.tsv").read_bytes()
        require(data == fragments[key].encode("ascii") and b"\r" not in data and
                data.endswith(b"\n") and data.count(b"\n") == 2,
                f"Synthetic code file changed: {key}")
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
