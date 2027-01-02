# First connection · 1997 supercharged Buick Riviera

**January 2, 2027** · WRAITH-Link recorded a separate Mode 01 discovery reply and, on a later run, all 17 requested readings. The original passive captures were quiet. The USB cable investigation below concerns different hardware. Start with the [visit checklist](next-visit.md) and the [file viewers](link-readers.md).

## Before the car is available

1. Launch `wraith-desktop.exe`. In **Vehicle → Offline rehearsal**, select the VPW key-on example. Click **Run rehearsal**. In **Live data** expect 48 valid readings, 12 missing and 12 paired RPM/pressure observations. A true zero RPM differs from an absent fuel trim.
2. Choose **Log JSON** or **NDJSON**. The desktop writes to a fresh file in **Downloads → WRAITH**, checks its contents and displays the path. Use **Open log** to reopen the result. **Review JSON** is a summary and **CSV** is for plotting. Neither can replace the original.
3. Try the multiple-responder example. Verify that a choice is required. In the bad-checksum rehearsal, only three earlier readings survive. A simulated low-voltage reset leaves four earlier readings. Try **VPW · bus busy**, save the issue report and look for `bus_busy` on `0100`. Compare with the silent-adapter, VPW-rejected and silent-ECU examples.
4. Use **Try status check** and **Try ID check** in Vehicle. The codes and calibration ID are invented examples. Choose the missing-fragment ID example. The incomplete value must never be shown as a usable ID.
5. In **Vehicle → Review saved reports**, open `examples/discovery.json`. Expect 11 advertised measurement channels and a scripted ID. Change the report type to **Emissions status** to check `examples/emissions.json`. Imported evidence never enables a vehicle operation.

## Review a passive WRAITH-Link capture

