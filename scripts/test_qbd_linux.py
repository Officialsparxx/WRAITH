"""Offline usbfs tests. No access to host USB devices or kernel settings."""

import ctypes as ct
import errno
import stat
import unittest
from pathlib import Path
from unittest.mock import patch

import qbd_linux as linux
from qbd_probe import DESCRIPTORS, identify


NODE = Path("/dev/bus/usb/001/007")


class Inventory(unittest.TestCase):
    def setUp(self):
        self.fields = dict(cmdline="quiet module_blacklist=cdc_acm\n",
                           idVendor="0918", idProduct="7104", bcdDevice="0100",
                           bConfigurationValue="1", busnum="1", devnum="7")
        self.nodes = [Path("1-2"), Path("1-2:1.0")]
        self.busy = set()
        self.loaded = False

        def entries(path):
            if path == linux._DEVICES:
                return self.nodes
            return [path / "driver"] if path.name in self.busy else []

        for mock in (patch.object(linux.sys, "platform", "linux"),
                     patch.object(linux.platform, "machine", return_value="x86_64"),
                     patch.object(Path, "read_text", lambda p: self.fields[p.name]),
                     patch.object(Path, "exists", lambda p: self.loaded),
                     patch.object(Path, "iterdir", entries)):
            mock.start()
            self.addCleanup(mock.stop)

    def test_unique_and_unclaimed(self):
        self.assertEqual(linux.inspect_target(), NODE)
        for interface in ("1-2:1.0", "1-2:1.1"):
            self.busy = {interface}
            with self.assertRaisesRegex(RuntimeError, "occupied"):
                linux.inspect_target()
        self.busy.clear()
        self.nodes.append(Path("1-3"))
        with self.assertRaisesRegex(RuntimeError, "exactly one"):
            linux.inspect_target()

    def test_bad_boot_or_wrong_target(self):
        for field, value in (("cmdline", "quiet -- module_blacklist=cdc_acm"),
                             ("cmdline", "module_blacklist=cdc_acmx"),
                             ("idVendor", "1a86"), ("idProduct", "7523"),
                             ("bcdDevice", "0101"), ("bConfigurationValue", "2"),
                             ("devnum", "invalid")):
            with self.subTest(field=field), patch.dict(self.fields, {field: value}):
                with self.assertRaises(RuntimeError):
                    linux.inspect_target()
        self.loaded = True
        with self.assertRaisesRegex(RuntimeError, "module_blacklist"):
            linux.inspect_target()


class Usbfs(unittest.TestCase):
    def setUp(self):
        for mock in (patch.object(linux, "os"), patch.object(linux, "_ioctl"),
                     patch.object(linux, "inspect_target", return_value=NODE)):
            mock.start()
            self.addCleanup(mock.stop)
        linux.os.open.return_value = 12
        linux.os.fstat.return_value.st_mode = stat.S_IFCHR
        linux.os.major.return_value = 189
        linux.os.read.return_value = DESCRIPTORS

    def test_one_ati_with_real_packet_buffers(self):
        replies = iter([b"", b"\x00?\r\n", None, None, b"ELM327 v1.5\r>"])
        requests = []

        def ioctl(fd, request, arg):
            self.assertEqual(fd, 12)
            requests.append(request)
            if request in (0x8004550F, 0x80045510):
                self.assertEqual(arg.value, 1)
                return 0
            self.assertEqual((request, ct.sizeof(arg)), (0xC0185502, 24))
            self.assertGreater(arg.timeout, 0)
            if arg.ep == 1:
                self.assertEqual(ct.string_at(arg.data, arg.length), b"ATI\r")
                return 4
            self.assertEqual((arg.ep, arg.length), (0x81, 64))
            data = next(replies)
            if data is None:
                raise OSError(errno.ETIMEDOUT, "timeout")
            ct.memmove(arg.data, data, len(data))
            return len(data)

        linux._ioctl.side_effect = ioctl
        with linux.open_target(NODE, DESCRIPTORS) as io:
            self.assertEqual(io.read(10), b"")
            self.assertEqual(identify(io, lambda _: None), "ELM327 v1.5")
            with self.assertRaises(RuntimeError):
                io.write_identity()
        self.assertEqual(requests, [linux._CLAIM] + [linux._BULK] * 6 + [linux._RELEASE])
        linux.os.close.assert_called_once_with(12)

    def test_descriptor_mismatch_before_claim(self):
        linux.os.read.return_value = DESCRIPTORS[:-1]
        with self.assertRaisesRegex(RuntimeError, "descriptors"):
            with linux.open_target(NODE, DESCRIPTORS):
                self.fail("Unexpected claim")
        linux._ioctl.assert_not_called()
        linux.os.close.assert_called_once_with(12)

    def test_failed_claim_only_closes(self):
        linux._ioctl.side_effect = OSError(errno.EBUSY, "busy")
        with self.assertRaises(OSError):
            with linux.open_target(NODE, DESCRIPTORS):
                self.fail("Unexpected claim")
        self.assertEqual(linux._ioctl.call_count, 1)
        linux.os.close.assert_called_once_with(12)

    def test_no_retry_on_interrupted_write_or_release_failure(self):
        linux._ioctl.side_effect = [0, InterruptedError(), OSError(errno.ENODEV, "unplugged")]
        with self.assertRaisesRegex(OSError, "unplugged"):
            with linux.open_target(NODE, DESCRIPTORS) as io:
                with self.assertRaises(RuntimeError):
                    io.read(0)
                with self.assertRaises(InterruptedError):
                    io.write_identity()
                with self.assertRaises(RuntimeError):
                    io.write_identity()
        self.assertEqual(linux._ioctl.call_count, 3)
        linux.os.close.assert_called_once_with(12)
