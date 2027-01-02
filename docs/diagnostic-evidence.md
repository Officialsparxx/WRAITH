# WRAITH diagnostic evidence

Use the [visit checklist](next-visit.md) and [Link file guide](link-readers.md). On January 2, 2027 a supervised key-on, engine-off Riviera session produced one positive Mode 01 discovery response. A separate run returned all 17 advertised channel replies. These observations do not establish the installed PCM service number, calibration, electrical margin or programming behavior.

## Where the evidence ends

| Observation | Established | Still unknown |
| --- | --- | --- |
| A serial device appears | The operating system enumerated the device | Which program it is running and whether the vehicle side works |
| Normal RX reset, identity and stop | The host and receiver exchanged adapter commands | Anything about vehicle power, the connector or received VPW |
| LISTEN ticks | The ESP reported activity counters | Whether the vehicle was connected, and the cause of zero activity |
| A changing SCOPE window or an edge count | The sampled local input changed | Voltage at the vehicle connector and the sender |
| A valid frame from the receiver | The receiver supplied bytes with a consistent checksum | Sender identity, authenticity and whether a specific request caused the frame |
| A checked `01 00` reply | A matching response and source were returned in that operation | Physical identity of that source and support for other pages, modes or writes |
| Repeatable reads from the selected source | That interface, controller and operating condition produced those responses | Any capability to read a full image, change persistent data or recover from an interruption |

On January 2, 2027 the Link investigation recorded **three USB-only RX captures** using the Rust monitor with an ordinary Rev C RX image. They ended normally in 3,098, 3,051 and 3,087 ms. The first and last contain no input before the nine bytes of `STOPPED\r>`. A detached 30 s SCOPE recording saw no trigger in 2,343,750 samples. The simulated-voltage experiment was separate. A third-party client advanced after seeing simulated 12.6 V, but its attempted vehicle query was blocked on the host. Normal RX was restored for the last test. The four earlier passive recordings showed no edges or frames, including a window reported to have ignition on. A passive listener makes no requests, so these recordings do not isolate the cause. Original private recordings are deliberately excluded from the portable package.

A later USB-only **detached FIXTURE** run recorded 25 timer starts, 50 local echo transitions and no later input edges (`−7`). The two-line record reported release at 4,749 µs. The digital log had 77 samples at a 160 MHz clock. SEND and LISTEN each had 50 transitions and decoded `68 6A F1 01 00 17` with valid CRC. Peak absolute interval errors were 2.075 and 3.975 µs respectively. LISTEN followed SEND by 0 to 2.750 µs. The last LISTEN edge occurred at 4,749.738 µs. This verifies local digital loopback in that one trial. No vehicle was connected. That detached trial could not establish a PCM reply or loaded connector voltage.

Later, the operator reported two key-on intervals during one closed 165-tick listener recording. Neither interval showed passive input. The subsequent supervised PROBE captured a separate response from address `0x10` after the local echo. Both CRCs passed. The final 82 LISTEN transitions started 12.6084 ms after the last echo edge. The controller advertised 17 Mode 01 PIDs. The later 17-pair file passed order, service, length, source, CRC and timing checks. No independent ELM session, Mode 03 code list, write verification or under-load signal measurement follows from these records.

## Open and preserve

**WRAITH-Diagnostics.html** is a single offline file. It has no serial bridge. Use the matching **Vehicle** panels in the desktop for the same reviews. Example data is synthetic. Import cannot enable a live command. Downloads use the local browser or WebView download path unless the desktop displays a verified path. Check the file exists before dismissing a review.

