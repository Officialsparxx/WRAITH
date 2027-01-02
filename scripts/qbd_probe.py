"""Bench-only QBD USB experiment. Default operation is a passive preflight."""
import argparse
import os
import re
import subprocess
import sys
import time
from pathlib import Path

# USB descriptors observed in all three header captures. No string contents.
DEVICE = bytes.fromhex("12 01 10 01 02 00 00 08 18 09 04 71 00 01 01 02 03 01")
CONFIG = bytes.fromhex(
    "09 02 43 00 02 01 00 80 32  09 04 00 00 01 02 02 01 00 "
    "05 24 00 10 01  05 24 01 00 00  04 24 02 02  05 24 06 00 01 "
    "07 05 82 03 40 00 0a  09 04 01 00 02 0a 00 00 00 "
    "07 05 81 02 40 00 00  07 05 01 02 40 00 00"
)
DESCRIPTORS = DEVICE + CONFIG


def banner(data):
    """Accept one recognized, printable ATI line, an optional echo and a prompt."""
    body, prompt, tail = data.partition(b">")
    if not prompt or tail.strip(b" \r\n") or re.search(rb"[^\r\n\x20-\x7e]", body):
        raise RuntimeError("Unexpected ATI framing. Reply withheld.")
    lines = [s.strip() for s in re.split(rb"[\r\n]+", body) if s.strip()]
    if lines and lines[0].upper() == b"ATI":
        lines.pop(0)
    # A USB product string, status line or arbitrary OBD text isn't an ID.
    if len(lines) != 1 or not re.fullmatch(
        rb"(?:ELM(?:320|322|323|327|329)|STN[0-9]{4}|OBDII|QBD)"
        rb" *v?[0-9]{1,2}\.[0-9]{1,3}(?:\.[0-9]{1,3})?[a-z]?", lines[0], re.I
    ):
        raise RuntimeError("Unrecognized ATI response. Reply withheld.")
    return lines[0].decode("ascii")


def identify(io, report=print):
    startup = bytearray()
    quiet = 0
    for _ in range(8):
        packet = io.read(120)
        if packet is None:
            quiet += 1
            if quiet == 2:
                break
        else:
            quiet = 0
            startup.extend(packet)
            if len(startup) > 256:
                raise RuntimeError("Excess startup data. Nothing sent.")
    else:
        raise RuntimeError("Input did not settle. Nothing sent.")
    marker = " (known startup marker)" if startup == b"\x00?\r\n" else ""
    report(f"Startup input before ATI was {len(startup)} bytes{marker}.")
    report("Sending one ATI via endpoint 01.")
    if io.write_identity() != 4:
        raise RuntimeError("Short USB write. No retry.")
    report("USB write complete. Waiting for the response on endpoint 81.")
    data = bytearray()
    deadline = time.monotonic() + 4
    for _ in range(64):
        left = int((deadline - time.monotonic()) * 1000)
        if left <= 0:
            break
        packet = io.read(min(250, left))
        if packet is None:
            continue
        data.extend(packet)
        if len(data) > 256:
            raise RuntimeError("Excess reply data. Reply withheld.")
        if b">" in data:
            return banner(bytes(data))
    raise RuntimeError(f"No complete ATI reply within limits ({len(data)} bytes). No retry.")


def run(backend, active):
    path = backend.inspect_target()
    if not active:
        print("QBD 0918:7104 found. Preflight passed. No USB endpoint opened.")
        return
    print("Opening QBD and checking the device and configuration descriptors.")
    with backend.open_target(path, DESCRIPTORS) as io:
        print("Matched QBD revision 0100 and interface 1. No serial setup.")
        result = identify(io)
    print(f"Received an adapter identity of {result}. Vehicle support remains untested.")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--identify-usb-only", action="store_true",
                        help="Confirm the car end is disconnected and request ATI once.")
    args = parser.parse_args()
    if sys.platform not in ("win32", "linux"):
        parser.error("Requires Windows WinUSB or Linux usbfs.")
    parent = os.environ.pop("WRAITH_QBD_SUPERVISOR_PID", None)
    if parent is not None and parent != str(os.getppid()):
        parser.error("Unexpected USB supervisor. No device opened.")
    if args.identify_usb_only and parent is None:
        # Use the same interpreter and privileges. The worker has no arbitrary
        # device path or command argument. Timeout also covers driver cleanup.
        args_list = [sys.executable, "-I", "-B", "-u", str(Path(sys.argv[0]).resolve()),
                     "--identify-usb-only"]
        env = dict(os.environ, WRAITH_QBD_SUPERVISOR_PID=str(os.getpid()))
        worker = subprocess.Popen(args_list, stdin=subprocess.DEVNULL, env=env)
        try:
            return worker.wait(timeout=12)
        except (subprocess.TimeoutExpired, KeyboardInterrupt):
            worker.kill()
            try:
                worker.wait(timeout=1)
            except subprocess.TimeoutExpired:
                print("Worker exit unconfirmed. Disconnect USB.", file=sys.stderr)
            print("USB probe interrupted or timed out. No retry.", file=sys.stderr)
            return 1
    if sys.flags.isolated and Path(sys.argv[0]).suffix == ".py":
        sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        if sys.platform == "win32":
            import qbd_windows as backend
        else:
            import qbd_linux as backend
        run(backend, args.identify_usb_only)
    except RuntimeError as exc:
        print(f"Stopped. {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        code = getattr(exc, "winerror", None) or exc.errno
        print(f"Stopped on system error {code}. No retry.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
