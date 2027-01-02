# Compatibility

WRAITH 0.1 is a preview. On January 2, 2027 the separate WRAITH-Link Rev C controller obtained a discovery reply from the 1997 supercharged Riviera and then a complete 17-pair snapshot with ignition on and engine off. WRAITH checked the saved files. The passive listener, USB receiver, independent ELM interface and programming tools have different capabilities. The loaded connector waveform, installed PCM part and software numbers, flash geometry and calibration definitions remain unverified. See the [next-visit guide](next-visit.md).

| Operation | Current evidence |
| --- | --- |
| Synthetic map editing, projects and proposals | Desktop and browser, with native Rust validation on desktop. No ECU addresses or programming. |
| Table definition preview | Read-only matched binary, scaling and 3D inspection. No stock Riviera map supplied. |
| Inspect, hash, compare, manifest and verify | Offline byte checks only. Ordered chunk assembly is available through the CLI. |
| Offline diagnostic rehearsal | Eleven measurement and setup scenarios, four status scenarios and four VPW ID scenarios. Scripted data only. |
| Port inventory and adapter identity | Desktop and CLI. Listing opens nothing. The separate ATZ/ATI check resets the interface and reads its identity. |
| Rev C receiver and file review | Exact RX identity at 38,400, monitor only. Three normal USB-only stops on January 2, 2027. Released LISTEN, SCOPE, PULSE and FIXTURE have separate file readers. SIM and VBAT-SIM are excluded from the receiver and vehicle requests. |
| One-request file review | FIXTURE v1 and PROBE v1 with optional digital logs. One detached fixture recording showed a local echo on January 2, 2027. A separate PROBE captured an independent vehicle reply, checked against the digital trace. The 18 paired first-read examples are synthetic. |
| Mode 01 discovery and logging | ELM327-compatible serial interface. VPW and single-frame CAN. 75 numeric fields, up to 12 per log. No on-vehicle ELM test yet. |
| Link Mode 01 snapshot | One on-car run yielded all 17 saved pairs. Offline review accepts an ordered prefix and withholds absent values. Each row has its own time origin. |
| Link Mode 03 fragment | A separate one-frame file reader. Four synthetic examples. The Mode 01 status count cannot identify the codes. |
| VPW first check and detail | One PID 00 exchange. Selected-source current fields, pending codes and frame 00 freeze data have scripted tests only. See [evidence limits](diagnostic-evidence.md). |
| Readiness and confirmed emissions faults | Selected-source PID 01. Positive VPW counts can trigger a bounded Mode 03 query when explicitly checking status. CAN support stops at the count. |
| Calibration ID | Optional VPW Mode 09. Delayed, absent, unadvertised or malformed data cannot establish a PCM identity. |
| Dyno and closed-course sessions | Offline evidence plans. No direct control, measured power, automatic correction or load validation. |
| AI tools | MCP snapshots of deliberately selected inputs. No live control. CLI has explicit read-only diagnostics. |
| ECU memory acquisition, restore, programming and fault clearing | Unavailable. |

A successful project validation checks the file structure and declared bounds. It does not validate a tune. A SHA-256 fingerprint is not an ECU checksum. An adapter appearing in a port list is not a successful handshake.

## First target: 1997 Buick Riviera

The reported configuration is stock and supercharged. The expected engine is L67. Confirm the installed PCM and software independently. See [stock-image research](riviera-backup-research.md) and the [backup API](backup.md).

HP Tuners' [GM vehicle list](https://www.hptuners.com/vehicles/gm-tuning/) includes the 1997–1999 Riviera 3.8, and its [getting-started instructions](https://docs.hptuners.com/VCM_Editor/Introduction/Getting_Started/) describe reading and writing through the OBD-II connector with an MPVI interface. This establishes commercial tuning support, not WRAITH support or suitability of an arbitrary cable. The physical connector can carry both standardized diagnostics and controller-specific programming. WRAITH currently implements a restricted set of diagnostic services.

