# WRAITH · Windows x64 preview

Extract the entire ZIP to a folder, then open **wraith-desktop.exe**. The app uses the Microsoft Edge WebView2 Runtime. The separate **wraith.exe** is the command-line program and MCP server. These local builds are unsigned. No installer, model account or cable is needed for practice.

For the Riviera, open **NEXT-VISIT.md** and **WRAITH-Diagnostics.html** in this folder. Choose **Run offline checks** and expect 8 of 8. The HTML file works without an adapter or internet. Keep any supplied WebView2Loader.dll beside the desktop executable. The live controls are in the desktop under **Vehicle**. A saved Link PROBE or FIXTURE result opens in **One request · 01 00**. Open **Review visit files** to inventory recordings. See `docs/diagnostic-evidence.md` for the dedicated file-only launch option and supported formats.

For a saved **Link snapshot**, choose **Mode 01 snapshot → Open snapshot** and select one closed `.snapshot.tsv`. Try `examples/synthetic-short.snapshot.tsv` to see how 14 absent replies stay blank. A separate `.codes.tsv` belongs in **Mode 03 · stored codes**. The portable app includes only synthetic examples. A stored-code count in the snapshot cannot identify the code. See `docs/link-readers.md` in the package.

## Your first five minutes

1. In **Vehicle**, find **Offline rehearsal**, choose the VPW key-on scenario, then **Run rehearsal**. Open **Live data**. A stopped engine shows 0 RPM. A missing reading has a gap. Check the channel table and the RPM versus pressure coverage.
2. Save **Log JSON**. Check the new file in **Downloads → WRAITH**, then use **Open log** and select it again. Try `examples/missing.ndjson` for a log with missing samples. Keep the JSON or NDJSON for analysis. CSV is for spreadsheets.
3. Under **Vehicle**, use **Try status check** to practice reading the check-engine command, readiness and example faults. Choose the missing-fragment example under **Try ID check**. Both checks stay separate from a measurement log. Under **Review saved reports**, open `examples/discovery.json` to see a complete example with 11 supported measurements. Select **Emissions status** to open `examples/emissions.json` separately.
4. In **Files**, inspect `examples/surface.bin`, then open `examples/surface.definition.json`. Explore the synthetic table and 3D view. Compare with `examples/changed.bin`. Expect **two changed bytes**. Open `examples/surface.manifest.json` to verify each file. Only the original should match.
5. Import `examples/demo.wraith.json` as a project. Under **AI & tests**, open `examples/demo.proposal.json` and review the two edits. Apply to the demo only if desired. Try Undo and Redo, then export a copy. This does not change the binary or a car.

The desktop shows a file path after verifying a project, log, adapter check, discovery or emissions save. Summaries, CSV and other downloads follow the browser download flow. Confirm that those files finished saving.

In a short laptop window, **Split** can show the table and surface side by side. Choose **Table** or **3D** for a larger view. Click the grid and use Ctrl+Home or Ctrl+End to reach its corners. On a narrow screen the panes stack so you can scroll between them.

To practice a failure, choose **VPW · bus busy**. The issue report identifies the discovery step and omits raw adapter messages. Try **VPW · low-voltage reset** to see a failed log with four earlier readings. A failed log can still contain useful observations.

The `examples` folder contains generated data only. Every session, code, table, byte offset and proposal in these examples is synthetic. Nothing here provides a Riviera tune, stock image, or vehicle-specific table definition.

## Try the local CLI

Open PowerShell in the extracted folder. Use PowerShell 7.4 or later when redirecting output to a log file. CLI input and output use UTF-8. See `docs/cli.md` for Windows encoding details.

```powershell
.\wraith.exe capabilities
Get-Content -Raw -LiteralPath .\examples\replay.request.json | .\wraith.exe request
Get-Content -Raw -LiteralPath .\examples\replay.request.json | .\wraith.exe stream
```

For a model client, use the settings generator under **AI & tests**. Give it the absolute path of `wraith.exe`. Start with `mcp --demo-log`. No model ships with the app. Review the privacy and permission notes in `docs/assistant.md`.

## Before connecting to a car

On Windows 11 22H2 or newer, run `.\scripts\check-obd.ps1 -WatchSeconds 30` in PowerShell from the extracted folder to see USB serial startup errors while reconnecting the adapter. This opens no ports. See the [Windows USB checks](docs/first-session.md#diagnose-a-windows-usb-connection).

Read `docs/first-session.md`. Real compatibility is unverified. The 1997 supercharged Riviera is the first intended target. The adapter needs functioning J1850 VPW electronics. A switch marked HS/MS-CAN cannot establish that.

Use only an identified serial device and deliberate, stationary checks. Live diagnostics transmit read requests. WRAITH resets the adapter during identification. There is no live PCM image acquisition, programming, code clearing, PCM reset, tune recommendation or recovery function. Preserve the vehicle's original state and keep copies of any evidence outside this folder.

The portable build includes the project in `source/`, third-party notices, packaged file hashes in `SHA256SUMS.txt` and developer instructions in `source/README.md`. File hashes help detect changes. They cannot establish who produced the package.
