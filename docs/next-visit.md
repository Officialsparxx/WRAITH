# WRAITH | Next Riviera visit

**1997 Buick Riviera · supercharged 3.8 L L67 · J1850 VPW · January 2, 2027**

**Discovery and all 17 advertised readings were captured.** In two separate parked, engine-off sessions, Rev C recorded one positive Mode 01 discovery reply and then one reply for each requested channel. Keep the recordings private. Do not repeat discovery just to open them.

## Review the saved visit first

1. Open the local visit report if supplied separately, or open **WRAITH-Diagnostics.html → Mode 01 snapshot → Open snapshot** and select the closed `.snapshot.tsv`. A complete run shows 17 pairs. Expand a row for raw bytes and timing. A number of zero is a reading. A missing row has no reading.
2. Check the lamp command, reported code count and named monitor states. The count alone cannot identify a fault. Incomplete readiness means the monitor has yet to complete since clearing. It does not identify a failed part.
3. For a subsequent separately authorized stored-code read, preserve any original `.codes.tsv` and log. Select the TSV under **Mode 03 · stored codes**. The reader shows one response fragment. A failed read, padding or a missing file cannot establish that the vehicle is clear. No live clear, actuator, calibration or flash operation is available.
4. WRAITH does not operate the Link snapshot or code controller. Only its separate procedure can perform a hardware session. Use a single owner for the port. Do not use the ELM path with a Link experiment. The loaded connector waveform is still unverified. Prior success does not qualify a different test or device.

See [the Link file guide](link-readers.md) for the exact inputs, limits and examples.

## Before leaving

1. Extract the whole Windows ZIP. Keep the executable, any supplied DLL and the rest of the folder together. Open **WRAITH-Diagnostics.html** in Edge. It works offline. Choose **Run offline checks** and expect **8 of 8**. These are local sample checks only.
2. In **One request · 01 00** choose **Show one result**. The synthetic match shows source `0x10` and mask `08 10 80 00`. That mask advertises coolant temperature, engine speed and throttle position. Compare the no electrical echo, echo only and bad CRC examples. Under **Review WRAITH-Link capture**, choose **Inspect example**. Confirm both source labels, try source `0x18` and search `410C`. The sample gives 1,000 rpm. Dismiss the example. Under **ELM serial transcript or RX log**, try the echo and damaged examples.
3. Start **wraith-desktop.exe** and open **Vehicle**. Rehearse the VPW key-on example. Make sure you can save a log, find it and open it again. Allow for a laptop battery, free disk space and a place to save original files privately.
4. Identify exactly which adapter and firmware will be used. A COM number, LED, USB bridge name or simulated voltage cannot establish that the device is ready for the car. With only an unqualified interface, keep this a file review or use the separately approved passive recording procedure.

## Other recording and review paths

| What is actually running | Use | What it establishes |
| --- | --- | --- |
| Released Rev C passive listener, 115,200 baud | Its own listener tool owns the port. In the HTML viewer choose **Open capture pair** with the matching `listen-*.txt` and `listen-*.health.tsv`. Where available, **Follow growing files** reads those two files without opening a port. | Ticks show the board is reporting. Edges show input changes. Frames are recorded separately. This firmware never asks for a response. |
| Normal WRAITH-Link RX receiver, 38,400 baud | Only with an already running, positively identified RX profile. Desktop **Vehicle → Scan for adapters**, select the matching bridge, confirm RX, choose duration and **Start RX monitor**. **Stop RX monitor** requests early termination. | Verifies the exact RX identity twice, listens and checks the stop reply. No vehicle requests. RX filters out invalid traffic. Preserve **Save private receiver log**. |
| Separate, identified ELM-compatible interface with independently verified J1850 VPW support | Follow the one-request section below when that interface is approved for a parked vehicle. | Can request emissions data. Only returned, checked frames provide response evidence. |
| SCOPE, PULSE or FIXTURE file, SIM or VBAT-SIM profile | Review saved evidence or use offline examples only. Experimental transmitters stay disconnected from the car. | SCOPE concerns the local input. PULSE and FIXTURE are detached experiments. A simulated 12.6 V is never a supply measurement. |

Use the instructions for the exact device, including its connection and shutdown order. Close other serial tools first. Opening a port can reset a RAM-loaded receiver. Do not try different profiles, guess baud rates, reload an image, or run a bench test on the car. If the firmware is unknown, stop here.

## Review the first Link discovery

