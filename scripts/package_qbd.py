"""Build a bench probe from an explicit source list. No capture data or binaries."""
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
FILES = {
    "__main__.py": "scripts/qbd_probe.py",
    "qbd_linux.py": "scripts/qbd_linux.py",
    "qbd_windows.py": "scripts/qbd_windows.py",
    "README.md": "docs/qbd-usb.md",
    "LICENSE": "LICENSE",
}


def bundle(sources):
    result = BytesIO()
    with ZipFile(result, "w") as archive:
        for name, source in FILES.items():
            archive.writestr(ZipInfo(name), sources["source/" + source])
    return result.getvalue()


if __name__ == "__main__":
    data = bundle({"source/" + path: (ROOT / path).read_bytes() for path in FILES.values()})
    folder = ROOT / "artifacts"
    folder.mkdir(exist_ok=True)
    if folder.resolve() != folder:
        raise RuntimeError("Expected a local artifacts directory.")
    dest = folder / "WRAITH-QBD.pyz"
    if not dest.exists():
        with dest.open("xb") as file:
            file.write(data)
    if dest.is_symlink() or dest.read_bytes() != data:
        raise FileExistsError("A different QBD bundle exists. Keep it separate before rebuilding.")
    print("Verified artifacts/WRAITH-QBD.pyz")
