"""QBD bench backend for an existing whole-device WinUSB binding. No installer."""
from contextlib import contextmanager, ExitStack
import ctypes as c
from uuid import UUID

U8, U16, U32, PTR = c.c_uint8, c.c_uint16, c.c_uint32, c.c_void_p
P32, PHANDLE = c.POINTER(U32), c.POINTER(PTR)
TEXT = c.c_wchar_p
ID = r"USB\VID_0918&PID_7104"
PIPE_TRANSFER_TIMEOUT = 3
ERROR_SEM_TIMEOUT = 121


def _dll(name):
    return c.WinDLL(name, use_last_error=True, winmode=0x800)  # System32 only


def _bind(lib, name, result, *params):
    function = getattr(lib, name)
    function.restype, function.argtypes = result, params
    return function


def _check(ok):
    if not ok:
        raise c.WinError(c.get_last_error())


def _multisz(size, fetch, before, after):
    count = U32()
    if size(c.byref(count), *before, after) or not 1 <= count.value <= 1_000_000:
        raise RuntimeError("Cannot size the Windows device list.")
    buf = c.create_unicode_buffer(count.value)
    if fetch(*before, buf, count, after):
        raise RuntimeError("Windows device list changed or is unavailable.")
    return [entry for entry in buf[:].split("\0") if entry]


def _instances(cm):
    size = _bind(cm, "CM_Get_Device_ID_List_SizeW", U32, P32, TEXT, U32)
    get = _bind(cm, "CM_Get_Device_ID_ListW", U32, TEXT, PTR, U32, U32)
    # CM_GETIDLIST_FILTER_PRESENT | CM_GETIDLIST_FILTER_ENUMERATOR
    return [i for i in _multisz(size, get, ["USB"], 0x101)
            if i.upper().startswith(ID + "\\")]


def _paths(cm, instance, guid):
    size = _bind(cm, "CM_Get_Device_Interface_List_SizeW", U32, P32, PTR, TEXT, U32)
    get = _bind(cm, "CM_Get_Device_Interface_ListW", U32, PTR, TEXT, PTR, U32, U32)
    try:
        value = c.create_string_buffer(UUID(guid).bytes_le, 16)
    except (ValueError, AttributeError):
        raise RuntimeError("Invalid device interface GUID.") from None
    return _multisz(size, get, [value, instance], 0)


def inspect_target():
    import winreg
    cm = _dll("cfgmgr32.dll")
    instances = _instances(cm)
    if len(instances) != 1:
        raise RuntimeError(f"Expected one connected QBD 0918:7104. Found {len(instances)}.")
    instance = instances[0]
    key = "SYSTEM\\CurrentControlSet\\Enum\\" + instance
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key) as dev:
        ids = winreg.QueryValueEx(dev, "HardwareID")[0]
        if ID + "&REV_0100" not in [i.upper() for i in ids]:
            raise RuntimeError("QBD revision mismatch. No device opened.")
        service = winreg.QueryValueEx(dev, "Service")[0].lower()
        if service == "usbser":
            raise RuntimeError("QBD uses Windows USB Serial. Direct WinUSB is unavailable. "
                               "No COM port opened or driver changed.")
        if service != "winusb":
            raise RuntimeError("QBD does not have a whole-device WinUSB binding.")
        paths = set()
        with winreg.OpenKey(dev, "Device Parameters") as params:
            for name in ("DeviceInterfaceGUIDs", "DeviceInterfaceGUID"):
                try:
                    values = winreg.QueryValueEx(params, name)[0]
                except FileNotFoundError:
                    continue
                for guid in values if isinstance(values, list) else [values]:
                    paths.update(_paths(cm, instance, guid))
    if len(paths) != 1:
        raise RuntimeError("Expected one active QBD WinUSB interface path.")
    return paths.pop()


class _Pipe(c.Structure):
    _fields_ = [("type", U32), ("address", U8), ("size", U16), ("interval", U8)]