Open **One request · 01 00 → Open one result** and select the original `.probe.txt` file. A separate `.fixture.txt` is a detached test. Either can be dropped into the review area. The optional desktop launch flag `--review-pid00` accepts a single absolute path to one of those local files. It opens an isolated file viewer. **WRAITH never starts the Link test or sends a query when opening a file.** The Link program owns the port for its own procedures. No release for on-car transmission is implied.

If there is a matching `.probe.log` or `.fixture.log`, choose **Compare digital edges**. You can also open the two files together. Both original result lines must agree. Choose **SEND**, **LISTEN** or a later group, then **Interval** to inspect widths. Preserve both originals. **Save edge CSV** is a derived table of digital levels. A timer-only log cannot be used here.

- **No electrical echo** means the expected initial transition was absent at the local input.
- **Electrical echo only** means the local input followed the output without a subsequent transition.
- **Invalid or incomplete** means no accepted result. Keep the complete two-line file and any separate engineering trace.
- **Matching captured PID 00 reply** means the saved timing, expected source, payload and checksum agree. The file cannot prove where the reply originated. Record the source and all four mask bytes.

## Independent ELM path only

Keep the vehicle parked, with the engine off. Use the manufacturer's power and ignition instructions. Stop if the interface resets, the supply is unstable or any unexpected vehicle behavior occurs.

1. In **Vehicle**, choose **Scan for adapters**, the identified port, its documented baud rate and **J1850 VPW**. Leave ECU source blank. Choose **Check adapter**. The reset and identity replies only establish adapter communication. Expand **Recent ELM traffic** to watch the latest commands without sending anything extra.
2. With ignition on and the engine still off, choose **Send 01 00 once**. WRAITH sends one diagnostic request plus local adapter setup and protocol checks. It does not retry the request, switch protocols or follow bitmap pages in this operation.
3. **Save immediately, even on failure.** Under **ELM serial transcript or RX log** choose **Load last ELM operation → Save private transcript**. The last-operation button follows the newest recording. **Review recent operations** can retrieve up to seven earlier ones within the memory limit. Closing the app clears them. On success also choose **Save VPW check**. Keep any issue report and the original files. Confirm each download finished.
4. Look for a complete response with header `48 6B`, a separate source byte, `41 00`, four support bytes, valid CRC and confirmed protocol 2. Preserve every source. An echo of `01 00` does not count. Stop the first test here if the evidence is unclear.
5. Only after a clean check, **Discover ECU** can make additional requests. Save discovery. If several modules answer, establish which is the engine controller before selecting one. Do not assume `0x10`. Try one advertised value first. Zero rpm can be correct with the engine off. Missing data stays missing.
6. If the selected source and results remain consistent, use a short log and save **Log JSON**. Optional later checks include emissions status and **Additional VPW data**. Each is a separate transaction. Save the result and transcript before moving on. Leave unadvertised fields alone.

## If there is no reply

| Evidence | Interpretation and next action |
| --- | --- |
| No tick, no identity, or a reset banner | Resolve the device, firmware and USB session before drawing conclusions about the car. |
| Ticks with zero edges or a quiet RX window | No observable traffic in that window. A quiet bus, absent request and input-path problem are still possible. Preserve the timing and logs. |
| Edges but no good frames | Retain the raw recording and health data. Check drops, malformed frames and input capture evidence offline. |
| Request only, echo, `NO DATA`, timeout, negative reply, wrong source, CRC error, `BUFFER FULL` or missing stop | Save the precise outcome. Do not loop requests or turn the result into a zero reading. A negative reply is useful evidence of a response even though no measurement was obtained. |
| Valid support page but no measurement | Check the same source's advertised fields and save both exchanges. A supported map cannot prove a later read succeeded. |

**Visit notes** can mark recording start, plug connection, ignition state and removal. Use **Save private notes** before closing. Times come from the laptop. A visible tick is an approximate reference only. Preserve exact recordings and transcripts privately. Prefer **Counts only** or **Save serial counts** for initial sharing.

After recording, **Review visit files → Choose visit files** checks the supported original files together. Include both files from each listener run. Include matching digital logs with their two-line results. Review any flags. Save the private inventory beside your originals and compare it after copying the files. **Save visit counts** omits filenames and hashes.

The write rehearsal uses invented data in memory. There is no live clear, actuation, calibration or flash operation. See `docs/diagnostic-evidence.md` in the portable folder for precise evidence limits, file formats and the development plan.
