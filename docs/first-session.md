# First connection · 1997 supercharged Buick Riviera

**Status on December 25, 2026** · The desktop, CLI and replay transport have been exercised in software. No physical cable, vehicle, PCM, pin continuity or on-car readings have been verified. This guide prepares a future stationary diagnostic check. It does not read or change the calibration.

## Before the car is available

1. Launch `wraith-desktop.exe`. In **Vehicle → Offline rehearsal**, select the VPW key-on example. Click **Run rehearsal**. In **Live data** expect 48 valid readings, 12 missing and 12 paired RPM/pressure observations. A true zero RPM differs from an absent fuel trim.
2. Choose **Log JSON** or **NDJSON**. The desktop writes to a fresh file in **Downloads → WRAITH**, checks its contents and displays the path. Use **Open log** to reopen the result. **Review JSON** is a summary and **CSV** is for plotting. Neither can replace the original.
3. Try the multiple-responder example. Verify that a choice is required. In the bad-checksum rehearsal, only three earlier readings survive. A simulated low-voltage reset leaves four earlier readings. Try **VPW · bus busy**, save the issue report and look for `bus_busy` on `0100`. Compare with the silent-adapter, VPW-rejected and silent-ECU examples.
4. Use **Try status check** and **Try ID check** in Vehicle. The codes and calibration ID are invented examples. Choose the missing-fragment ID example. The incomplete value must never be shown as a usable ID.
5. In **Vehicle → Review saved reports**, open `examples/discovery.json`. Expect 11 advertised measurement channels and a scripted ID. Change the report type to **Emissions status** to check `examples/emissions.json`. Imported evidence never enables a vehicle operation.

## Identify the adapter

The product listing under review shows a CmeRto USB adapter with an HS/MS-CAN switch, an advertised PIC18F25K80 and a “V1.5” label. The vendor's claim of all-protocol support remains unverified. The processor number identifies neither the firmware in this particular unit nor its interface electronics. An adapter can respond to USB while lacking functioning J1850 VPW circuitry. See [the evidence](obd-references.md).

- Use the adapter manufacturer's connection procedure, switch guidance and supported Windows driver. There is no verified VPW switch position for this unit. Do not infer one from which CAN network is printed on the switch. Avoid moving the switch during communication.
- The initial bus choice is GM Class 2 using SAE J1850 VPW, ELM protocol **2**. VPW normally uses DLC contact **2**. A pin, a fully populated plug, or a working CAN test alone cannot validate the VPW circuit.
- A passive 16-conductor extension can bring all contacts out to a separate interface. It cannot add support to the active adapter. For a future custom tool see [ESP32 research](esp32-adapter-research.md).
- **38,400** is an initial host serial rate, distinct from **10.4 kbit/s** on the expected vehicle bus. Use a documented host rate when known. WRAITH never sweeps ports or guesses rates. Some adapters require DLC power to respond.

## First stationary check, later

Follow the [owner's manual](https://dezosmanuals.com/wp-content/uploads/2021/07/1997-Buick-Riviera.pdf) and the adapter instructions. Leave the engine off. Park securely with the parking brake set. Preserve stable battery power, keep the check short and stop on abnormal behavior. Record a baseline before making any modifications.

| Step | Action | Evidence to retain |
| --- | --- | --- |
| 1 | Use **Scan for adapters** before and after attaching USB. Check the new port in Windows Device Manager. Close other scan or terminal programs. The desktop remembers the port details from this scan for each operation. | Adapter label, driver and USB hardware IDs. Keep serial numbers private. A port listing opens no device. |
| 2 | Select only the positively identified port. Begin with **J1850 VPW**, known baud or the starting value above, and the default 1,500 ms timeout. Click **Check adapter**. | **Save adapter check**. This resets and identifies the adapter with `ATZ` and `ATI`. No ECU query is sent. A banner is self-reported. |
| 3 | With ignition on, engine off, choose **Discover ECU**. | **Save discovery**. Check detected protocol, source addresses, adapter identity and advertised PIDs. Require an actual valid response. |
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
