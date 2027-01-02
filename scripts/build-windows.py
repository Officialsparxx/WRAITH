"""Build both Windows executables with embedded assets and remapped source locations."""
import json
import os
from pathlib import Path
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parent.parent
TARGET = "x86_64-pc-windows-gnu" if os.environ.get("WRAITH_GNU_BUILD") == "1" else "x86_64-pc-windows-msvc"


def main():
    os.chdir(ROOT)
    host = subprocess.check_output(["rustc", "-vV"], text=True)
    if f"host: {TARGET}" not in host.splitlines():
        raise SystemExit(f"Use the {TARGET} Rust toolchain for the portable package.")
    version = tomllib.loads(Path("Cargo.toml").read_text("utf-8"))["workspace"]["package"]["version"]
    for file in ("package.json", "src-tauri/tauri.conf.json"):
        if json.loads(Path(file).read_text("utf-8"))["version"] != version:
            raise SystemExit(f"Check the version in {file}. Expected {version}.")

    env = os.environ.copy()
    # Thin LTO and Windows metadata compete for memory on smaller laptops.
    env.setdefault("CARGO_BUILD_JOBS", "4")
    flags = (env["CARGO_ENCODED_RUSTFLAGS"].split("\x1f")
             if env.get("CARGO_ENCODED_RUSTFLAGS") else env.get("RUSTFLAGS", "").split())
    # rustc resolves the last matching prefix first. Include both separator styles.
    home = Path.home()
    for folder, alias in (
        (home, "/builder"),
        (Path(env.get("CARGO_HOME", home / ".cargo")), "/cargo"),
        (Path(env.get("RUSTUP_HOME", home / ".rustup")), "/rustup"),
        (ROOT, "/wraith"),
    ):
        for prefix in dict.fromkeys((str(folder.resolve()), folder.resolve().as_posix())):
            flags.append(f"--remap-path-prefix={prefix}={alias}")
    env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(flags)
    subprocess.run([
        "cargo", "build", "--release", "--locked", "--target-dir", "target",
        "-p", "wraith-desktop", "-p", "wraith-cli",
        "--features", "wraith-desktop/custom-protocol",
    ], check=True, env=env)
    for name in ("wraith-desktop.exe", "wraith.exe"):
        data = Path("target", "release", name).read_bytes().lower()
        for path in (home, ROOT):
            for prefix in (str(path), path.as_posix()):
                for encoding in ("utf-8", "utf-16-le"):
                    if prefix.lower().encode(encoding) in data:
                        raise SystemExit(f"{name} contains a local profile or workspace path.")
    Path("target/release/wraith-build-target.txt").write_text(TARGET + "\n", encoding="ascii")


if __name__ == "__main__":
    main()