| Input | Review | Preserve |
| --- | --- | --- |
| `*.snapshot.tsv` | **Mode 01 snapshot** checks 1–17 pairs in the fixed order. Raw frames, original units, status, readiness and per-request times. | Original TSV and separate engineering log. CSV and JSON exports contain private data. |
| `*.codes.tsv` | **Mode 03 · stored codes** checks a single three-slot fragment. No completeness claim. | Keep the original file and log, even after an unsuccessful attempt. |
| Matched `listen-*.txt` and `listen-*.health.tsv` | **Review WRAITH-Link capture**. Where supported, **Follow growing files** checks both handles about once a second. A partial row waits for a newline. A stale or replaced recording must be checked. | Both originals, including the final status, plus separately saved visit notes. End file following and open the completed pair for a final review. |
| `*.scope.txt` or `*.pulse.txt` | Local input scope or pulse panel. Zoom the SCOPE trace and inspect clipping and threshold crossings. | Original text. CSV is an aid for plotting and omits acquisition context. |
| `*.probe.txt` | **One request · 01 00** validates PROBE v1, shows the two recorded lines, echo and post-release timing, raw reply, source, CRC and supported PID mask. | Keep the original and any separate engineering trace. File origin and electrical safety remain unverified. |
| `*.fixture.txt` | **Open fixture result** checks the isolated experiment's sequence, counters, release and timing. | Entire original file. A request echo or an interrupted test is insufficient. Never infer vehicle qualification. |
| `*.fixture.log` or `*.probe.log` | **Compare digital edges** pairs the trace with its matching two-line result. Select a frame and step through the original intervals. | Both originals. The edge CSV preserves tick counts and digital pin levels. Timer-only logs are excluded. |
| `*.rx.json` | **ELM serial transcript or RX log** checks the receiver record, stop bytes and each complete frame. | Private receiver log with host elapsed time, exact chunks, stop status and any partial line. |
| `*.elm.json` | The same panel shows transmitted command labels, adapter byte counts, diagnostic reply bytes, framing and errors. Switch escaped text to hex for nonprinting bytes. | **Load last ELM operation** and **Save private transcript** while the recording is available. **Review recent operations** lists retained snapshots. An identity command may have counts only. |
| Saved VPW check or detail JSON | The same panel revalidates the frames and source. It also accepts successful version 1 CLI results for these operations and RX. | Save discovery separately. A result file is a selected view and cannot authenticate the original session. |
| Measurement log JSON or NDJSON | **Open log** in WRAITH validates the log envelope and observations. Use **Review saved reports** for discovery and status. | Original log and separate reports. A VPW frame export is a different data format. |

Treat raw bytes, identifiers, trouble codes, values, timestamps, filenames, visit notes and diagnostic logs as **private**. The VPW **Counts only** and transcript **Save serial counts** exports omit raw bytes, identifiers and time. Review exports before sharing. Downloaded files can be altered. No file or successful example changes `hardwareVerified` to true.

### Recheck recordings

**Review visit files** accepts up to 64 selected files totalling 144 MiB. It pairs listener files by exact stem and digital traces by both file stem and matching result lines, checks snapshot and Mode 03 files independently, verifies receiver and ELM records, summarizes input captures and distinguishes isolated results from PROBE. It also recognizes the two exact python-OBD 0.7.3 USB-only voltage precheck sequences from this investigation. It reports the first exceptional serial exchange, where available. A flag can indicate an interruption or a failed exchange. The absence of a flag cannot establish that a car responded. No file's status is applied to another file.

**Save private inventory** records basenames, file sizes, SHA-256 digests, classifications and findings. It omits the raw input and free-text notes. To compare a copy, select the copied originals again, choose **Compare saved inventory**, then select the prior inventory. Changed, missing and new files are shown separately. SHA-256 checks equality with a reference, without authenticating it. **Save visit counts** contains only totals by record type and finding. Session measurement logs and discovery reports have their own readers.

**VPW frame file or pasted bytes** reopens **All frames** NDJSON, checks the header and record count, recomputes decodes and CRCs and preserves transaction-level rejections. Up to 150,000 rows or 128 MiB are accepted. For other tools, paste up to 5,000 lines or 512 KiB of hex. Each line needs one complete record including header and checksum. No timestamp, prompt or commentary. A failed checksum stays visible with a warning.

### Review-only Windows launch

From the portable folder, this PowerShell command opens an existing local file. Use its full path.

