# WRAITH-Link file review

On January 2, 2027, the first on-car discovery attempt returned a supported-PID bitmap. A separate supervised snapshot captured 17 matching positive replies, one per advertised channel. Both used J1850 VPW with the vehicle stationary, ignition on and engine off. The Link controller owned the port. WRAITH verified the saved files offline. Those results establish a two-way path for these read requests only.

## Choose the review for the file

In **Vehicle** or **WRAITH-Diagnostics.html**, open one recording at a time. Keep each original, the matching log and the operator’s notes together.

| Saved input | Panel | What to look for |
| --- | --- | --- |
| `.probe.txt` plus optional `.probe.log` | **One request · 01 00** | Match both lines, request, echo, later response, source, support bits and CRCs. A bitmap contains no measured values. |
| `.fixture.txt` with optional `.fixture.log` | **One request · 01 00** | This is detached fixture evidence, including runs with only a local echo. |
| `.snapshot.tsv` | **Mode 01 snapshot** | Expand a row for both full frames and times. The snapshot is sequential. The 17 responses have individual clock origins. |
| `.codes.tsv` | **Mode 03 · stored codes** | Review a single fragment with up to three code slots. A Mode 01 count does not name a code. |
| Multiple closed recordings | **Review visit files** | Each file or explicit pair receives an independent result. Save a private inventory and compare hashes after copying. |

A TSV reader never opens a sibling log. Keep the engineering record even for failed runs. An interrupted session may have a valid prefix of saved pairs, or no readable rows at all. The last recorded pair does not identify the last attempt on the bus. Missing rows cannot distinguish a transmission failure from a later recording failure. Do not repeat a request automatically.

### Rehearse offline

Try **All 17 pairs**, **Partial · 3 pairs** and **MIL on · 2 codes** in the snapshot panel. In the partial sample the first three values are present and the other 14 stay missing. In the full sample the oxygen sensor voltages have unavailable secondary trims. In the MIL sample one secondary trim is zero. Use **Metric** or **US** for display. The CSV and JSON retain original units. Changing a display filter never removes a row from an export.

Try the four **Synthetic code sample** choices. The zero-entry example represents padding in one frame. It cannot establish that the vehicle has no faults. Keep all practice filenames marked `synthetic`. The built-in TSV contents are also recognized if renamed. Files outside those examples have unverified origin. The file formats have no authentication data.

### Windows file-only startup

Use a local absolute path to exactly one closed file. Keep the supplied WebView2 loader with the executable. These examples use placeholder paths.

```powershell
.\wraith-desktop.exe --review-pid00 "C:\Recordings\first.probe.txt"
.\wraith-desktop.exe --review-snapshot "C:\Recordings\run.snapshot.tsv"
.\wraith-desktop.exe --review-codes "C:\Recordings\read.codes.tsv"
```

The normal vehicle command handlers are absent in these windows. An invalid file, missing file or extra argument following a recognized review flag still opens the isolated viewer. The viewer receives the bounded startup content without an input path. It cannot use that interface to open another path. Its file picker remains available. Neither the desktop review windows nor the portable HTML performs a hardware check.

From the source tree with the JavaScript dependencies installed, `node scripts/review-snapshot.mjs <file.snapshot.tsv>` prints private JSON. Exit 0 means all 17 rows passed. Exit 2 means a valid shorter prefix. Exit 1 means rejection. For `node scripts/review-codes.mjs <file.codes.tsv>`, exit 0 means one valid fragment, even if every slot is padding. Neither result attests to hardware.

## What a snapshot means

| PID | Reading | Interpretation |
| --- | --- | --- |
| 0C | Engine speed | rpm. A recorded zero can be valid with the engine off. |
| 05, 0F | Coolant and intake air | °C in the file review, optionally shown as °F. |
| 11, 04 | Throttle position and calculated load | Percentages, recorded separately. |
| 0B | Manifold absolute pressure | kPa absolute or psia. It reports absolute pressure. |
| 10, 0D | Mass airflow and road speed | g/s and km/h, optionally lb/min and mph. |
| 0E | Ignition timing advance | Degrees before top dead center. |
| 06, 07 | Bank 1 short- and long-term fuel trim | Percentages. Interpret alongside fuel-system state and operating conditions. |
| 03 | Fuel-system state | Two status fields. This current-data PID is distinct from the Mode 03 code service. |
| 13 | Oxygen sensor presence | Bit 0 denotes Bank 1 Sensor 1. Bit 1 denotes Bank 1 Sensor 2. The mask describes locations. Sensor health requires additional evidence. |
| 14, 15 | Oxygen sensor voltages | Volts and a secondary trim field. The trim byte `FF` means unavailable. `80` means 0%. |
| 1C | OBD compliance | A reported standard plus its raw value. Unknown values stay in hex. |
| 01 | Indicator command, confirmed code count, readiness | Readiness completion applies only to supported monitors. The indicator command is independent of visually checking the lamp. |

The fuel, readiness, location and voltage fields follow [SAE J1979, April 2002, Appendix B](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=100), in particular [Table B10 for sensor locations](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=106). The [legacy Mode 03 layout in section 5.3](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=33) carries three two-byte slots per response frame. This edition postdates the vehicle. The original bytes are retained for comparison. No single key-on reading can establish running behavior, sensor performance or the cause of a fault.

## File checks

* Both TSVs require uppercase contiguous hexadecimal frames including J1850 CRC, decimal times in microseconds with no leading zeros, literal tabs, ASCII and a final LF. CRLF, byte-order marks, mixed records, a header alone and broken tails are rejected. Do not edit or resave in spreadsheet software.
* The 4,096-byte snapshot format uses `index`, `pid`, `tx_hex`, `rx_hex`, `echo_release_us`, `reply_start_us`, `max_poll_gap_us` in that order. Indices begin at 1. The only accepted order is a nonempty prefix of `0C 05 11 0B 0F 10 04 0D 0E 06 07 03 13 14 15 1C 01`. The reader requires a matching positive Mode 01 response from source `10` with the expected width.
* The 512-byte code format omits the `pid` column. Exactly one row with index 1 is accepted. The response must contain service `43`, six data bytes and a valid CRC from the same expected source. Repeated codes or nonzero slots after padding reject the file. The reader does not infer a complete list, pending codes or permanent codes.
* The nominal request time T includes start-of-frame and every transmitted byte through CRC. Echo release must fall from T through T + 22 µs, and the response must begin at least 281 µs after release. The shortest receive duration uses 164 µs for the start, 35 or 97 µs per symbol, then 240 µs for the end. The response must finish strictly before T + 120,000 µs using that lower bound. Maximum poll gap is 1–24 µs. The Link file limits cannot establish physical-layer compliance.
* In all views the raw inputs, filenames, hashes, values and generated exports are private. The source address alone cannot authenticate an installed controller or a calibration. The package contains no real visit recordings.

## What remains separate

A supported bitmap is limited to that service, page and responding address. Unknown or other-source records can still be examined as complete VPW frames in the frame viewer. Only documented and verified fields receive physical units. No reader initiates a clear, actuation, programming session or firmware restore. The write lab is a simulation on invented data. See [evidence and limits](diagnostic-evidence.md) and [the next-visit guide](next-visit.md).
