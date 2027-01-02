"""Linux usbfs backend for the QBD 0918:7104 USB-only identity check."""

import ctypes as ct
import errno
import os
import platform
import stat
import sys
from contextlib import contextmanager
from pathlib import Path


# linux/usbdevice_fs.h, 64-bit x86 and AArch64 ioctl encodings.
_BULK = 0xC0185502
_CLAIM = 0x8004550F
_RELEASE = 0x80045510
_DEVICES = Path("/sys/bus/usb/devices")


class _Bulk(ct.Structure):
    _fields_ = [("ep", ct.c_uint), ("length", ct.c_uint),
                ("timeout", ct.c_uint), ("data", ct.c_void_p)]


def _require_clean_boot():
    if (sys.platform != "linux" or platform.machine() not in ("x86_64", "aarch64")
            or sys.byteorder != "little" or ct.sizeof(_Bulk) != 24):
        raise RuntimeError("Use native 64-bit x86 or ARM Linux for the USB test.")
    # cdc_acm sends SET_LINE_CODING during probe, even before a tty opens.
    args = Path("/proc/cmdline").read_text().split()
    if "--" in args:
        args = args[:args.index("--")]
    blocks = [arg.split("=", 1)[1] for arg in args if arg.startswith("module_blacklist=")]
    if (len(blocks) != 1 or "cdc_acm" not in blocks[0].split(",")
            or Path("/sys/module/cdc_acm").exists()
            or Path("/sys/bus/usb/drivers/cdc_acm").exists()):
        raise RuntimeError("Boot once with module_blacklist=cdc_acm before connecting the adapter.")


def inspect_target() -> Path:
    """Read cached Linux metadata only. Never disconnect an existing owner."""
    try:
        _require_clean_boot()
        candidates = [d for d in _DEVICES.iterdir() if ":" not in d.name
                      and (d / "idVendor").read_text().strip() == "0918"
                      and (d / "idProduct").read_text().strip() == "7104"]
        if len(candidates) != 1:
            raise RuntimeError("Connect exactly one 0918:7104 adapter, USB end only.")
        device = candidates[0]
        if ((device / "bcdDevice").read_text().strip() != "0100"
                or (device / "bConfigurationValue").read_text().strip() != "1"):
            raise RuntimeError("Expected QBD revision 0100 and active configuration 1.")
        for index in (0, 1):
            interface = device / f"{device.name}:1.{index}"
            if any(entry.name == "driver" for entry in interface.iterdir()):
                raise RuntimeError("A USB interface is occupied. No driver was detached.")
        bus = int((device / "busnum").read_text())
        address = int((device / "devnum").read_text())
        if not (1 <= bus <= 255 and 1 <= address <= 127):
            raise RuntimeError("Unexpected USB address.")
        return Path(f"/dev/bus/usb/{bus:03d}/{address:03d}")
    except (OSError, ValueError):
        raise RuntimeError("Could not verify Linux USB inventory and boot settings.") from None


def _ioctl(fd, request, arg):
    # Make exactly one libc call. Some fcntl wrappers retry on interruption.
    call = ct.CDLL(None, use_errno=True).ioctl
    call.argtypes = [ct.c_int, ct.c_ulong, ct.c_void_p]
    result = call(fd, request, ct.byref(arg))
    if result < 0:
        code = ct.get_errno()
        raise OSError(code, os.strerror(code))
    return result


class _Data:
    def __init__(self, fd):
        self._fd = fd
        self._attempted = False

    def read(self, timeout_ms: int) -> bytes | None:
        if type(timeout_ms) is not int or not 1 <= timeout_ms <= 5000:
            raise RuntimeError("Read timeout must be 1 to 5000 ms.")
        packet = ct.create_string_buffer(64)
        try:
            count = _ioctl(self._fd, _BULK, _Bulk(0x81, 64, timeout_ms, ct.addressof(packet)))
        except OSError as exc:
            if exc.errno == errno.ETIMEDOUT:
                return None
            raise
        return packet.raw[:count]

    def write_identity(self) -> int:
        if self._attempted:
            raise RuntimeError("Only one identity write is allowed.")
        self._attempted = True
        packet = ct.create_string_buffer(b"ATI\r", 4)
        return _ioctl(self._fd, _BULK, _Bulk(0x01, 4, 500, ct.addressof(packet)))


@contextmanager
def open_target(path: Path, expected: bytes):
    """Check the opened device's cached descriptors, then claim data interface 1."""
    if len(expected) != 85 or expected[8:14] != b"\x18\x09\x04\x71\x00\x01":
        raise RuntimeError("Expected the recorded QBD descriptors.")
    if inspect_target() != path:
        raise RuntimeError("USB target changed before open.")
    try:
        fd = os.open(path, os.O_RDWR | os.O_CLOEXEC | os.O_NOFOLLOW)
    except OSError as exc:
        raise OSError(exc.errno, "Cannot open QBD. Check USB permissions and connection.") from None
    try:
        info = os.fstat(fd)
        if not stat.S_ISCHR(info.st_mode) or os.major(info.st_rdev) != 189:
            raise RuntimeError("Expected a Linux USB device node.")
        if os.read(fd, len(expected) + 1) != expected:
            raise RuntimeError("USB descriptors differ from the recorded QBD.")
        interface = ct.c_uint(1)
        io = _Data(fd)
        _ioctl(fd, _CLAIM, interface)
        try:
            yield io
        finally:
            io._fd = -1
            _ioctl(fd, _RELEASE, interface)
    finally:
        os.close(fd)
