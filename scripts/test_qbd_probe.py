"""Offline protocol and WinUSB tests. No physical USB access."""
import contextlib
import ctypes as c
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import qbd_probe as probe
import qbd_windows as win
from package_qbd import bundle, FILES


class Replay:
    def __init__(self, packets, count=4):
        self.packets = iter(packets)
        self.writes = 0
        self.count = count

    def read(self, timeout):
        assert 0 < timeout <= 250
        return next(self.packets, None)

    def write_identity(self):
        self.writes += 1
        return self.count


class Probe(unittest.TestCase):
    def test_passive(self):
        backend = Mock()
        with contextlib.redirect_stdout(io.StringIO()):
            probe.run(backend, False)
        backend.inspect_target.assert_called_once()
        backend.open_target.assert_not_called()

    def test_startup_then_fragmented_echo(self):
        replay = Replay([b"\x00?", b"\r\n", None, None, b"ATI\r", None, b"\rEL", b"M327 v1.5\r", b"\n>"])
        output = []
        self.assertEqual(probe.identify(replay, output.append), "ELM327 v1.5")
        self.assertIn("known startup marker", output[0])
        self.assertEqual(replay.writes, 1)

    def test_startup_can_never_establish_identity(self):
        for startup in (b"\x00?\r\n", b"ELM327 v2.1\r>", b"private"):
            replay = Replay([startup])
            output = []
            with self.assertRaisesRegex(RuntimeError, "0 bytes"):
                probe.identify(replay, output.append)
            self.assertNotIn("private", "".join(output))
            self.assertEqual(replay.writes, 1)

    def test_fails_closed(self):
        for packets, count, expected in [
            ([b""] * 8, 4, 0), ([None, b"x"] * 4, 4, 0), ([b"x" * 64] * 5, 4, 0),
            ([], 3, 1), ([None, None, b"ELM327 v1.5"], 4, 1),
            ([None, None] + [b"x" * 64] * 5, 4, 1),
        ]:
            replay = Replay(packets, count)
            with self.assertRaises(RuntimeError):
                probe.identify(replay, lambda _: None)
            self.assertEqual(replay.writes, expected)

    def test_banner(self):
        for payload in (b"ATI\r>", b">\r", b"\x00?\r\n>", b"ELM327\x00>", b"\x1bELM327>",
                        b"OBD ERROR\r>", b"QBD Virtual COM Port\r>", b"ELM327 v2.0 PRIVATE>",
                        b"ELM327 v1.5\r41 00>", b"ELM327 v1.5>>", b"ELM327>more", b"ELM327"):
            with self.assertRaises(RuntimeError):
                probe.banner(payload)
        self.assertEqual(probe.banner(b"\rSTN1170 v4.3.0\r\n>"), "STN1170 v4.3.0")

    def test_supervisor(self):
        child = Mock()
        child.wait.side_effect = [subprocess.TimeoutExpired("test", 12), 1]
        with patch.object(sys, "argv", ["probe", "--identify-usb-only"]), \
                patch.object(subprocess, "Popen", return_value=child) as start, \
                contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(probe.main(), 1)
        start.assert_called_once()
        child.kill.assert_called_once()

    def test_cli_supervised_with_offline_backend(self):
        with tempfile.TemporaryDirectory() as td:
            script = Path(td) / "qbd_probe.py"
            script.write_bytes(Path(probe.__file__).read_bytes())
            fake = (
                "from contextlib import nullcontext\n"
                "def inspect_target(): return 'fixture'\n"
                "def open_target(path, expected):\n"
                "    assert path == 'fixture' and len(expected) == 85\n"
                "    return nullcontext(Replay())\n"
                "class Replay:\n"
                "    data = iter([None, None, b'ELM327 v2.0\\r>'])\n"
                "    def read(self, ms): return next(self.data)\n"
                "    def write_identity(self): return 4\n"
            )
            for name in ("qbd_windows.py", "qbd_linux.py"):
                (Path(td) / name).write_text(fake, encoding="utf-8")
            cmd = [sys.executable, "-I", "-B", str(script), "--identify-usb-only"]
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=16)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.count("ELM327 v2.0"), 1)

            contents = {"source/" + path: b"" for path in FILES.values()}
            contents["source/scripts/qbd_probe.py"] = script.read_bytes()
            for module in ("qbd_windows.py", "qbd_linux.py"):
                contents["source/scripts/" + module] = fake.encode("utf-8")
                (Path(td) / module).unlink()
            archive = Path(td) / "test.pyz"
            archive.write_bytes(bundle(contents))
            cmd[-2] = str(archive)
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=16)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout.count("ELM327 v2.0"), 1)


