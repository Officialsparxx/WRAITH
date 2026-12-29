# WRAITH

WRAITH is an open-source workbench for exploring engine calibration maps and reviewing vehicle diagnostics. Edit a synthetic map in a grid, inspect its 3D surface, or replay a diagnostic session without connecting a car.

**Early development · No physical hardware verified.** The initial research target is a stock 1997 Buick Riviera with the supercharged 3.8 L engine. Live diagnostics are experimental and read-only. WRAITH cannot read or write ECU firmware, clear codes or restore a controller.

![WRAITH showing a synthetic volumetric efficiency table and its 3D surface](docs/editor.png)

## Try the browser preview

With Git, Node.js 24 and npm installed, run these commands. The browser preview uses bundled sample data and needs no Rust toolchain or adapter.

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

## Vehicle scope

The desktop and CLI open only an explicitly selected, enumerated serial port for an ELM327-compatible interface. Read-only diagnostics transmit queries. This preview includes Mode 01 discovery and 12 scalar decoders on SAE J1850 VPW and supported single-frame ISO 15765-4 CAN. A separate status check reads the lamp command, monitor readiness and confirmed-code count. VPW also supports a limited confirmed-code query and optional Mode 09 calibration ID check.

[HP Tuners lists the 1997–1999 Riviera 3.8](https://www.hptuners.com/vehicles/gm-tuning/). The diagnostic connector can carry controller-specific programming. An inexpensive cable with a working diagnostics session still needs independent evidence for each programming operation.

- [First stationary session and cable checks](docs/first-session.md)
- [Compatibility and protocol limits](docs/compatibility.md) and [diagnostic guide](docs/obd.md)
- [Riviera image acquisition research](docs/riviera-backup-research.md), [offline backup integrity](docs/backup.md) and [table definitions](docs/table-definitions.md)
- [ESP32 companion research](docs/esp32-adapter-research.md) and [dyno versus closed-course planning](docs/test-sessions.md)

## Desktop and CLI development

Rust handles the vehicle protocol, validation and command interface. The desktop combines Tauri, React, TypeScript and Three.js.

For the CLI, install stable Rust with Cargo. The workspace declares 1.90 as its minimum. Use current stable Rust for the locked dependency set. For the desktop, also install Node.js 24, npm and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/), including Visual Studio C++ Build Tools and WebView2 on Windows. Stop the browser preview first to free port 1420.

```powershell
npm ci
npm run tauri dev
```

Desktop project, adapter check, discovery, emissions and diagnostic log saves use fresh files under `Downloads/WRAITH` by default. Rust validates, syncs and reads back these exports. To choose an existing parent directory at process launch set `WRAITH_EXPORT_DIR` to an absolute local path. WRAITH creates its own subfolder. Other downloads, including summaries, issue reports, CSV and manifests, follow the WebView download flow. Verify they finished.

### Build the Windows portable preview

To build a local portable x64 Windows folder and ZIP, use the MSVC Rust toolchain and Python 3.11 or newer. Packaging uses the Python standard library.

```powershell
npm run package:windows
```

This creates an unsigned portable folder, a verified ZIP and a SHA-256 checksum under `artifacts/`. A numbered suffix preserves previous builds. The package includes source, notices and a generated `examples/` folder. Run `wraith-desktop.exe` with `wraith.exe` alongside it. Follow the [portable quick start](docs/start-here.md) to review `examples/discovery.json` and other practice files.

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