The [Riviera DLC diagnosis](https://charm.li/Buick/1997/Riviera%20V6-3.8L%20SC%20VIN%201/Repair%20and%20Diagnosis/Powertrain%20Management/Computers%20and%20Control%20Systems/Testing%20and%20Inspection/Component%20Tests%20and%20General%20Diagnostics/Data%20Link%20Connector%20Diagnosis/) describes GM Class 2 communication with the PCM. The [Class 2 bus reference](https://www.public.asu.edu/~pheanis/documents/VBI_CLASS2.pdf) supports starting with standard-speed J1850 VPW. The recorded Link request and response used VPW. An independent ELM interface still requires its own protocol check and discovery transaction. See [diagnostics](obd.md) and [protocol references](obd-references.md).

Model year alone is insufficient. GM's [response to NHTSA, pages 1–2](https://static.nhtsa.gov/odi/inv/2002/INRL-EA02030-15755P.pdf) distinguishes 1996–1997 32U hardware from later P04 hardware for the covered **L36** vehicles. That evidence does not identify this L67 car. PCM Hammer developers use the term P04_Early and report reads of a 1997 controller in their [testing discussion](https://pcmhacking.net/forums/viewtopic.php?start=300&t=8008). Its source includes early 256 KiB and 512 KiB cases, so exact hardware/firmware identification and flash geometry remain prerequisites for a complete capture.

Current [PCM Hammer documentation](https://github.com/PcmHammer/PcmHammer/) lists P04 and several other families alongside P01/P59. Upstream support is useful research evidence; it does not establish WRAITH support or compatibility with this particular car.

## Adapter expectations

### Windows USB observations

On 2026-12-29 a USB interface reporting **QBD Virtual COM Port** (`0918:7104`, revision 0100) first appeared as COM3 with Windows Code 10 and status `0xC00000B5`. The serial list was empty. After a reconnect and a separate CH341 package installation, Windows reported problem code 0 and listed COM3. The selected driver in both snapshots was Microsoft's `usbser.inf` 10.0.26100.10248, matched by USB class 02, subclass 02, protocol 01. The installed CH341 INF did not list that VID/PID. The timing alone cannot establish why the startup failure cleared.

The restricted test session received Win32 error 5 during `CreateFileW`. In a separate local Windows session the open succeeded in about 1 ms. The first [GetCommState](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getcommstate) never completed within the 15-second test deadline. That happened before applying 38,400 baud or sending serial data.

An independent synchronous test skipped the settings calls. Both USB-only and with the vehicle connector attached, four bytes arrived before the command. The powered comparison recorded `00 3F 0D 0A`. This is startup input, not a response to `ATI`. Windows accepted the four-byte write in both runs. No response bytes arrived within the respective 1.5 s and 4 s windows. Both reached `CloseHandle` and hit the overall deadline before confirming release. The host rate was inherited and remains unknown. These tests establish a reproducible Windows serial problem but do not distinguish host controller, driver and adapter firmware faults. No vehicle request was sent. See the [local diagnostic procedure](first-session.md#qbd-virtual-com-port).

In a separate USB-only run, COM3 opened and the device identity matched again. Requesting [SETDTR](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-escapecommfunction) then stopped progress for the entire remainder of the 15-second test. No serial command went out in that run. The two USB-A sockets were on ports 1 and 2 of the same AMD XHC1 root hub. Different failures on these sockets do not constitute an independent host test. Compare on a different controller or another computer before attributing the fault to the cable alone.

### USB control transfers on this cable

On 2026-12-29, three [USB-only traces](first-session.md#inspect-a-qbd-stall-with-windows-usb-tracing) captured the same QBD revision on the ASUS. Windows opened COM3 in each run. The adapter's USB CDC ACM descriptor (`04 24 02 02`) advertises support for all three requests below, per the [CDC specification, ACM capabilities bit 1](https://cscott.net/usb_dev/data/devclass/usbcdc11.pdf). The Windows USB stack recorded each submission with no corresponding completion before capture stopped. These intervals are lower bounds, measured from submission to the end of each trace.

| Test | Pending USB request | Time observed | Serial result |
| --- | --- | ---: | --- |
| Read current settings | `GET_LINE_CODING` | 14.52 s | Stopped before selecting a rate or sending a command. |
| Bypass configuration, then close | `SET_CONTROL_LINE_STATE` | 10.14 s | The four-byte reset write completed. No reply arrived in four seconds. Closing COM3 stalled. |
| Request 38,400 directly | `SET_LINE_CODING` | 14.47 s | Rate change unconfirmed. No command sent. |

For the bypass test the port log records `ATZ` plus carriage return. The corresponding USB OUT transfer completed with four of four bytes in 0.068 ms. The four startup bytes arrived **before** the write. The two receive requests cancelled at close returned zero bytes. No `ATI` followed. These header-only traces reported no lost events or buffers. They cannot confirm physical delivery or adapter execution.

The USB control stalls reproduce without the car. Neither a working baud rate nor vehicle protocol support has been established. Keep the [Microsoft CDC driver](https://learn.microsoft.com/en-us/windows-hardware/drivers/usbcon/usb-driver-installation-based-on-compatible-ids) for now. An independent host test of the settings read is more informative than changing scan software or forcing a CH341 driver. If that read succeeds elsewhere, compare the host USB stack and controller. Repeated failure across independent hosts would strengthen the case for an adapter fault or firmware limitation.

### Identifying the cable

The switchless adapter in the six bench photos appears marked **SWZ-USB** on the main board and **XD6** on the small connector board. A metal can reads `24.000`. The exposed eight-lead IC near the vehicle connector cannot be a packaged [CH340T (20 pins)](https://datasheets.diptrace.com/wch/CH340G.pdf) or [PIC18F25K80 (28 pins)](https://ww1.microchip.com/downloads/en/DeviceDoc/39972b.pdf). The last close-up suggests [LM393](https://www.ti.com/product/LM393), a dual comparator, but the marking is too blurred for confirmation. The black encapsulant hides the central electronics. Leave it intact. The photos establish neither a specific USB chip nor an accessible UART.

**Connector assessment, high visual confidence.** In the first connector close-up the molded numbers read 16 through 9 from left to right. The XD6 board ends between 12 and 11. Pins 11, 10 and 9 extend past its edge with no attached conductors. The component-side photos show three bare positions on the other row, corresponding to 3, 2 and 1. Some contacts within the board outline also appear to pass through clearance holes. No continuity measurements have been taken.

| Vehicle link | Required contacts | Evidence on this unit |
| --- | --- | --- |
| [J1850 VPW](https://learn.sparkfun.com/tutorials/getting-started-with-obd-ii/obd-ii-protocols), expected for the Riviera PCM | 2 | Direct inspection found a bare metal tail with no solder, wire or board contact. No concealed connection has been demonstrated. |
| [Ford MS-CAN](https://forum.forscan.org/viewtopic.php?t=4) | 3 and 11 | Both appear outside the wired area. Electronic switching requires a connection to both contacts. |
| Ford HS-CAN | 6 and 14 | Within the area covered by the board. Electrical continuity and protocol support are unverified. |

Treat this unit as unsuitable for the Riviera unless new physical evidence shows pin 2 reaches a functioning VPW circuit. A remembered voltage display could reflect a previous working laptop-to-adapter connection. An ELM-style [AT RV](https://elmelectronics.com/wp-content/uploads/2020/05/ELM327DSL.pdf#page=31) reading can come from local input sensing without a PCM response. The historical baud setting and source of that display are unknown. An absent vehicle connection would not explain the separate [USB-only stall](#usb-control-transfers-on-this-cable).

#### Before salvaging the plug

1. Keep the cable unplugged at both ends and check that it is unpowered. Use the molded numbers. The front and rear views are mirrored. Check the meter with its probes together and apart.
2. Confirm pin 2 at the mating face reaches its bare tail. Check a visibly soldered contact such as 16 against its own solder joint as a positive control. These checks establish probe contact and orientation only.
3. Keep one probe on pin 2. Check each individual joint on the header between XD6 and the main board, then each other connector contact. Record resistance, including any stable finite readings below or above the [beeper threshold](https://www.fluke.com/en-us/learn/blog/electrical/what-is-continuity). Recheck unusual readings with the probes reversed. A near-zero reading indicates a conductive path worth tracing before separation. Open readings throughout strongly disfavor a hidden metal link.
4. Before reusing the plug, map all sixteen face contacts to their tails and check for unwanted connections again after separation. A populated plug does not supply the VPW electronics.

A [CRT3 product description](https://www.shopabunda.com/products/elm327-obd2-usb-adapter-diagnostic-coding-tool-with-ms-can-hs-can-switch-compatible-with-ford-f150-f250-lincoln-mazda-mercury-code-reader-vehicle) names the CH340T USB driver and three Windows diagnostic programs. The [WCH package](https://www.wch-ic.com/downloads/CH341SER_EXE.html) is for CH340/CH341 interfaces. Check the supported IDs for the specific package. For example, [this Windows 11 driver](https://www.catalog.update.microsoft.com/ScopedViewInline.aspx?updateid=dbfa2e87-c6a7-438b-9882-1b61b780c6b6) lists four IDs, none matching `0918:7104`. Retail listings cannot identify an individual interface.

The [CmeRto CRT3 listing for B0CBV86X8V](https://www.desertcart.co.uk/products/545277378-obd2-usb-adapter-with-a-diagnosis-of-ms-can-hs) and its [setup image](https://m.media-amazon.com/images/I/71SUwi0lftL.jpg) give conflicting driver advice. The image describes automatic detection. WCH includes the **CH340T** in the same CH341SER package as the CH340G. The signed CH341SER driver present on the test PC (3.3.2011.11) and the [reported ID list for 4.0.2026.02](https://techbenchlab.com/ch340-driver-windows/) both omit `0918:7104`. The original CRT3 disc contents remain unverified.

One [owner report](https://www.elektroda.pl/rtvforum/topic4076066.html) pairs `0918:7104` revision 0100 with a chip marked `CM060 XF3502`. Another [owner on 4PDA](https://4pda.to/forum/index.php?showtopic=639908&st=24000) reports that marking and the QBD Virtual COM Port name in posts 24011 and 24018. No such marking can be identified in the SWZ-USB photos. For recovered media, inspect the INF hardware IDs and driver signature before considering installation. An INF that simply selects the existing Windows USB serial driver would need additional evidence of a behavior change.

For independent comparisons, the publishers offer [ScanMaster-ELM demo](https://www.wgsoft.de/download/summary/4-scanmaster/13-scanmaster-elm-demoversion), [legacy ScanTool.net software](https://www.scantool.net/downloads/diagnostic-software/) and [PCMSCAN](https://www.palmerperformance.com/downloads.php). Windows 11 support for the legacy versions is unverified. These are optional diagnostic applications. WRAITH does not require them, and they can send vehicle queries or claim the port. Close them before running the adapter check.

The **CmeRto USB OBD2 adapter** listing advertises a switch, V1.5, PIC18F25K80 and all-protocol support. The Elm [version and clone discussion](https://www.elmelectronics.com/wp-content/uploads/2017/01/ELM327DS.pdf) makes a V1.5 label unsuitable as proof of genuine firmware. Keep this particular adapter on the bench pending pin 2 verification and reliable adapter identification.

OBD-II diagnostic access and calibration programming are different capabilities. USB describes the computer connection; the adapter also needs the correct vehicle electrical interface, firmware behavior, and programming transport. [SAE J2534](https://saemobilus.sae.org/standards/j2534-1_5_00-recommended-practice-pass-thru-vehicle-programming) standardizes a pass-through interface while leaving the programming sequence to vehicle-specific software.

| Adapter class | Research status |
| --- | --- |
| Generic USB / ELM327-compatible cable | Identify the actual device; no flash capability assumed |
| OBDX Pro VX / GT | Manufacturer advertises J1850 VPW and CAN; candidates for later testing, not WRAITH-certified |
| Tactrix Openport 2.0 | Published J1850 support is pending; not a default choice for a VPW target |
| Other J2534 interface | Verify supported protocol, driver API/bitness, and exact device behavior |

Manufacturer references: [OBDX Pro](https://obdxpro.com/), [Tactrix pinout](https://www.tactrix.com/index.php?FontSize=font-large&Itemid=53&id=76%3Awhat-are-pinout-and-pin-functions-of-the-openport-20&option=com_content&view=article), [ELM327 datasheet](https://www.elmelectronics.com/wp-content/uploads/2016/07/ELM327DS.pdf). No hardware purchase is required to use the current editor.

## Evidence needed before hardware support

1. Record engine variant, PCM service/hardware identifiers, actual firmware identifiers when obtainable, and adapter model/firmware. Keep full VINs and serial numbers out of public reports.
2. Validate the implemented bounded, read-only transport on actual hardware. Current fixtures are published examples and scripted responses, not captures from this Riviera. Port enumeration does not complete this step.
3. Establish reliable identification and repeatable original reads on a spare bench controller, then retain hashed backups and test evidence.
4. Develop an independently licensed definition matched to the exact image layout, including encoding, units, regions, and ECU checksums.
5. Implement programming only with verified identity/region checks, power requirements, interruption handling, read-back verification, and a demonstrated recovery procedure.

Future compatibility records should identify ECU hardware, OS/calibration version, adapter and firmware, operation, evidence level, and test date. Separate documented, bench-verified, and vehicle-verified claims. Unknown combinations remain unsupported.

Initial sources checked 2026-11-09. Diagnostic and backup research updated 2026-12-25. See [references](references.md) for provenance and reuse limits.