class WindowsBinding(unittest.TestCase):
    def test_windows_usbser_and_duplicates_refused(self):
        reg = Mock()
        reg.OpenKey = unittest.mock.MagicMock()
        reg.QueryValueEx.side_effect = [([win.ID + "&REV_0100"], 7), ("usbser", 1)]
        with patch.dict(sys.modules, {"winreg": reg}), patch.object(win, "_dll"), \
                patch.object(win, "_instances", return_value=["fixture"]) as items, \
                patch.object(win, "_WinUSB") as usb:
            with self.assertRaisesRegex(RuntimeError, "USB Serial"):
                win.inspect_target()
            items.return_value = ["fixture", "fixture2"]
            with self.assertRaisesRegex(RuntimeError, "Found 2"):
                win.inspect_target()
            usb.assert_not_called()


class FakeWinUSB:
    """Exercise handle ownership, sizes, and data flow across the ctypes boundary."""
    def __init__(self):
        self.events = []
        self.parts = {1: probe.DEVICE, 2: probe.CONFIG}
        self.bulk = [0x81, 0x01]
        self.incoming = iter([b"\x00?\r\n", None, None, b"ELM327 v1.5\r>"])

    def create(self, path, access, share, attrs, mode, flags, template):
        assert path == "fixture" and share == 0 and mode == 3 and flags == 0x40000000
        self.events.append("open")
        return 42

    def close(self, fd):
        self.events.append(("close", fd))
        return True

    def Initialize(self, fd, result):
        assert fd == 42
        result._obj.value = 111
        return True

    def GetAssociatedInterface(self, first, index, result):
        assert first.value == 111 and index == 0
        result._obj.value = 222
        return True

    def Free(self, handle):
        self.events.append(("free", handle.value))
        return True

    def GetDescriptor(self, handle, kind, index, language, buf, size, count):
        assert handle.value == 111 and size == len(self.parts[kind])
        buf.raw = self.parts[kind]
        count._obj.value = size
        return True

    def QueryInterfaceSettings(self, handle, alternate, buf):
        assert handle.value == 222 and alternate == 0
        buf.raw = probe.CONFIG[-23:-14]
        return True

    def QueryPipe(self, handle, alternate, index, pipe):
        assert handle.value == 222 and alternate == 0
        pipe._obj.type, pipe._obj.size, pipe._obj.address = 2, 64, self.bulk[index]
        return True

    def SetPipePolicy(self, handle, ep, policy, size, value):
        assert handle.value == 222 and ep in self.bulk
        assert policy == 3 and size == 4 and 0 < value._obj.value <= 500
        return True

    def ReadPipe(self, handle, ep, buf, size, count, overlapped):
        assert handle.value == 222 and ep == 0x81 and size == 64
        packet = next(self.incoming)
        if packet is None:
            return False
        count._obj.value = len(packet)
        buf.raw = packet
        return True

    def WritePipe(self, handle, ep, buf, size, count, overlapped):
        assert handle.value == 222 and ep == 1 and size == 4
        self.events.append(buf.raw)
        count._obj.value = size
        return True


class Windows(unittest.TestCase):
    def setUp(self):
        self.api = FakeWinUSB()
        for p in (patch.object(win, "inspect_target", return_value="fixture"),
                  patch.object(win, "_WinUSB", return_value=self.api),
                  patch.object(c, "get_last_error", return_value=121, create=True)):
            p.start()
            self.addCleanup(p.stop)

    def test_validated_transfer_and_release(self):
        with win.open_target("fixture", probe.DESCRIPTORS) as usb:
            self.assertEqual(probe.identify(usb, lambda _: None), "ELM327 v1.5")
            with self.assertRaises(RuntimeError):
                usb.write_identity()
        self.assertEqual(self.api.events,
                         ["open", b"ATI\r", ("free", 222), ("free", 111), ("close", 42)])

    def test_wrong_device_and_wrong_pipes(self):
        with self.assertRaises(RuntimeError), win.open_target("changed", probe.DESCRIPTORS):
            self.fail("Opened a changed path")
        self.assertFalse(self.api.events)
        self.api.parts[1] = bytes(18)
        with self.assertRaises(RuntimeError), win.open_target("fixture", probe.DESCRIPTORS):
            self.fail("Accepted a wrong device")
        self.assertEqual(self.api.events, ["open", ("free", 111), ("close", 42)])
        self.api.parts[1] = probe.DEVICE
        self.api.bulk = [0x82, 0x01]
        with self.assertRaises(RuntimeError), win.open_target("fixture", probe.DESCRIPTORS):
            self.fail("Accepted a wrong endpoint")
        self.assertNotIn(b"ATI\r", self.api.events)
        self.assertEqual(self.api.events[-3:], [("free", 222), ("free", 111), ("close", 42)])


if __name__ == "__main__":
    unittest.main()