```powershell
.\wraith-desktop.exe --review-pid00 "C:\Recordings\session.probe.txt"
.\wraith-desktop.exe --review-snapshot "C:\Recordings\run.snapshot.tsv"
.\wraith-desktop.exe --review-codes "C:\Recordings\read.codes.tsv"
```

Each file-only launch exposes just its startup payload to the webview. The normal command handlers are absent. The snapshot and codes flags accept one local file of their respective type up to 4096 and 512 bytes. Neither discovers related files. The PID 00 viewer accepts one nonempty local `.probe.txt` or `.fixture.txt` file of up to 512 ASCII bytes at startup. Each input needs two lines of its own type, matching eight-digit tags, plausible counters and timing, and a valid checksum for an accepted result. Invalid launch input remains in review mode. The normal desktop and HTML also accept one-request `.elm.json` transcripts and saved VPW checks in **Open one result**.

**Compare digital edges** is optional. Select a log of the same profile up to 32 KiB. WRAITH requires the same READY and RESULT lines, the matching CHECK, TRACE and END tags and ordered transitions within the capture window. Origins remain unverified. The plot uses GPIO9 SEND (state mask 1, active low) and GPIO10 LISTEN (mask 2, active high). A simultaneous change is a single sample on both lines. Any other state bit is rejected. The display stops at the last recorded transition. Axis levels 0 and 1 are digital states. They give no connector voltage or analog waveform.

For a complete local request the program compares both observed six-byte frames against the expected bytes, CRC and interval limits. The first SEND and LISTEN edges must occur within 22 and 25 µs of the start, respectively. The Link comparison allows widths of 182–218 µs for the start, 49–79 µs for short symbols and 112–145 µs for long symbols. An asserted response also needs a separate final 82-edge group after more than 280 µs idle, matching start time, bytes and CRC. The last edge plus 240 µs must precede the 124,744 µs deadline. A dropped transition, an inconsistent count or an unconfirmed claimed reply prevents agreement. A conflicting trace hides the support list during comparison. An invalid log is rejected separately, leaving the two-line result available. A checksum-valid later group never upgrades a negative result.

### Read the byte evidence