The [Rev C listener](https://github.com/Officialsparxx/WRAITH-Link/blob/v0.1.2-revc-preview/vpw-revc/car-listen/README.md) owns the serial port. Keep WRAITH's ELM controls off that port. Starting the listener resets the ESP and requires the vehicle plug to be out. The silence message after 15 seconds is informational. Once `LISTENING` appears, the listener waits until Enter, the window closes or a fault stops capture. Disconnect the vehicle plug before stopping or restarting.

In **Vehicle → Review WRAITH-Link capture**, choose the matching `listen-*.health.tsv` and `listen-*.txt` files together. The standalone viewer can also follow these growing files in a compatible browser. A heartbeat confirms the ESP reported its input state during that interval. It cannot confirm an OBD connection. The startup voltage is measured before connection.

The listener reports at 115,200 baud. During adapter identification, WRAITH recognizes a complete, valid Rev C `LISTEN READY` or `LISTEN TICK` line and ends the session with `passive_listener` before any vehicle query. This requires a readable line. Changing the serial rate cannot give this firmware a transmit command.

To follow the newest pair as the listener writes, run this from the WRAITH source folder with Node 24. Substitute your listener's log directory if needed.

```powershell
node scripts/review-link.mjs --watch "artifacts/WRAITH-Link-RevC-0.1.2-windows-x64/logs"
```

Omit `--watch` for a single summary. Ctrl+C stops only the review. Both tools read files up to 8 MiB each and omit raw frame bytes. Keep the originals private.

## Identify the adapter

The switchless QBD adapter marked `SWZ-USB` appears to lack a connection to pin 2. Keep this unit on the bench while its wiring and USB communication remain unresolved. See the [board inspection](compatibility.md#identifying-the-cable) and [vehicle protocol references](obd-references.md). For a Riviera session use an adapter with verified J1850 VPW support.

- Use the adapter manufacturer's connection procedure, switch guidance and supported Windows driver. There is no verified VPW switch position for this unit. Do not infer one from which CAN network is printed on the switch. Avoid moving the switch during communication.
- The initial bus choice is GM Class 2 using SAE J1850 VPW, ELM protocol **2**. VPW normally uses DLC contact **2**. A pin, a fully populated plug, or a working CAN test alone cannot validate the VPW circuit.
- A passive 16-conductor extension can bring all contacts out to a separate interface. It cannot add support to the active adapter. For a future custom tool see [ESP32 research](esp32-adapter-research.md).
- **38,400** is an initial host serial rate, distinct from **10.4 kbit/s** on the expected vehicle bus. Use a documented host rate when known. WRAITH never sweeps ports or guesses rates. Some adapters require DLC power to respond.

## Diagnose a Windows USB connection

If a scan program freezes while connecting, close it and double-click **Check-OBD.cmd** in the WRAITH folder. Type the port you identified, such as `COM3`. Choose **1** to open and close the port at 38,400 baud without sending serial commands. Success verifies port access only. For a separate adapter identity test choose **2** at 38,400, **3** at 115,200 or **4** at 9,600, according to the adapter documentation. Each run tests just one setting. Press Enter at either prompt to cancel.

From the WRAITH source or extracted portable folder, run the first command in PowerShell. On Windows 11 22H2 or newer this uses PnPUtil and the live serial list. No Rust installation, built CLI or administrator access is required for these passive checks.

```powershell
.\scripts\check-obd.ps1
.\scripts\check-obd.ps1 -WatchSeconds 30
.\scripts\check-obd.ps1 -UsbId 0918:7104 -Json
```

During the watch, reconnect the USB end and look for the entry that disappears and returns. The first snapshot and subsequent changes are printed. The example ID is one observed USB interface. Substitute yours. The scan can include unrelated USB devices with errors. A missing row does not rule out an adapter using a different interface or an unrecognized device description.

| Result | Meaning and next step |
| --- | --- |
| `driver_missing` | Windows reports Code 28. Check Windows Update and the supplier's signed package for the specific USB hardware ID. |
| `start_timeout` | Code 10 with status `0xC00000B5`. Windows timed out starting the device. Even a device labelled COM3 can fail here. Check power and try another direct USB port before changing serial settings. |
| `start_failed`, `device_error` or `start_unconfirmed` | Review Device Manager and the problem code. Confirm startup before attempting an adapter check. |
| `port_unavailable` | The USB device started but no matching live COM port was found. Wait for enumeration, then rescan. |
| `listed` | The device started and Windows lists its port. Exclusive access, adapter identity and vehicle protocols remain untested. |

The driver match reports a USB class or hardware ID when available. A class match such as `USB\CLASS_02&SUBCLASS_02&PROT_01` explains why Windows selected a generic serial driver. Confirm the actual hardware ID before installing vendor software. Never force an unrelated driver on the strength of an enclosure, listing or LED pattern. See [Microsoft's USB serial driver guide](https://learn.microsoft.com/windows-hardware/drivers/usbcon/usb-driver-installation-based-on-compatible-ids) and [Code 10](https://learn.microsoft.com/windows-hardware/drivers/install/cm-prob-failed-start).

Once you have identified the cable, use **Check adapter** in the desktop or the following optional command with your verified port, USB ID and trusted WRAITH CLI. Replace the example values. From a source build, use `.\target\debug\wraith.exe` for the CLI path.

```powershell
.\scripts\check-obd.ps1 -UsbId 0918:7104 -CheckAdapter COM3 -CliPath .\wraith.exe -BaudRate 38400
```

The CLI mode requires matching USB metadata from both Windows and `adapters.list`. Only `obd.adapter` can then open the selected port, using the current port fingerprint.

For an independent Windows test without a compiled WRAITH executable, close other scan tools first. All standalone tests compare the Windows device instance before and after opening. The first command uses native Windows calls to trace port setup without sending data. The second uses .NET to request the adapter identity and rejects unfamiliar banners. Neither runs as an automatic fallback. A standalone result tests the adapter separately from the Rust transport.

```powershell
.\scripts\check-obd.ps1 -UsbId 0918:7104 -CheckAdapter COM3 -Standalone -OpenOnly
.\scripts\check-obd.ps1 -UsbId 0918:7104 -CheckAdapter COM3 -Standalone
```

In text mode the standalone check prints each step as it starts. If a driver stalls, WRAITH stops its own test worker after 15 seconds. The last step shown helps locate the stall. The check does not retry or close other programs.

The regular identity tests send `ATZ` and `ATI` at one baud rate (default 38,400). No vehicle query follows. Watch mode cannot run these checks. If Windows denies access, close other serial programs and check permissions in your local session. A denied open provides no evidence about the baud rate or the ECU. A timeout after opening is a different result. Verify the documented baud rate and adapter power before retrying.

Text output includes the banners. The JSON summary omits them, the device instance ID, USB serial number and fingerprint. Review the port, USB and driver details before sharing. This summary cannot replace a saved desktop adapter check.

### QBD Virtual COM Port

For USB ID `0918:7104` on **COM3** only, use the shortcuts below with scan software closed. Start with USB alone. If the interface needs vehicle power, compare with both ends connected while parked with the ignition off. Each launcher replaces its own log in the WRAITH folder. The logs can include a Windows path on error, a four-byte startup marker or an adapter banner. Neither shortcut installs a driver.

| Shortcut | What it measures | Local log |
| --- | --- | --- |
| `Trace-QBD.cmd` | Opens COM3, confirms the device again, reads inherited settings, checks line status, requests 38,400 8N1 with DTR/RTS off, reads back and closes. Stops at the first error. Sends no serial data. | `WRAITH-QBD.log` |
| `Identify-QBD.cmd` | Uses inherited line settings with synchronous I/O. Waits for quiet before one `ATI` and allows four seconds for a reply. Never calls `GetCommState` or `SetCommState`. No reset or vehicle request. | `WRAITH-ATI.log` |
| `Ready-QBD.cmd` | USB only, with the vehicle disconnected. Adds one explicit DTR (terminal ready) request after the port identity check and before the direct ID test. Sends nothing if that request fails or hangs. | `WRAITH-DTR.log` |

On another confirmed COM port, substitute the verified port in the PowerShell commands. Use `-Standalone -OpenOnly` for the first test or `-Standalone -DirectIdentity` for the second. Omit the baud rate to keep inherited settings. Only add `-AssertDtr` for the third test. A USB-only failure is inconclusive about vehicle compatibility.

* A failure at `CreateFileW` can indicate an occupied port or insufficient access. A stall at `GetCommState` occurs before the requested rate is applied.
* An unsolicited banner is distinct from an answer to `ATI`. Only a recognized reply followed by a prompt is recorded as a response. A timeout at `CloseHandle` still means the session failed to finish cleanly.
* If the driver remains stuck after the watchdog expires, disconnect USB and allow enumeration to settle before another test. Never change the driver solely because a test timed out.

### Inspect a QBD stall with Windows USB tracing

Use these optional diagnostics only from a trusted local copy of WRAITH with the car end disconnected. Close scan programs. The three launchers require **Run as administrator** to start a local Windows trace. They can record device metadata and timing for other USB devices on this computer. They request transfer headers only. Keep raw ETL files private. Each capture uses a new directory under `artifacts`, a 24 MiB circular file limit and a 25-second stop timer independent of the port worker. No driver is installed.

| Launcher | USB-only test for 0918:7104 on COM3 |
| --- | --- |
| `USB-Headers.cmd` | Repeat the regular settings check. No adapter commands. |
| `USB-Data.cmd` | Skip the settings read and leave the host speed unchanged. Send one adapter reset (`ATZ`). Send `ATI` only after a recognized reset banner and prompt. |
| `USB-Rate.cmd` | Request 38,400 directly from the Windows serial driver before the same reset test. A hang during the rate request stops all subsequent commands. |

Run `.\scripts\trace-usb.ps1 -Preflight` to check the providers and device without capturing or opening a port. To inspect a saved capture, run `.\scripts\read-qbd-trace.ps1 -Path <path-to-etl>` without elevation. Add `-Json` for a compact shareable summary. The decoder is limited to the Windows x64 ETL layout and QBD revision observed here. It checks the hub and host-controller records for the same device and pairs submissions with completions. A pending receive can simply mean no data arrived. The trace proves neither physical packet delivery nor firmware acceptance of a serial command.

The [QBD direct USB bench probe](qbd-usb.md) is an optional experiment for this exact revision after a serial stall. It runs separately from WRAITH and requires either an isolated Linux live boot or an existing WinUSB binding. The normal Windows COM driver remains unchanged.

## First stationary check, later

Follow the [owner's manual](https://dezosmanuals.com/wp-content/uploads/2021/07/1997-Buick-Riviera.pdf) and the adapter instructions. Leave the engine off. Park securely with the parking brake set. Preserve stable battery power, keep the check short and stop on abnormal behavior. Record a baseline before making any modifications.

| Step | Action | Evidence to retain |
| --- | --- | --- |
| 1 | Use **Scan for adapters** before and after attaching USB. Check the new port in Windows Device Manager. Close other scan or terminal programs. The desktop remembers the port details from this scan for each operation. | Adapter label, driver and USB hardware IDs. Keep serial numbers private. A port listing opens no device. |
| 2 | Select only the positively identified port. Begin with **J1850 VPW**, known baud or the starting value above, and the default 1,500 ms timeout. Click **Check adapter**. | **Save adapter check**. This resets and identifies the adapter with `ATZ` and `ATI`. No ECU query is sent. A banner is self-reported. |
| 3a | With ignition on, engine off and a qualified VPW adapter, choose **Send 01 00 once**. Stop on any unexpected result. | Save the check and the last ELM operation under **ELM serial transcript or RX log** before doing anything else. Keep the transcript even if the request failed. |
| 3b | After a verified reply, choose **Discover ECU** for a fresh check including continuation pages. | **Save discovery**. Check detected protocol, source addresses, adapter identity and advertised PIDs. |
| 4 | If multiple sources reply, identify the intended powertrain controller from independent service evidence and choose it explicitly. Stop if uncertain. | Keep the responder list. A common source such as `10` in hex is insufficient to identify the actual PCM or OS. |
| 5 | Select supported engine speed and coolant temperature where available. Choose **Read once**. | Save the log even if incomplete. Engine-off RPM should be zero if reported. Compare temperatures against known conditions and, if possible, an independent scan tool. |
| 6 | Only after a plausible first reading, click **Start log**. Start with the desktop's short 10-cycle, 1,000 ms interval, 30,000 ms limit. | Keep the original log. Check status, valid and missing counts, gaps and timing. Stop if behavior is unexpected. A completed log may still contain missing values. |
| 7 | Optional, after discovery, run **Read emissions status**. For explicit VPW, separately try **Check calibration IDs**. | Save status and save discovery again. The latter includes the optional results. Neither operation is required to log data. |
| 8 | End the session and release the adapter in accordance with its instructions. Reopen the saved discovery in **Review saved reports** and the log in **Open log** before closing. | Record build version, whether the engine stayed off, date, session settings, controller labels already known and any errors. Keep originals and copies separately. |

Desktop **Save adapter check**, **Save discovery**, **Save emissions status**, **Log JSON** and **NDJSON** show the path after a successful read-back. The default is `Downloads/WRAITH`. Save discovery again after a new status or ID check. Only the results present at the time of saving are included. Summaries, requests, issue reports and CSV use ordinary downloads. Confirm that those completed separately.

**Stop** requests cooperative cancellation. When a request is unanswered WRAITH checks cancellation between serial reads. A partial command already being written must finish or time out. Stopping a log preserves confirmed events. If the transport between the worker and UI loses its final record, **Partial NDJSON** saves only what arrived. It cannot be imported as a finished session.

The app keeps five recent sessions in memory. Unsaved vehicle logs have priority over rehearsals and imports. Closing while connected first requests a stop. Replacing the last remaining unsaved slot or discarding unsaved data requires an explicit choice. Do not rely on memory across crashes or a power loss. A CLI user can persist `wraith stream` incrementally.

## What a failure means

| Step or symptom | Next check |
| --- | --- |
| `port_changed` | The selection disappeared, became ambiguous or changed its OS details. Identify the device again, rescan, select the port and repeat the adapter check. Identical metadata cannot distinguish every swap. |
| No new COM port | Check driver, power and USB device identity. Some interfaces use a different API. Never test random ports. |
| `ATZ` or `ATI` timeout / garbled answer | Confirm power, rate, device interface and exclusive access. Stop if the adapter cannot establish a stable prompt. |
| `?` at a setup command such as `ATTP2` | Incompatible adapter command set is possible. Keep the issue report. Do not silently substitute persistent protocol commands. |
| `BUS BUSY`, `BUS ERROR` or `FB ERROR` | Stop and check the interface and wiring. A continuously active input can look like bus traffic. Do not assume the PCM is faulty. |
| `LV RESET` or `ERR94` | The adapter reports a reset. Check its supply, interface and wiring before further use. A low-voltage reset does not measure vehicle battery voltage. Repeat **Check adapter** and **Discover ECU** after the cause is resolved. |
| `BUFFER FULL` or a receive error | Replies may be lost or corrupt. Keep the original log and treat the failed exchange as unusable. Check the adapter's documentation and documented host rate. |
| `0100` no data / unable to connect | Check ignition and supported protocol, then compare with an independently confirmed working VPW scanner if available. A failure here does not prove a bad PCM. |
| Ambiguous ECU, changed banner or changed discovery | Stop, verify which device is connected and repeat discovery. Do not mix results from two controllers. |
| CRC error, malformed reply, reset or interrupted stream | Preserve the partial evidence. Check the physical interface and power. Do not discard an integrity failure or manufacture missing bytes. |
| Missing CALID, unadvertised fields, count disagreement | Retain the outcome as inconclusive. The controller may predate this service, reply too late, or return data outside the supported framing. |

The [ELM327 manual, pages 91–93](https://www.elmelectronics.com/wp-content/uploads/2020/05/ELM327DSL.pdf#page=91) describes these alerts. A third-party adapter may behave differently. WRAITH stops on a recognized adapter alert and preserves confirmed readings. A live alert invalidates the desktop's earlier check and module selection. Rehearsals leave those hardware settings untouched.

Check-engine status is the selected ECU's lamp command. A key-on bulb test can illuminate the physical lamp independently. Monitor completion and DTC counts are limited to the selected source and service. An absent list does not establish that there are zero faults. See [protocol scope](obd.md).

## Before sharing evidence

Keep a private copy of all original exports. A CLI request can contain a stable fingerprint derived from USB metadata, including the serial number when available. Treat this as private too. Review each file before sharing. Logs and discovery may contain a local port, adapter banner, timestamps and software identifiers. **Save discovery summary** in the offline viewer omits the adapter, port, source addresses, calibration IDs, codes and raw bytes. A separate **Save issue report** is available after a failure. It omits the port, arbitrary error text and serial numbers. Code and calibration evidence can still identify a vehicle configuration. Avoid publishing a VIN, label photograph, private serial number or proprietary binary.

A successful diagnostic check qualifies that combination of device, firmware, protocol, controller and operation only. For stock image work the next evidence is the installed service number, OS/software identity, trustworthy flash geometry and a separate, qualified acquisition method. See [Riviera backup research](riviera-backup-research.md).
