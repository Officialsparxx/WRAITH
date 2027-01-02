# QBD direct USB bench probe

**Status on 2026-12-29** — Offline tests only. There is no confirmed adapter reply yet. This experiment is specific to the switchless unit that reported USB ID `0918:7104`, revision `0100`. Keep the car end unplugged, the housing intact or safely reassembled and scan apps closed. The program cannot sense whether the car is connected.

## Why try direct USB?

On the ASUS, the Windows USB stack recorded no completions during the observation windows for reading the line settings, setting them, or dropping control lines on close. Even skipping serial configuration, a successful four-byte USB write for the reset was followed by silence. The earlier serial test still used the Windows USB serial driver, including its background reads and close behavior. See [observed transfers](compatibility.md#usb-control-transfers-on-this-cable) in the project.

The next question is whether the adapter can answer a single identity request from a fresh power-up without a serial driver initializing it. The USB device and configuration descriptors matched across all three captures. The probe checks all 85 bytes against the opened device before any data transfer.

| USB resource | Use in this experiment |
| --- | --- |
| Interface 0, interrupt IN `0x82` | No notification reads or CDC line control requests |
| Interface 1, bulk IN `0x81` | Read up to 64 bytes at a time. Discard startup input until two 120 ms timeouts |
| Interface 1, bulk OUT `0x01` | One `ATI` followed by carriage return. Stop on any short write or error |

Standard USB enumeration and descriptor access still occur. The probe performs no serial setup, adapter reset, firmware operations, driver changes or vehicle queries. The CLI limits the worker to 12 seconds including cleanup. It prints a recognized model/version and prompt outcome or a failure, with no raw packets, serial numbers or device paths. USB identifiers and a returned banner cannot establish chip authenticity.

## Run from a trusted local copy

Use Python 3.10 or later. There are no third-party dependencies. The single-file program `WRAITH-QBD.pyz` is included in the Windows source packaging workflow. A source checkout can also build it using `python scripts/package_qbd.py` under `artifacts`. It contains three Python sources, this guide and the license. Copy just the program for a separate test. The equivalent entry point in source is `scripts/qbd_probe.py`.

Without an option the program only checks availability. Active mode requires the explicit `--identify-usb-only` flag. Start over with both ends disconnected and all lights off before testing a different stack. If a driver hangs, disconnect USB and check the last step before considering any further run.

### Linux live session

This route leaves the Windows driver alone. It changes the operating system and USB software stack on the ASUS. It still uses the same physical host controller.

1. With the adapter unplugged, use a trusted Linux live environment on 64-bit x86 or ARM with Python 3.10+. Choose the live session without installing Linux. Add `module_blacklist=cdc_acm` to that boot's kernel line before any `--` separator. Keep the change temporary. This affects other CDC ACM devices for that boot. Avoid a system dependent on one of those devices.
2. The [Linux serial driver](https://codebrowser.dev/linux/linux/drivers/usb/class/cdc-acm.c.html#1513) requests 9,600 baud during detection. Detaching after insertion may be too late. The probe checks the [one-boot option](https://docs.kernel.org/admin-guide/kernel-parameters.html), checks the driver is absent, and refuses occupied interfaces. If the driver is built into the kernel, use a live environment with a modular driver.
3. Connect USB only. In the folder containing the trusted probe, run the first command. Proceed with the second only if preflight passes. The active test needs read/write access to the matching USB device node. Use existing permissions or an authorized local account with that access.

```sh
python3 -I -B WRAITH-QBD.pyz
python3 -I -B WRAITH-QBD.pyz --identify-usb-only
```

The Linux backend uses [usbfs](https://codebrowser.dev/linux/linux/include/uapi/linux/usbdevice_fs.h.html) to claim only the data interface. It never detaches another driver. Reboot normally to leave the temporary session.

### Windows

The [Microsoft WinUSB API](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/windows-desktop-app-for-a-usb-device) requires a WinUSB driver binding. Under the observed `usbser.sys` binding the probe stops before opening COM3. Installing another scanning app cannot provide this access. Binding WinUSB to the whole device would normally remove its COM port while active. There is no automatic installation or rollback here. Prefer the Linux test before considering this change.

On a bench system already using whole-device WinUSB with a registered interface GUID, run the same commands using `python` in place of `python3`. The Windows backend obtains [associated interface index zero](https://learn.microsoft.com/en-us/windows/win32/api/winusb/nf-winusb-winusb_getassociatedinterface) and confirms it is USB interface 1 with the expected bulk pipes. It refuses partial or ambiguous device bindings.

## Interpreting the outcome

- **Recognized identity** means this particular path yielded a complete response. Reproduce from a cold connection before integrating a transport in WRAITH. This test cannot validate a vehicle protocol or support ordinary COM applications.
- **Write completed with no prompt** leaves adapter power, internal serial settings, firmware and hardware open questions. Some adapters need power from the diagnostic connector. Keep this bench procedure USB-only.
- **Descriptor or ownership mismatch** means the probe stopped before sending a command. Preserve the stop reason. Do not force a generic driver onto an unidentified device.

The reported marking `CM060 XF3502` is a research lead from [Elektroda](https://www.elektroda.pl/rtvforum/topic4076066.html) and [4PDA](https://4pda.to/forum/index.php?showtopic=639908&st=24000). It has no verified data sheet or manufacturer driver in this investigation. The [USB-IF table](https://www.usb.org/sites/default/files/vendor_ids10282026.pdf) lists hexadecimal `0918` under decimal 2328, Planet Portal.com. There is no established link between that company and the cable. If the unpowered board becomes accessible, compare the USB-side markings and package before drawing conclusions about silicon or pin assignments.