- The listener can report corrupt, partial and long records. Keep the line and its original flag. RX outputs only complete CRC-accepted lines of 2–12 bytes, so it can miss activity the listener sees. The receiver's host timer is separate from an ESP heartbeat. A trailing frame may arrive during stop. The monitor is limited to 1–60 seconds, 512 KiB plus a bounded stop window. Missing acknowledgment, output pressure and incomplete records are called out.
- The ELM transcript records what the serial transport accepted for complete commands and what it returned. It counts partial writes. It keeps diagnostic RX bytes, including echoes, prompts, errors and partial replies. It omits local AT response contents, including adapter identity. It is bounded to 8,000 commands and 2 MiB of diagnostic RX. An ELM can filter or format frames. Neither a serial write nor a received echo proves what reached the vehicle wire. For adapter behavior see the [ELM327 manual](https://www.elmelectronics.com/wp-content/uploads/2016/07/ELM327DS.pdf).
- **Recent ELM traffic** is an optional live desktop preview. It shows at most the latest eight command rows, up to 16 KiB in the preview and the first 180 bytes per command on screen. Updates can skip a busy instant. The complete transcript is copied only between operations. The in-memory recorder holds the current operation and up to seven earlier ones with a 6 MiB diagnostic RX budget for earlier records, separate from the 2 MiB current limit. Closing the app or confirming **Clear ELM history** discards this history. Saved files are unchanged.
- The timeline keeps unknown messages as hex. Search by bytes, source and classification. **All frames** exports the frame review even when the screen is filtered. The byte comparison groups comparable lengths and prefixes, excludes corrupted traffic and shows which bits changed. A changing counter can resemble a sensor. Correlation with marked events is a hypothesis until the definition and independent measurements agree.
- A VPW emissions reply needs the expected header, service, payload width and CRC. A negative reply, tester request, unsupported service or invalid checksum stays separate. Counts and readings never merge across responder addresses. Frame time is from the source file or host receipt. USB batching and device clocks rule out fine cross-file timing comparisons. The CRC check follows the [CRC-8 SAE J1850 parameters](https://www.autosar.org/fileadmin/standards/R21-11/CP/AUTOSAR_SWS_CRCLibrary.pdf).
- SCOPE samples the board input at the acquisition profile's nominal 78,125 samples/s. Its triggered window has 2,048 samples. The viewer uses a conservative threshold for candidate reconstruction and requires a complete CRC-valid frame. Clipping, missed triggers, timing quantization and the circuit between the connector and ADC can affect the result. A quiet summary contains no waveform to reconstruct. The fixture's minimum observed gap is 281 µs, based on [J1850 Table 5](https://law.resource.org/pub/us/cfr/ibr/005/sae.j1850.2001.pdf#page=17). Timing and a valid CRC cannot establish that the hardware is safe to transmit.

## Read coverage

WRAITH's measurement catalogue includes **75 numeric fields**. Select at most **12 per log**. Additional VPW data covers **18 more fields** with status, paired values, enumerations, limits or encoded bytes. In total, 93 data PIDs in `01` through `5F` can be requested individually if supported. `20` and `40` are continuation bitmaps. Later support bits can be recorded without an active decoder. Some multibyte fields expose a primary channel for logging and the remaining bytes or second value in frame review. Check definitions against the [CSS Electronics PID table](https://www.csselectronics.com/pages/obd2-pid-table-on-board-diagnostics-j1979) and [service 01 format reference](https://en.wikipedia.org/wiki/OBD-II_PIDs#Service_01). Implementation coverage is independent of what a 1997 controller supports.

Each extra request rechecks discovery and the selected source. **Check pending codes** uses Mode 07. A J1850 module can remain silent, so silence leaves the result unknown. See [SAE J1979 APR2002 §5.7](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=47). **Check freeze frame** reads Mode 02 frame 00 with a separate supported-PID map and trigger code. A zero trigger makes values unavailable. A selected freeze value requires the same trigger on the next check. See [§5.2](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=29). Mode 03 confirmed codes, readiness and optional Mode 09 calibration IDs have separate checks. Observed Mode 09 fragments can expose identifiers even when an assembled ID is unavailable.

## Progression toward writes

The only current live writes are **typed serial commands** for adapter configuration, receiver control and diagnostic reads. There is no general command box. The write rehearsal operates on disposable in-memory data. It covers diagnostic clearing, a temporary indicator, a setting, a calibration block and an eight-byte practice image. Try a refused request, a lost acknowledgment, a partial transfer and a failed restore. An unknown outcome calls for independent readback before another decision. Never blindly resend a change.

A future implementation needs evidence for each operation independently.

1. Establish repeatable reads, exact controller and service identifiers, firmware family, protocol, power conditions and a documented, authorized operation for that combination. A source address or a matching plug is insufficient.
2. Preserve existing fault evidence first. Clearing can remove freeze data and reset monitor information, as described in [J1979 §5.4](https://www.pgmfi.org/files/sae_j1979_207.pdf#page=37). Some changes have no undo. Define operation-specific consent, preconditions, stop conditions and an independent verification method.
3. For reversible settings or temporary controls, prove safe limits, automatic expiry, return to baseline, disconnect behavior and refusal on the wrong target on an appropriate isolated test setup.
4. Before calibration or programming work, require a verified memory layout, compatible authorized image, region coverage, two matching independent stock reads, integrity checks, protected original storage, stable supported power and a separately demonstrated recovery path. Use the [backup tools](backup.md) to examine evidence. Matching hashes prove byte equality only.
5. Demonstrate interruption, unexpected reset, failed verification and recovery on a suitable isolated bench, then review the specific operation and hardware before considering live use. A successful practice run never authorizes a car write.

No controller-specific memory layout, programming routine, replacement image or recovery procedure is supplied here.