class _WinUSB:
    def __init__(self):
        k, usb = _dll("kernel32.dll"), _dll("winusb.dll")
        self.create = _bind(k, "CreateFileW", PTR, TEXT, U32, U32, PTR, U32, U32, PTR)
        self.close = _bind(k, "CloseHandle", c.c_int, PTR)
        for name, types in {
            "Initialize": (PTR, PHANDLE),
            "Free": (PTR,),
            "GetDescriptor": (PTR, U8, U8, U16, PTR, U32, P32),
            "GetAssociatedInterface": (PTR, U8, PHANDLE),
            "QueryInterfaceSettings": (PTR, U8, PTR),
            "QueryPipe": (PTR, U8, U8, c.POINTER(_Pipe)),
            "SetPipePolicy": (PTR, U8, U32, U32, PTR),
            "ReadPipe": (PTR, U8, PTR, U32, P32, PTR),
            "WritePipe": (PTR, U8, PTR, U32, P32, PTR),
        }.items():
            setattr(self, name, _bind(usb, "WinUsb_" + name, c.c_int, *types))


class _Data:
    def __init__(self, api, handle):
        self.api, self.handle = api, handle
        self.sent = False

    def _timeout(self, endpoint, ms):
        if not 1 <= ms <= 5000:
            raise ValueError("Invalid transfer timeout.")
        _check(self.api.SetPipePolicy(self.handle, endpoint, PIPE_TRANSFER_TIMEOUT,
                                      4, c.byref(U32(ms))))

    def read(self, timeout_ms):
        self._timeout(0x81, timeout_ms)
        buf, count = c.create_string_buffer(64), U32()
        if not self.api.ReadPipe(self.handle, 0x81, buf, 64, c.byref(count), None):
            error = c.get_last_error()
            if error == ERROR_SEM_TIMEOUT and count.value == 0:
                return None
            raise c.WinError(error)
        return buf.raw[:count.value]

    def write_identity(self):
        if self.sent:
            raise RuntimeError("Only one ATI allowed per run.")
        self.sent = True
        self._timeout(0x01, 500)
        buf, count = c.create_string_buffer(b"ATI\r", 4), U32()
        _check(self.api.WritePipe(self.handle, 0x01, buf, 4, c.byref(count), None))
        return count.value


@contextmanager
def open_target(path, expected):
    if path != inspect_target():
        raise RuntimeError("QBD device path changed.")
    api = _WinUSB()
    with ExitStack() as stack:
        # GENERIC_READ | GENERIC_WRITE, exclusive OPEN_EXISTING, FILE_FLAG_OVERLAPPED.
        fd = api.create(path, 0xC0000000, 0, None, 3, 0x40000000, None)
        _check(fd != PTR(-1).value and fd is not None)
        stack.callback(lambda: _check(api.close(fd)))
        first, data = PTR(), PTR()
        _check(api.Initialize(fd, c.byref(first)))
        stack.callback(lambda: _check(api.Free(first)))
        for kind, part in [(1, expected[:18]), (2, expected[18:])]:
            buf, count = c.create_string_buffer(len(part)), U32()
            _check(api.GetDescriptor(first, kind, 0, 0, buf, len(part), c.byref(count)))
            if count.value != len(part) or buf.raw != part:
                raise RuntimeError("QBD descriptor mismatch. Nothing sent.")
        # Associated index zero is the second USB interface, not interface zero.
        _check(api.GetAssociatedInterface(first, 0, c.byref(data)))
        stack.callback(lambda: _check(api.Free(data)))
        interface = c.create_string_buffer(9)
        _check(api.QueryInterfaceSettings(data, 0, interface))
        if interface.raw != bytes.fromhex("09 04 01 00 02 0a 00 00 00"):
            raise RuntimeError("Unexpected QBD data interface. Nothing sent.")
        pipes = set()
        for index in (0, 1):
            pipe = _Pipe()
            _check(api.QueryPipe(data, 0, index, c.byref(pipe)))
            pipes.add((pipe.type, pipe.address, pipe.size))
        if pipes != {(2, 0x81, 64), (2, 0x01, 64)}:
            raise RuntimeError("Unexpected bulk pipes. Nothing sent.")
        yield _Data(api, data)
