"""Produce a local, unsigned portable build with sources and offline practice data.

Run via npm run package:windows on a Windows x64 host with Python 3.11+.
The source allowlist deliberately excludes logs, private settings, target and artifacts.
"""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
from package_qbd import bundle as qbd_bundle

ROOT = Path(__file__).resolve().parents[1]
RELEASE = ROOT / "target/release"
GNU = "x86_64-pc-windows-gnu"
TARGET = GNU if os.environ.get("WRAITH_GNU_BUILD") == "1" else "x86_64-pc-windows-msvc"
SOURCE_FILES = (
    ".editorconfig", ".gitattributes", ".gitignore", ".prettierignore", ".prettierrc.json",
    ".github/workflows/ci.yml", "Cargo.lock", "Cargo.toml", "CONTRIBUTING.md",
    "LICENSE", "README.md", "Check-OBD.cmd", "Trace-QBD.cmd", "Identify-QBD.cmd", "Ready-QBD.cmd",
    "USB-Headers.cmd", "USB-Data.cmd", "USB-Rate.cmd",
    "index.html", "package.json", "package-lock.json",
    "playwright.config.ts", "tsconfig.json", "vite.config.ts",
    "crates/*/Cargo.toml", "crates/*/src/*.rs", "crates/wraith-obd/src/elm/*.rs", "crates/*/tests/*.rs", "crates/wraith-obd/src/mode01.json", "crates/wraith-obd/src/vpw-fields.json",
    "tests/link-capture.test.mjs",
    "scripts/*.py", "scripts/*.mjs", "scripts/link-rx-peer.c", "scripts/check-obd.ps1", "scripts/PortTrace.cs", "scripts/test-obd.ps1",
    "scripts/trace-usb.ps1", "scripts/read-qbd-trace.ps1",
    "tests/e2e/*.ts",
    "src/**/*.ts", "src/**/*.tsx", "src/**/*.css", "src/session-plans.json",
    "src/diagnostics/catalog.json", "src/diagnostics/examples.json", "src/diagnostics/ids.json",
    "src/diagnostics/synthetic-codes.json", "src/diagnostics/synthetic-snapshots.json", "src/diagnostics/read-plan.json", "src/diagnostics/status.json", "src/diagnostics/table.json",
    "public/favicon.svg", "public/licenses/*.txt",
    "src-tauri/Cargo.toml", "src-tauri/build.rs", "src-tauri/tauri.conf.json",
    "src-tauri/src/*.rs", "src-tauri/icons/icon.ico", "src-tauri/icons/icon.png",
    "src-tauri/capabilities/main.json", "docs/*.md", "docs/editor.png",
    "licenses/*.txt", "licenses/README.md",
)
LICENSE = re.compile(r"^(licen[cs]e|copying|unlicense|notice|copyright)", re.I)


def digest(data):
    return sha256(data).hexdigest()


