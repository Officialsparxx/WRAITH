# Working with closed Link recordings

These viewers supplement the Windows package. They run in a browser on the local computer. They neither open a port nor change any file in Records. Source files, exports, names, tags and identifiers may be private. Work on copies and keep the operator notes with the originals.

## Choose a view

* **Riviera diagnostic desk** brings two saved sessions into one private page. On **Visit**, select any of the 17 channels for its recorded request, local echo and later reply. **US** changes display units. **Raw bytes** shows the original replies. **Source files and checksums** can save a byte-identical copy of each of the four embedded files. The separate session journals stay outside the page.
* **Stored codes** reads one `.codes.tsv` file. It can show up to three slots in one reply. A previous MIL command or code count does not identify those codes. Keep the original log, table and operator notes together. No code lookup, repair diagnosis, clear or reset is implied.
* **Compare** opens another `.snapshot.tsv` with the same 17-position profile. Use records from comparable conditions. The results are B minus A, with percentages compared in percentage points. Timing changes are separate. Missing values stay missing. A byte-identical pair cannot show repeatability. The practice control replaces both sides with examples.
* **Digital traces** reads a closed `.snapshot.log` or `.codes.log` by itself, including many stopped runs. Select the corresponding same-name `.tsv` at the same time for an exact comparison. There is no sibling-file lookup. Choose a block, a recorded pin sequence and a byte to see its eight intervals. Every slot has its own time origin. No analog voltage is available.
* **VPW frames** can inspect the saved exchanges, accept pasted bytes or reopen a WRAITH frame export. The embedded visit lists one request and one independent response per pair. A local echo is visible on the trace only. Use **Inspect a byte or bit field** to calculate values from a group sharing the same leading bytes and length. Position 1 is the first frame byte. The final CRC and the grouping prefix are excluded from selection. Bit 0 is the least significant bit in the assembled word. Match more leading bytes if needed. Custom field calculations have no assigned physical meaning. The CSV preserves original frame numbers, hex and calculation settings. A shared prefix cannot establish module identity.
* **Write rehearsal** uses an invented controller in memory. Its clear, indicator, setting, calibration and program operations are exercises only. See [progression toward writes](diagnostic-evidence.md#progression-toward-writes).

## Understand the pin review

A closed snapshot log distinguishes the three-reading plan from a 17-reading plan that stopped at three. The TSV alone only shows a prefix. A matching log still cannot establish who produced the files, whether the operator was connected or whether the circuit is electrically qualified.

| State | Meaning |
| --- | --- |
| Plan complete or one stored-code frame | The recorded device result and digital sequences agree. If a table was selected its rows must match exactly. A single code response remains one fragment. |
| Recorder stopped | A stop or a negative result was recorded. A complete earlier prefix may remain. The failed slot contributes no reading. A negative protocol reply is distinct from a trouble code. |
| Recording incomplete | A required record is absent. Any still-open block is withheld. Preserve the original and its session notes. |
| Evidence disagrees | The declared result, timing, digital observations, final marker or selected table conflict. The viewer withholds readings. Inspect the individual frames and counters. |

Invalid tags, wrong profiles, malformed edges and unsupported state bits reject an import. The digital review uses the same thresholds as the Link log checker. It checks complete pulse trains from the first edge without searching within them. SEND has an active-low pad. LISTEN has an active-high pad. One saved state can describe two simultaneous changes. An early stop can end a trace with one pad still asserted before a separate inhibit report. The viewer draws only through the final sample. The evidence does not justify an automatic retry.

## Build from source

Use Node.js 24 and the locked dependencies. Run these commands from the root of WRAITH. No hardware is needed.

```powershell
npm ci
node scripts/build-pin-review.mjs
node scripts/build-snapshot-comparison.mjs
```

Those commands produce the empty **WRAITH-Trace.html** and **WRAITH-Compare.html** under `artifacts/diagnostics`. Passing one closed snapshot TSV to the comparison script creates **WRAITH-Riviera-Compare.html** with that private reference. A new build replaces the corresponding output.

The full private desk requires the operator-confirmed parked condition and two original same-day recording pairs from this profile. Supply absolute local paths for the discovery summary, discovery log, snapshot table and snapshot log in that order. Only pass the condition flag when that is the actual history of the records.

```powershell
node scripts/build-riviera-desk.mjs --parked-key-on-engine-off $probeText $probeLog $snapshotTable $snapshotLog
```

The script produces **artifacts/diagnostics/WRAITH-Riviera-Desk.html**. The recording names, digests and bytes are embedded directly. Keep this page private. None of the scripts runs an acquisition. The desktop flags and basic file limits are documented in [Link file review](link-readers.md).
