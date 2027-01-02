// PortTrace never reads or writes serial data. The separate DirectIdentity
// test can only send ATI once, optionally preceded by one ATZ.
// Loaded in check-obd.ps1's supervised worker on Windows PowerShell 5.1 or 7.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Wraith {
    public class PortTrace : IDisposable {
        [StructLayout(LayoutKind.Sequential)]
        private struct DCB {
            public uint Length, BaudRate, Flags;
            public ushort Reserved, XonLim, XoffLim;
            public byte ByteSize, Parity, StopBits, XonChar, XoffChar, ErrorChar, EofChar, EvtChar;
            public ushort Reserved1;
        }

        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
        private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
            IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool GetCommState(SafeFileHandle port, ref DCB settings);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool GetCommModemStatus(SafeFileHandle port, out uint status);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool SetCommState(SafeFileHandle port, ref DCB settings);

        public string PortName { get; private set; }
        public int? BaudRate { get; private set; }
        protected SafeFileHandle handle;
        private readonly bool verbose;
        private readonly Stopwatch clock = Stopwatch.StartNew();

        public PortTrace(string port, int baud, bool showSteps) {
            if (!Regex.IsMatch(port, @"\ACOM[1-9][0-9]{0,4}\z") || baud < 1200 || baud > 2000000)
                throw new ArgumentException("Invalid COM port or rate.");
            if (Marshal.SizeOf(typeof(DCB)) != 28) throw new InvalidOperationException("Invalid DCB layout.");
            PortName = port;
            BaudRate = this is DirectIdentity ? (int?)null : baud;
            verbose = showSteps;
        }

        protected void Step(string message) {
            if (!verbose) return;
            Console.WriteLine("[{0} ms] {1}", clock.ElapsedMilliseconds, message);
            Console.Out.Flush();
        }

        protected void Check(bool ok, string stage) {
            int error = Marshal.GetLastWin32Error();
            if (!ok) {
                string message = stage + " failed, Win32 " + error + ".";
                Step(message);
                if (error == 5) throw new UnauthorizedAccessException(message);
                throw new Win32Exception(error, message);
            }
            Step(stage + " OK");
        }

        public void Open() {
            Step("CreateFileW (exclusive COM handle)");
            // The direct test uses synchronous I/O. Both handles are exclusive.
            uint flags = this is DirectIdentity ? 0u : 0x40000000u;
            handle = CreateFileW(@"\\.\" + PortName, 0xc0000000, 0, IntPtr.Zero, 3, flags, IntPtr.Zero);
            Check(!handle.IsInvalid, "CreateFileW");
        }

        // Called only after the second Windows instance check.
        public void Configure() {
            if (this is DirectIdentity) throw new InvalidOperationException("Direct mode keeps inherited settings.");
            DCB settings = new DCB();
            settings.Length = (uint)Marshal.SizeOf(typeof(DCB));
            Step("GetCommState (inherited port settings)");
            Check(GetCommState(handle, ref settings), "GetCommState");
            Step("Inherited host rate " + settings.BaudRate + " (not adapter detection)");
            uint modem;
            Step("GetCommModemStatus (line status)");
            Check(GetCommModemStatus(handle, out modem), "GetCommModemStatus");
            settings.BaudRate = (uint)BaudRate.Value;
            settings.Flags = 1; // fBinary, no flow control, DTR and RTS disabled
            settings.ByteSize = 8;
            settings.Parity = 0;
            settings.StopBits = 0;
            if (settings.XonChar == settings.XoffChar) {
                settings.XonChar = 17;
                settings.XoffChar = 19;
            }
            Step("SetCommState (" + BaudRate + " 8N1, DTR/RTS off)");
            Check(SetCommState(handle, ref settings), "SetCommState");
            Step("GetCommState (read back)");
            Check(GetCommState(handle, ref settings), "GetCommState");
            if (settings.BaudRate != BaudRate || settings.ByteSize != 8 || settings.Parity != 0 || settings.StopBits != 0)
                throw new InvalidOperationException("Windows did not retain the requested 8N1 settings.");
        }

        public void Dispose() {
            if (handle == null || handle.IsInvalid || handle.IsClosed) return;
            Step("CloseHandle");
            handle.Dispose();
            Step("Handle released");
        }
    }

    // Some CDC devices stall in GetCommState. Keep inherited settings unless
    // the caller explicitly requests one host rate or the DTR test.
    public sealed class DirectIdentity : PortTrace {
        [StructLayout(LayoutKind.Sequential)]
        private struct Timeouts {
            public uint Interval, ReadMultiplier, ReadConstant, WriteMultiplier, WriteConstant;
        }
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool SetCommTimeouts(SafeFileHandle port, ref Timeouts timeouts);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool EscapeCommFunction(SafeFileHandle port, uint function);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool DeviceIoControl(SafeFileHandle port, uint control, ref uint input,
            uint inputLength, IntPtr output, uint outputLength, out uint bytesReturned, IntPtr overlapped);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool ReadFile(SafeFileHandle port, [Out] byte[] buffer, uint length, out uint count, IntPtr overlapped);
        [DllImport("kernel32.dll", SetLastError=true)]
        private static extern bool WriteFile(SafeFileHandle port, byte[] buffer, uint length, out uint count, IntPtr overlapped);

        private bool ready, attempted, received, prompt;
        private readonly bool resetFirst;
        private string lastCommand;
        private readonly byte[] single = new byte[1];
        public DirectIdentity(string port, bool verbose) : this(port, verbose, false) {}
        public DirectIdentity(string port, bool verbose, bool resetFirst) : base(port, 38400, verbose) {
            this.resetFirst = resetFirst;
        }

        public void AssertTerminalReady() {
            if (handle == null || handle.IsInvalid || handle.IsClosed || ready || attempted)
                throw new InvalidOperationException("DTR needs a confirmed open port before the identity test.");
            Step("EscapeCommFunction (SETDTR, terminal ready)");
            Check(EscapeCommFunction(handle, 5), "SETDTR");
        }

        public void RequestHostRate(int rate) {
            if (handle == null || handle.IsInvalid || handle.IsClosed || ready || attempted ||
                rate < 1200 || rate > 2000000) throw new InvalidOperationException("Invalid rate or port state.");
            // ntddser.h: SERIAL_BAUD_RATE is a single ULONG. No DCB readback.
            const uint IOCTL_SERIAL_SET_BAUD_RATE = 0x001B0004;
            uint input = (uint)rate, returned;
            Step("IOCTL_SERIAL_SET_BAUD_RATE (" + rate + ")");
            Check(DeviceIoControl(handle, IOCTL_SERIAL_SET_BAUD_RATE, ref input, 4,
                IntPtr.Zero, 0, out returned, IntPtr.Zero), "Host rate request");
        }

        // Show a recognized adapter ID, or a four-byte startup marker in hex.
        // Keep other unrecognized content out of the log.
        public static string StartupLabel(byte[] data) {
            string text = Encoding.ASCII.GetString(data).Replace("\0", "").Trim(' ', '\r', '\n', '>');
            if (text.Length == 0) return "padding or prompt";
            if (Regex.IsMatch(text, @"\A(?:ELM|STN|OBD|VLINK|QBD)[A-Za-z0-9. ()/_-]{1,125}\z",
                    RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)) return text;
            if (data.Length == 4) return "startup marker " + BitConverter.ToString(data);
            return "unrecognized bytes (contents withheld)";
        }

        public void DiscardInBuffer() {
            if (attempted) throw new InvalidOperationException("Already attempted.");
            Timeouts t = new Timeouts { ReadConstant = 80, WriteConstant = 500 };
            Step("SetCommTimeouts (no line configuration)");
            Check(SetCommTimeouts(handle, ref t), "SetCommTimeouts");
            Step("ReadFile (waiting for two quiet intervals)");
            byte[] old = new byte[256];
            int total = 0, quiet = 0;
            for (int i = 0; i < 6; i++) {
                uint count;
                if (!ReadFile(handle, old, (uint)(old.Length - total), out count, IntPtr.Zero)) Check(false, "ReadFile");
                if (count == 0) {
                    if (++quiet < 2) continue;
                    Step("Input quiet. Startup bytes: " + total);
                    ready = true;
                    return;
                }
                quiet = 0;
                total += (int)count;
                byte[] chunk = new byte[count];
                Array.Copy(old, chunk, count);
                Step("Startup: " + count + " bytes, " + StartupLabel(chunk));
                if (total >= old.Length) break;
            }
            throw new InvalidOperationException("Input did not settle within limits. No command sent.");
        }

        public void Write(string command) {
            string allowed = !attempted ? (resetFirst ? "ATZ\r" : "ATI\r") :
                (lastCommand == "ATZ" && prompt ? "ATI\r" : null);
            if (!ready || allowed == null || allowed != command)
                throw new InvalidOperationException("Unexpected adapter command or missing prompt.");
            attempted = true;
            received = prompt = false;
            lastCommand = allowed.Substring(0, 3);
            byte[] request = Encoding.ASCII.GetBytes(allowed);
            uint count;
            Step("WriteFile (" + lastCommand + ")");
            Check(WriteFile(handle, request, 4, out count, IntPtr.Zero), "WriteFile");
            if (count != 4) throw new InvalidOperationException("Short write. No retry.");
        }

        public int ReadByte() {
            if (!attempted || prompt) throw new InvalidOperationException("No outstanding request.");
            uint count;
            if (!ReadFile(handle, single, 1, out count, IntPtr.Zero)) Check(false, "ReadFile");
            if (count == 0) throw new TimeoutException();
            if (!received) { Step("First byte after " + lastCommand); received = true; }
            prompt = single[0] == 62;
            return single[0];
        }
    }
}