def pretty(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def sources():
    out = {}
    for pattern in SOURCE_FILES:
        paths = sorted(ROOT.glob(pattern))
        if not paths:
            raise ValueError(f"Missing source fixture or package file: {pattern}")
        for path in paths:
            if path.is_symlink() or path.resolve() != path or not path.is_file():
                raise ValueError(f"Expected a regular source file: {path}")
            key = path.relative_to(ROOT).as_posix()
            data = path.read_bytes()
            out["source/" + key] = data
            if key in ("LICENSE", "Check-OBD.cmd", "Trace-QBD.cmd", "Identify-QBD.cmd", "Ready-QBD.cmd",
                       "USB-Headers.cmd", "USB-Data.cmd", "USB-Rate.cmd", "scripts/trace-usb.ps1",
                       "scripts/read-qbd-trace.ps1", "scripts/check-obd.ps1", "scripts/PortTrace.cs") or key.startswith("docs/"):
                out[key] = data
    out["WRAITH-QBD.pyz"] = qbd_bundle(out)
    return out


def notices(out):
    metadata = json.loads(subprocess.check_output([
        "cargo", "metadata", "--format-version", "1", "--locked", "--offline",
        "--filter-platform", TARGET, "--features", "wraith-desktop/custom-protocol",
    ]))
    locked = tomllib.loads(Path("Cargo.lock").read_text("utf-8"))["package"]
    hashes = {(p["name"], p["version"]): p["checksum"] for p in locked if "checksum" in p}
    crates = sorted((p for p in metadata["packages"] if p["source"]),
                    key=lambda p: (p["name"], p["version"]))
    dirs = {p["name"]: Path(p["manifest_path"]).parent for p in crates}
    lines = [
        "WRAITH  |  Third-party notices",
        "Includes build dependencies and optional license alternatives.",
        "WRAITH source and its build instructions are in source/. See LICENSE.",
        "Included MPL component sources are unmodified registry archives in mpl-source/.",
        "See source/licenses/README.md for the Windows loader and supplemental notices.",
        "",
    ]
    texts = {}

    def add(title, url, files):
        if not files:
            raise ValueError(f"License text missing for {title}")
        lines.extend([title, url])
        for path in files:
            body = path.read_text("utf-8-sig").replace("\r\n", "\n").strip()
            if not body:
                raise ValueError(f"Empty notice: {path}")
            number = texts.setdefault(body, len(texts) + 1)
            lines.append(f"  {path.name}  [Text {number}]")
        lines.append("")

    def texts_in(folder):
        return sorted(p for p in folder.iterdir() if p.is_file() and LICENSE.match(p.name))

    for package in crates:
        name, version, license_id = (package[k] for k in ("name", "version", "license"))
        folder = Path(package["manifest_path"]).parent
        files = texts_in(folder)
        if not files:
            if name in ("webview2-com", "webview2-com-macros", "webview2-com-sys"):
                files = [Path("licenses/webview2-rs-MIT.txt")]
            elif name == "selectors":
                files = [dirs["cssparser"] / "LICENSE"]
            elif name == "alloc-stdlib":
                files = [dirs["alloc-no-stdlib"] / "LICENSE"]
        url = f"https://crates.io/api/v1/crates/{name}/{version}/download"
        add(f"Cargo  {name} {version}  ({license_id})", url, files)
        if "MPL" in (license_id or ""):
            archive = folder.parents[2] / "cache" / folder.parent.name / f"{name}-{version}.crate"
            data = archive.read_bytes()
            if digest(data) != hashes[name, version]:
                raise ValueError(f"Checksum mismatch for {archive.name}")
            out["mpl-source/" + archive.name] = data

    loader = dirs["webview2-com-sys"] / "x64/WebView2LoaderStatic.lib"
    if digest(loader.read_bytes()) != "89c6b872783b8f6c3cedbff618adb42082d455c615453ae10cfc753f1e8f25d8":
        raise ValueError("Recheck the WebView2 loader version and notices after upgrading.")
    if TARGET == GNU:
        dynamic = loader.with_name("WebView2Loader.dll").read_bytes()
        if digest(dynamic) != "86545b66cdb0603bc26b626fb9ad610cb6e71f28d468f5ea66df23b03dda96d5":
            raise ValueError("Recheck the x64 WebView2 DLL and notices after upgrading.")
        out["WebView2Loader.dll"] = dynamic
    add("Microsoft WebView2 loader x64 1.0.3800.47",
        "https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47",
        sorted(Path("licenses").glob("WebView2Loader-*.txt")))

    packages = json.loads(Path("package-lock.json").read_text("utf-8"))["packages"]
    for key, package in sorted(packages.items()):
        if not key or package.get("dev"):
            continue
        folder = Path(key)
        installed = json.loads((folder / "package.json").read_text("utf-8"))
        if package["version"] != installed["version"]:
            raise ValueError(f"Reinstall dependencies with npm ci before packaging {key}.")
        add(f"npm  {installed['name']} {installed['version']}  ({package['license']})",
            package["resolved"], texts_in(folder))
    for body, number in texts.items():
        lines.extend(["=" * 64, f"Text {number}", "", body, ""])
    out["THIRD-PARTY-NOTICES.txt"] = "\n".join(lines).encode()


def examples(out):
    def run(name, args, mode="request"):
        request = {"protocolVersion": 1, "command": name, "args": args}
        if name not in {"project.create_demo", "map.patch", "map.review_proposal", "obd.replay",
                        "obd.replay_status", "obd.replay_ids", "obd.review_discovery", "obd.review", "obd.review_status", "firmware.decode",
                        "backup.manifest", "backup.verify", "firmware.compare"}:
            raise ValueError("Only explicit offline examples are permitted.")
        raw = subprocess.check_output([str(RELEASE / "wraith.exe"), mode], input=pretty(request), timeout=20)
        return raw if mode == "stream" else json.loads(raw)["result"]

    def save(key, value):
        out["examples/" + key] = value if isinstance(value, bytes) else pretty(value)

    samples = json.loads(out["source/src/diagnostics/synthetic-snapshots.json"])
    for key in ("all", "short", "status"):
        save(f"synthetic-{key}.snapshot.tsv", samples[key].encode("ascii"))

    fragments = json.loads(out["source/src/diagnostics/synthetic-codes.json"])
    for key in ("empty", "one", "two", "three"):
        save(f"synthetic-{key}.codes.tsv", fragments[key].encode("ascii"))
    project = run("project.create_demo", {})["project"]
    save("demo.wraith.json", project)
    proposal = run("map.patch", {
        "project": project, "mapId": project["maps"][0]["id"],
        "changes": [{"row": 0, "col": 0, "value": 67.25}, {"row": 0, "col": 1, "value": 67.5}],
    })["proposal"]
    run("map.review_proposal", {"project": project, "text": pretty(proposal).decode()})
    save("demo.proposal.json", proposal)
    log = run("obd.replay", {"scenario": "vpw-key-on"})
    run("obd.review", {"text": pretty(log).decode()})
    save("key-on.log.json", log)
    stream = run("obd.replay", {"scenario": "vpw-missing"}, "stream")
    run("obd.review", {"text": stream.decode()})
    save("missing.ndjson", stream)
    status = run("obd.replay_status", {"scenario": "vpw-codes"})
    run("obd.review_status", {"text": pretty(status).decode()})
    save("emissions.json", status)
    ids = run("obd.replay_ids", {"scenario": "vpw-id"})
    evidence = {"schemaVersion": 2, "artifactType": "wraith-discovery",
                "discovery": ids["connection"], "adapter": None,
                "calibration": ids, "emissions": status}
    run("obd.review_discovery", {"text": pretty(evidence).decode()})
    save("discovery.json", evidence)
    save("replay.request.json", {"protocolVersion": 1, "command": "obd.replay",
                                "args": {"scenario": "vpw-key-on"}})

    fixture = json.loads(Path("src/diagnostics/table.json").read_text("utf-8"))
    args = fixture["args"]
    if run("firmware.decode", args) != fixture["preview"]:
        raise ValueError("The checked-in table fixture disagrees with the release build.")
    data = bytes(args["bytes"])
    changed = bytearray(data)
    changed[8] ^= 1
    changed[34] ^= 2
    comparison = run("firmware.compare", {"baselineHex": data.hex(), "candidateHex": changed.hex()})
    if comparison["changedBytes"] != 2:
        raise ValueError("The comparison should find two changes.")
    save("surface.bin", data)
    save("changed.bin", bytes(changed))
    save("surface.definition.json", args["definition"])
    manifest = run("backup.manifest", {
        "context": {
            "vehicleLabel": "None", "controllerLabel": "Synthetic surface",
            "adapterLabel": "None", "acquisitionTool": "WRAITH fixture generator",
            "capturedAtUnixMs": 0, "source": "scripted-fixture",
        },
        "regions": [{"name": "Example file", "startAddress": 0, "length": len(data)}],
        "bytes": list(data),
    })
    if not run("backup.verify", {"manifest": manifest, "bytes": list(data)})["matches"]:
        raise ValueError("Manifest failed verification.")
    save("surface.manifest.json", manifest)


def assemble(name, out):
    # Stage only in this workspace and refuse to overwrite a previous portable build.
    artifacts = ROOT / "artifacts"
    artifacts.mkdir(exist_ok=True)
    dest = artifacts / name
    if artifacts.resolve() != artifacts:
        raise ValueError("Expected a local artifacts folder.")
    if any((artifacts / (name + suffix)).exists() for suffix in ("", ".zip", ".zip.sha256")):
        raise FileExistsError(f"{name} is already present.")
    for key, data in out.items():
        for prefix in (str(Path.home()), Path.home().as_posix(), str(ROOT), ROOT.as_posix()):
            if any(prefix.lower().encode(enc) in data.lower() for enc in ("utf-8", "utf-16-le")):
                raise ValueError(f"Local build path present in {key}")
    out["SHA256SUMS.txt"] = "".join(
        f"{digest(data)}  {key}\n" for key, data in sorted(out.items())
    ).encode()
    with tempfile.TemporaryDirectory(dir=artifacts, prefix=".pack-") as tmp:
        folder, archive = Path(tmp) / name, Path(tmp) / f"{name}.zip"
        with ZipFile(archive, "x") as zipped:
            for key, data in sorted(out.items()):
                file = folder / key
                file.parent.mkdir(exist_ok=True, parents=True)
                file.write_bytes(data)
                info = ZipInfo(f"{name}/{key}", date_time=(2026, 1, 1, 0, 0, 0))
                info.compress_type = ZIP_DEFLATED
                zipped.writestr(info, data)
        with ZipFile(archive) as zipped:
            for key, data in out.items():
                if data != zipped.read(f"{name}/{key}") or data != (folder / key).read_bytes():
                    raise ValueError(f"Package verification failed for {key}.")
        sha = digest(archive.read_bytes())
        checksum = Path(tmp) / f"{name}.zip.sha256"
        checksum.write_bytes(f"{sha}  {name}.zip\n".encode())
        folder.rename(dest)
        archive.rename(artifacts / archive.name)
        checksum.rename(artifacts / checksum.name)
    print(f"Verified {len(out)} files. SHA-256 {sha}")
    print(f"Portable build: {dest}")


def main():
    os.chdir(ROOT)
    if (RELEASE / "wraith-build-target.txt").read_text("ascii").strip() != TARGET:
        raise ValueError("Rebuild the desktop and CLI for the selected Windows toolchain.")
    out = sources()
    out["BUILD-TARGET.txt"] = (TARGET + "\n").encode("ascii")
    for exe in ("wraith-desktop.exe", "wraith.exe"):
        out[exe] = (RELEASE / exe).read_bytes()
    notices(out)
    examples(out)
    out["START-HERE.md"] = out["docs/start-here.md"]
    out["NEXT-VISIT.md"] = out["docs/next-visit.md"]
    out["WRAITH-Diagnostics.html"] = (ROOT / "artifacts/WRAITH-Diagnostics.html").read_bytes()
    version = tomllib.loads(Path("Cargo.toml").read_text("utf-8"))["workspace"]["package"]["version"]
    name = f"WRAITH-{version}-windows-x64"
    for n in range(1, 1000):
        candidate = name if n == 1 else f"{name}-{n}"
        if not any((ROOT / "artifacts" / (candidate + ext)).exists()
                   for ext in ("", ".zip", ".zip.sha256")):
            assemble(candidate, out)
            return
    raise FileExistsError("Too many versions of the portable build.")


if __name__ == "__main__":
    main()
