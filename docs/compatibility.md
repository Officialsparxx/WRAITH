# Compatibility

WRAITH 0.1 is a software-tested preview. No physical adapter, vehicle, flash chip or calibration definition has been verified. The initial target is the 1997 supercharged Riviera. Start with the [first-session guide](first-session.md).

| Operation | Current evidence |
| --- | --- |
| Synthetic map editing, projects and proposals | Desktop and browser, with native Rust validation on desktop. No ECU addresses or programming. |
| Table definition preview | Read-only matched binary, scaling and 3D inspection. No stock Riviera map supplied. |
| Inspect, hash, compare, manifest and verify | Offline byte checks only. Ordered chunk assembly is available through the CLI. |
| Offline diagnostic rehearsal | Eleven measurement and setup scenarios, four status scenarios and four VPW ID scenarios. Scripted data only. |
| Port inventory and adapter identity | Desktop and CLI. Listing opens nothing. The separate ATZ/ATI check resets the interface and reads its identity. |
| Mode 01 discovery and logging | ELM327-compatible serial interface. VPW and single-frame CAN decoders. No on-vehicle evidence. |
| Readiness and confirmed emissions faults | Selected-source PID 01. Positive VPW counts can trigger a bounded Mode 03 query when explicitly checking status. CAN support stops at the count. |
| Calibration ID | Optional VPW Mode 09. Delayed, absent, unadvertised or malformed data cannot establish a PCM identity. |
| Dyno and closed-course sessions | Offline evidence plans. No direct control, measured power, automatic correction or load validation. |
| AI tools | MCP snapshots of deliberately selected inputs. No live control. CLI has explicit read-only diagnostics. |
| ECU memory acquisition, restore, programming and fault clearing | Unavailable. |

A successful project validation checks the file structure and declared bounds. It does not validate a tune. A SHA-256 fingerprint is not an ECU checksum. An adapter appearing in a port list is not a successful handshake.

## First target: 1997 Buick Riviera

The reported configuration is stock and supercharged. The expected engine is L67. Confirm the installed PCM and software independently. See [stock-image research](riviera-backup-research.md) and the [backup API](backup.md).

HP Tuners' [GM vehicle list](https://www.hptuners.com/vehicles/gm-tuning/) includes the 1997–1999 Riviera 3.8, and its [getting-started instructions](https://docs.hptuners.com/VCM_Editor/Introduction/Getting_Started/) describe reading and writing through the OBD-II connector with an MPVI interface. This establishes commercial tuning support, not WRAITH support or suitability of an arbitrary cable. The physical connector can carry both standardized diagnostics and controller-specific programming. WRAITH currently implements a restricted set of diagnostic services.

The [Riviera DLC diagnosis](https://charm.li/Buick/1997/Riviera%20V6-3.8L%20SC%20VIN%201/Repair%20and%20Diagnosis/Powertrain%20Management/Computers%20and%20Control%20Systems/Testing%20and%20Inspection/Component%20Tests%20and%20General%20Diagnostics/Data%20Link%20Connector%20Diagnosis/) describes GM Class 2 communication with the PCM. The [Class 2 bus reference](https://www.public.asu.edu/~pheanis/documents/VBI_CLASS2.pdf) supports starting with standard-speed J1850 VPW. A valid discovery transaction and protocol report are still required on this specific car. See [diagnostics](obd.md) and [protocol references](obd-references.md).

Model year alone is insufficient. GM's [response to NHTSA, pages 1–2](https://static.nhtsa.gov/odi/inv/2002/INRL-EA02030-15755P.pdf) distinguishes 1996–1997 32U hardware from later P04 hardware for the covered **L36** vehicles. That evidence does not identify this L67 car. PCM Hammer developers use the term P04_Early and report reads of a 1997 controller in their [testing discussion](https://pcmhacking.net/forums/viewtopic.php?start=300&t=8008). Its source includes early 256 KiB and 512 KiB cases, so exact hardware/firmware identification and flash geometry remain prerequisites for a complete capture.

Current [PCM Hammer documentation](https://github.com/PcmHammer/PcmHammer/) lists P04 and several other families alongside P01/P59. Upstream support is useful research evidence; it does not establish WRAITH support or compatibility with this particular car.

## Adapter expectations

The listing for the **CmeRto USB OBD2 adapter** under evaluation advertises an HS/MS-CAN switch, V1.5 and PIC18F25K80. The “all OBD-II protocols” description is a claim. A CAN switch and processor label cannot establish a functioning VPW transceiver, correct DLC wiring, serial rate or ELM command set. No switch position has been established. The Elm [version and clone discussion](https://www.elmelectronics.com/wp-content/uploads/2017/01/ELM327DS.pdf) also makes a V1.5 label unsuitable as proof of genuine firmware. Try the existing cable for read-only diagnostics before deciding on new hardware.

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
