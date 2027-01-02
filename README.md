# WRAITH

WRAITH is an open-source workbench for vehicle diagnostics and offline calibration editing. Trace a sensor reading back to its raw bytes, compare saved snapshots, or edit a synthetic calibration map and inspect its 3D surface.

## Verified on a 1997 Buick Riviera

**The Riviera answered all 17 requests in the Mode 01 snapshot.** We tested the supercharged 3.8 L model on January 2, 2027, with the car parked, ignition on and engine off.

[WRAITH-Link Rev C](https://github.com/Officialsparxx/WRAITH-Link) first sent `01 00` over SAE J1850 VPW to ask which parameters the car supported. The reply listed 17 parameter IDs (PIDs). In a separate run, Link requested each PID once and recorded both sides of the exchange.

WRAITH matched each recorded reply to its request, checked the source address and timing, and verified **all 34 snapshot frame checksums** offline. The readings included engine speed, coolant temperature, throttle position, fuel trims and emissions readiness.

[How we verified the replies](docs/diagnostic-evidence.md) · [Supported features](docs/compatibility.md) · [Review Link recordings](docs/link-readers.md)

## Try a diagnostic snapshot

Open **WRAITH-Diagnostics.html** in the [Windows package](docs/start-here.md). To build the same offline viewer from a local checkout, run `npm ci` and `npm run build:field` with Node.js 24, then open `artifacts/WRAITH-Diagnostics.html`. No adapter is required.

1. In **Mode 01 snapshot**, select **All 17 pairs** and click **Try snapshot**. Expand a reading to see the request, reply and timing.
2. Switch to **Partial · 3 pairs** and click **Try snapshot** again. Engine speed still shows 0 RPM. The 14 unrecorded items are marked **Missing**.
3. To review your own recording, choose **Open snapshot** and select a saved `.snapshot.tsv`. The bundled examples are synthetic. Your original recordings stay local.

For the initial discovery request, open **One request · 01 00** and select the `.probe.txt` result and matching `.probe.log` to inspect the SEND and LISTEN traces. The [recording guide](docs/recording-review.md) covers side-by-side comparisons and detailed signal review.

## Run the workbench in a browser

With Git, Node.js 24 and npm installed, run these commands. The browser app uses bundled sample data and needs no Rust toolchain or adapter.

```sh
git clone https://github.com/Officialsparxx/WRAITH.git
cd WRAITH
npm ci
npm run dev
```

Open [127.0.0.1:1420](http://127.0.0.1:1420/). Changes stay in memory until you export them.

1. In **Vehicle → Offline rehearsal**, select **VPW · key on, engine off** and click **Run rehearsal**. In **Live data**, expect 48 valid readings and 12 missing. Engine speed reads 0 RPM while missing fuel trims stay blank.
2. Try a corrupt frame or multiple ECUs. Inspect the traces and RPM versus pressure coverage, then export JSON, NDJSON or CSV. Separate rehearsals cover emissions and calibration IDs.
3. In **Files**, select **Try example table** to inspect the bytes behind each cell in a read-only table. Use **Calibrate** to edit synthetic maps, compare changes and undo edits.
4. In **AI & tests**, explore example CLI requests, offline proposal review, MCP settings and templates for dyno and closed-course tests.

The browser has no serial access. Use the [desktop app](#desktop-and-cli-development) to reopen diagnostic logs, review saved reports or verify files on disk.

![WRAITH showing a synthetic volumetric efficiency table and its 3D surface](docs/editor.png)

## Vehicle scope

| Workflow | What works today |
| --- | --- |
| **WRAITH-Link recordings** | Link controls the adapter and records each exchange. WRAITH opens the files without touching the serial port. Discovery and the full Mode 01 snapshot were verified on the Riviera. |
| **Stored codes** | Mode 01 reports a fault count. **Mode 03 · stored codes** decodes up to three slots in a separate reply. We tested that reader with synthetic replies only. |
| **Passive monitoring** | The desktop can monitor an identified WRAITH-Link RX receiver. It listens without sending a vehicle request. |
| **Separate ELM-compatible adapter** | The desktop and CLI support J1850 VPW and single-frame ISO 15765-4 CAN, with 75 numeric fields and up to 12 channels per log. This path still needs an on-car test. |
| **Calibration** | Edit synthetic maps, compare revisions and inspect a binary with a matching table definition offline. ECU image acquisition, programming and recovery are outside the current feature set. |

Live diagnostics are read-only and require an explicitly selected port. WRAITH cannot clear faults, actuate components or change a controller setting. The [next-visit guide](docs/next-visit.md) separates Link recording from direct ELM checks. The [diagnostic guide](docs/obd.md) covers 18 additional VPW fields, freeze frames, pending codes and calibration IDs.

The next steps toward tuning include repeatable reads, exact controller identification, a verified stock image and a demonstrated recovery procedure. See the [programming prerequisites](docs/diagnostic-evidence.md#progression-toward-writes).

- [First stationary session and cable checks](docs/first-session.md)
- [Windows USB troubleshooting and adapter checks](docs/first-session.md#diagnose-a-windows-usb-connection)
- [Riviera image acquisition research](docs/riviera-backup-research.md), [offline backup integrity](docs/backup.md) and [table definitions](docs/table-definitions.md)
- [ESP32 companion research](docs/esp32-adapter-research.md) and [dyno versus closed-course planning](docs/test-sessions.md)

## Desktop and CLI development

Rust handles the vehicle protocol, validation and command interface. The desktop combines Tauri, React, TypeScript and Three.js.

For the CLI, install stable Rust with Cargo. The workspace declares 1.90 as its minimum. Use current stable Rust for the locked dependency set. For the desktop, also install Node.js 24, npm and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/), including Visual Studio C++ Build Tools and WebView2 on Windows. Stop the browser development server first to free port 1420.

```powershell
npm ci
npm run tauri dev
```

Desktop project, adapter check, discovery, emissions and diagnostic log saves use fresh files under `Downloads/WRAITH` by default. Rust validates, syncs and reads back these exports. To choose an existing parent directory at process launch set `WRAITH_EXPORT_DIR` to an absolute local path. WRAITH creates its own subfolder. Other downloads, including summaries, issue reports, CSV and manifests, follow the WebView download flow. Verify they finished.

### Build the portable Windows app

To build a local portable x64 Windows folder and ZIP, use the MSVC Rust toolchain and Python 3.11 or newer. Packaging uses the Python standard library.

```powershell
npm run package:windows
```

This creates an unsigned portable folder, a verified ZIP and a SHA-256 checksum under `artifacts/`. A numbered suffix preserves previous builds. The package includes source, notices and a generated `examples/` folder. Run `wraith-desktop.exe` with `wraith.exe` alongside it. Follow the [portable quick start](docs/start-here.md) to review `examples/discovery.json` and other practice files.

The default Windows build uses MSVC. For an x64 Windows GNU host toolchain, set `WRAITH_GNU_BUILD=1` before the same build and packaging steps. The local GNU variant used the Windows GNU Rust toolchain with [LLVM-MinGW](https://github.com/mstorsjo/llvm-mingw/releases) clang as the target linker and C compiler, clang++ for C++ and `RUSTFLAGS=-C link-self-contained=yes`. Use one target per build folder. The package records the toolchain in `BUILD-TARGET.txt` and includes a hash-checked x64 WebView2 loader DLL for the GNU build.

## Command interface

```powershell
cargo build --locked -p wraith-cli
$cli = '.\target\debug\wraith.exe'
& $cli capabilities
& $cli schema
'{"protocolVersion":1,"command":"obd.replay","args":{"scenario":"vpw-key-on"}}' | & $cli request
'{"protocolVersion":1,"command":"obd.replay","args":{"scenario":"vpw-missing"}}' | & $cli stream
```

Use [CLI protocol v1](docs/cli.md) for single JSON requests and NDJSON streams. The [assistant setup guide](docs/assistant.md) explains `wraith mcp --demo-log` and deliberate file selection. Its tools only inspect offline snapshots and preview synthetic proposals. They cannot open a port, run a shell, pick new files or change the GUI.

## Verification and licensing

See [validation](docs/validation.md) for checks you can run, [architecture](docs/architecture.md) for code boundaries and [contributing](CONTRIBUTING.md) for review expectations. Software tests cannot establish electrical or controller compatibility.

Original WRAITH code is [GPL-3.0-or-later](LICENSE). No original manufacturer firmware, proprietary table definitions or vendor programming kernels are bundled. See [research references](docs/references.md) and [supplemental notices](licenses/README.md).
