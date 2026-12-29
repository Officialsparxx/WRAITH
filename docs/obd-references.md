# Read-only OBD research and requirements

Initial review **2026-11-09**, updated **2026-12-25**. This document records the design basis for the ELM327 milestone, not a hardware certification. No adapter or vehicle was connected during this research. See [compatibility](compatibility.md) for the current build status.

“Read-only” means that WRAITH sends diagnostic requests and temporary adapter configuration, without intentionally changing ECU settings. It is not passive bus monitoring. Firmware reading, programming, actuator commands, DTC clearing, and arbitrary raw commands are outside this milestone.

## Target and uncertainty

The GM service information mirror for the supercharged VIN 1 model describes the [diagnostic connector](https://charm.li/Buick/1997/Riviera%20V6-3.8L%20SC%20VIN%201/Repair%20and%20Diagnosis/Powertrain%20Management/Computers%20and%20Control%20Systems/Data%20Link%20Connector/Description%20and%20Operation/) and [Class 2 path to the PCM](https://charm.li/Buick/1997/Riviera%20V6-3.8L%20SC%20VIN%201/Repair%20and%20Diagnosis/Powertrain%20Management/Computers%20and%20Control%20Systems/Testing%20and%20Inspection/Component%20Tests%20and%20General%20Diagnostics/Data%20Link%20Connector%20Diagnosis/). A [Class 2 interface reference](https://www.public.asu.edu/~pheanis/documents/VBI_CLASS2.pdf) describes VPW at 10.4 kbit/s. The [protocol pin summary](https://pro.repairsolutions.com/communication-protocols) shows pin 2 for VPW. This is the evidence for the initial protocol choice. Confirm with a valid response on the actual vehicle.

The target command dialect is ELM327. The pictured CmeRto adapter is marketed as V1.5 with an HS/MS-CAN switch. Elm’s [earlier ELM327 datasheet](https://www.elmelectronics.com/wp-content/uploads/2017/01/ELM327DS.pdf) discusses unofficial clone versions. An advertised processor or accepted identity command cannot establish VPW support.

## Manufacturer facts affecting implementation

The [ELM327 v2.3 datasheet](https://www.elmelectronics.com/wp-content/uploads/2020/05/ELM327DSL.pdf) is the primary reference. Page numbers below are printed page numbers.

| Topic | Fact | Pages |
| --- | --- | --- |
| Transactions | Commands end with CR; `>` marks readiness. Bare CR repeats the last command. Input during processing interrupts it. Ignore received NUL bytes. | 8–9, 12 |
| Persistence | Nonzero `ATSPn` saves despite `ATM0`; `SP0` has an explicit exception. `ATTPn` avoids immediate saving; use `ATM0` to prevent saving after connection. | 22, 27–29 |
| Selection | Protocol 2 is VPW; 0 searches automatically. `TPA2` prefers VPW before searching. `ATDPN` prefixes automatic selection with `A`. | 18, 27–29 |
| Framing | `ATH1` exposes J1850 headers and checksum. Third header byte identifies transmitter. With CAN, `ATH1` also exposes PCI/padding despite `CAF1`; `D0` suppresses DLC display. | 14, 17–19, 40–46 |
| Timing | Pre-April-2002 J1850 requests required at least 100 ms spacing. Adaptive response timing is enabled by default. | 34, 55 |
| Errors | `NO DATA` means no reply within timeout; `STOPPED` means interruption. `BUFFER FULL` loses data; `LV RESET` resets adapter state. | 91–93 |

## WRAITH engineering policy

These are implementation requirements chosen for this project; the references do not certify their implementation.

- Open only the user-selected port. Keep a single worker responsible for it, with one outstanding command and bounded input, output, queue, and elapsed time. Do not probe unrelated ports.
- The adapter check uses `ATZ` and `ATI`. Full initialization continues with `ATM0`, `ATE0`, `ATL0`, `ATS1` and `ATH1`. Explicit VPW goes to `ATTP2` directly. Automatic discovery adds `ATCAF1` and `ATD0` before `ATTP0`. Require the expected acknowledgement at each step. Do not write programmable parameters.
- Discover with `0100`, then query `ATDPN`. Apply the parser for the identified protocol. Unsupported protocols remain unsupported, even when the adapter recognizes them.
- Maintain supported-PID sets per responder; bind subsequent samples to the selected responder. Preserve the full CAN identifier. Never combine one ECU's capabilities with another ECU's values.
- Parse complete prompt-terminated transactions across arbitrary serial chunks. Remove only the exact command echo. Reject malformed frames, wrong service/PID/length, negative replies, unknown text, and mixed error/data transactions. Missing data must not become zero or a fresh sample.
- Retain source, request/receive timestamps, raw diagnostic evidence, and quality status in logs. Mark stale measurements and data loss. Reconnect after adapter resets rather than trusting previous configuration.
- Enforce conservative request pacing and avoid response-count shortcuts. Scope initial CAN support to validated single-frame replies; multi-frame VIN/firmware transport requires separate work.
- Enforce the diagnostic allowlist in Rust, including requests originating from the GUI or CLI. Browser previews must never claim a hardware connection.

## Readiness, codes and identifiers

- The legacy [SAE J1979 April 2002 service descriptions](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=32) and [PID 01 bit table](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=100) distinguish the selected ECU's lamp command and confirmed DTC count. The lamp may be illuminated during a functional bulb test despite an off command. The [May 2007 revision](https://www.autonerdz.com/yabbfiles/Attachments/1979v3.pdf#page=115) adds compression-ignition distinctions. Earlier spark layouts may report the legacy A/C monitor. These are historical document mirrors.
- The [ELM327 code discussion](https://www.elmelectronics.com/wp-content/uploads/2020/05/ELM327DSL.pdf#page=36) and the SAE Mode 03 examples inform confirmed-code parsing and padding. A count and a retrieved list are distinct observations. Neither proves a particular part failed.
- [J1979 April 2002 section 5.9](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=51) and [Appendix G](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=153) describe non-CAN Mode 09 support, counts, CALID fragments and possible delays. This later standard cannot establish what a 1997 controller implements. The current one-shot policy deliberately skips a retry and returns an inconclusive result on `NO DATA`.

## Independent validation references

For a supported-PID reply `41 00 A B C D`, interpret the four bytes in transmission order, most significant bit first: PID `01` is A's top bit and PID `20` is D's bottom bit. The original [python-OBD discovery implementation](https://github.com/brendan-w/python-OBD/blob/master/obd/obd.py) and [bit-array implementation](https://github.com/brendan-w/python-OBD/blob/master/obd/utils.py) provide an inspectable cross-check. Its [command table](https://python-obd.readthedocs.io/en/latest/Command%20Tables/) documents the discovery ranges. These are implementation references, not a replacement for SAE specifications.

For independent J1850 frame integrity checking, CRC-8/SAE-J1850 uses polynomial `0x1D`, initial value `0xFF`, final XOR `0xFF`, and no input/output reflection. AUTOSAR supplies independent known-answer vectors, including `00 FF 55 11` → `B8`. [AUTOSAR CRC specification, sections 7.2.1.1 and 8.3.1.1](https://www.autosar.org/fileadmin/standards/R21-11/CP/AUTOSAR_SWS_CRCLibrary.pdf)

Windows `FlushFileBuffers` is not bounded by serial write timeouts. A bounded application must avoid assuming that setting a port timeout bounds a later flush. [Microsoft serial read/write documentation](https://learn.microsoft.com/en-us/windows/win32/devio/read-and-write-operations) The [serialport Windows implementation](https://docs.rs/crate/serialport/4.10.1/source/src/windows/com.rs) exposes this concern through `flush()`.

Required fixture coverage includes chunk boundaries, echo/CR/LF/NUL variations, multiple responders, bitmap edge bits, corrupt CRC, CAN PCI length and padding, incomplete prompts, adapter resets, unplug/timeouts, rejected requests, cancellation, queue pressure, and logging failures. Simulated tests establish software behavior only; label bench and vehicle evidence separately.

The WRAITH implementation is original GPL-3.0-or-later work. References authorize no copying of proprietary firmware, calibration maps, kernels, or vendor binaries. Any future borrowed implementation requires its own license and attribution review.
