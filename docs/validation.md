# Software verification

**2027-01-02 · WRAITH 0.1.0 · Windows x64 preview**

The local suite uses synthetic data, scripted ELM transports, an isolated WebView2 profile and short-lived local test files. Optional inputs include previously recorded files. No physical port is opened by the suite. The [Link investigation](diagnostic-evidence.md#where-the-evidence-ends) separately exercised the detached receiver and captured two on-car Mode 01 sessions. These checks use only closed files. No controller image was acquired, modified or restored. A passing test covers only the named software behavior.

## What was checked

| Check | Coverage |
| --- | --- |
| 176 Rust tests | Core data and file limits, revision checks, backup assembly, RX monitoring, typed VPW requests, private traces, transport parsing, pacing, cancellation, status, IDs, saved evidence, CLI, native worker and typed saves |
| 173 frontend and 7 listener tests with optional evidence | Table operations, interrupted streams, connection state, strict VPW decoding, frame grouping, simulated changes, ELM trace review, SCOPE, PULSE, FIXTURE, PROBE, digital edge files, listener files, 17-channel snapshots and single-frame Mode 03 inputs |
| 49 browser tests including optional evidence | Offline HTML, snapshots, Mode 03 fragments, partial runs, measurement units, visit inventory, digital comparison of 18 paired synthetic logs and the saved detached fixture, responsive trace controls, conflicting claims and native bridge simulations, editor and 3D interaction, keyboard use, synthetic scenarios, report and session flow, file errors, short laptop layouts, assistant settings and a mocked desktop bridge |
| 35 CLI command schemas | Draft 2020-12 validation, response envelopes, capability and side-effect parity. Device examples are schema-checked only. |
| 13 offline CLI cases | JSON and NDJSON agree across all 11 rehearsal scenarios and both explicit ECU choices. Compare each retained observation, subsequent review, error details and exit status. |
| Cross-runtime checks | Rust and TypeScript agree on project data, proposal revisions, diagnostics, examples and both session plans. The scalar check compares 300 synthetic observations across all 75 numeric PIDs. |
| Assistant process | Stdio initialization, discovery, scoped tool lists, immutable startup inputs, missing samples, recomputed results, identifier filtering and rejected device calls |
| Native WebView2 | Actual Windows app, isolated PID 00, snapshot and code file launches with valid and invalid inputs, bounded serial history, offline replay through Rust, JSON and NDJSON round trips, evidence review, 7,200 observations, 600 RPM/pressure pairs, two 4 MiB files, hash-bound table preview, manifest mismatch and unsaved-edit protection |
| Portable distribution | Compare ZIP members, expanded files, per-file hashes, local executables and source snapshot. Exercise the packaged CLI and the offline practice data. |

Fault tests cover missing prompts, partial serial writes, port reassignments, automatic-search timeouts, corrupt VPW checksums, unsupported frames, changed responders, incomplete calibration IDs, inconsistent reports and disconnected event streams. A reset following an apparent discovery frame prevents any further command. A reset during a log preserves the earlier observations. Only the recognized alert category reaches the MCP review. A simulated disk failure must not report a successful save. Changing a discovery report invalidates an earlier save message.

The laptop checks exercise the grid, sticky axes and 3D viewport across six short window sizes. At 800 × 440 they verify that Stop stays visible after navigating away and scrolling to the end of a long page during mock logging. These are browser viewport tests. The desktop requests [Tauri work area limits](https://v2.tauri.app/reference/config/#preventoverflow). Individual laptop DPI settings and graphics drivers still need testing.

The Rust tests use recorded examples from public documentation and generated test bytes. Browser tests with a simulated native bridge cannot establish serial behavior. The Windows test uses a separate WebView2 profile and local loopback inspection of the process it launches. Its screenshots are generated under `artifacts/desktop/` and may contain local test paths. The normal app does not need a debugging port.

## Reproduce the checks

The optional `python scripts/check-link-rx.py` test compiles trusted local WRAITH-Link parser sources with a C11 compiler and exercises them through pipes. It checks both simulated-voltage banners, SIM, quiet RX, CRC filtering, unknown traffic, fragmented serial reads and the Rust stop path. Specify `--link` for an alternate sibling checkout. This optional check needs Cargo and a compatible C compiler. Run it only on trusted source.

The standalone viewer is produced by `npm run build:field`. Browser tests open the local HTML with networking disabled. Real file tests are conditional on private fixture locations and are skipped in a fresh checkout. The portable folder includes synthetic examples only.

For the optional file tests, `WRAITH_TRACE_PAIRS` selects the folder of 18 synthetic FIXTURE and PROBE result/log pairs from Link. `WRAITH_DESK_FIXTURE` selects the specific detached echo result with 77 digital samples and its adjacent `.fixture.log`. `WRAITH_TIMER_TRACE` points to the separate internal control log for a rejection test. These are file paths for tests only. The file viewer and unit tests run with no hardware or external data sources.

Run `python -B -m unittest discover -s scripts -p "test_qbd*.py"` for the [direct USB probe](qbd-usb.md). It tests synthetic Windows and Linux transfers, device selection, error handling and process timeouts. These fixtures do not open real hardware.

On Windows, run `.\scripts\test-obd.ps1` in Windows PowerShell 5.1 and PowerShell 7. It uses fixture PnP properties, simulated serial I/O and a simulated CLI. It also compiles the native helper, checks the Windows DCB layout, rejects invalid ports and exercises startup classification and DTR gating. It does not enumerate or open hardware. The [manual USB checks](first-session.md#diagnose-a-windows-usb-connection) are separate from CI.

Run from the source directory with the prerequisites in the README. The local toolchain used Rust 1.101.0 Windows GNU, LLVM-MinGW clang, Node 24.24.0 and Python 3.12.8. CI targets stable Rust, Node 24 and Python 3.12. Install Python test dependencies in a virtual environment if preferred. Packaging itself uses the standard library.

```powershell
npm ci
python -m pip install jsonschema==4.26.0
npm run format:check
npm test
npm run test:e2e
cargo fmt --all -- --check
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo build --locked -p wraith-cli
npm run test:contracts
npm run test:schema
npm run test:mcp
npm run fixtures:check
npm run plans:check
```

`test:e2e` runs the TypeScript and Vite production build first. On Windows it uses installed Microsoft Edge on loopback. On other systems install the matching Playwright Chromium first. The browser fixture checks only read generated data. After an intentional schema or simulator change, regenerate with `npm run fixtures:sync` or `npm run plans:sync`, review the diff and repeat the checks.

## Test the portable folder

On Windows x64 with the MSVC toolchain and [WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/), build and test the local release. Use a regular PowerShell window. [WebView2 ignores the test's debugging settings in elevated processes](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security#for-an-elevated-host-app-use-appropriate-override-flags). The GitHub-hosted runner uses a checksum-pinned copy of [gsudo](https://github.com/gerardog/gsudo/releases/tag/v2.6.1) to run just the desktop test at standard user privileges.

Select the exact directory printed by the packager. It adds a numeric suffix if a previous release exists.

```powershell
npm run package:windows
$env:WRAITH_BIN_DIR = (Resolve-Path -LiteralPath '.\artifacts\WRAITH-0.1.0-windows-x64').Path
npm run test:package
npm run test:contracts
npm run test:schema
npm run test:mcp
npm run fixtures:check
npm run plans:check
npm run test:desktop
Remove-Item -LiteralPath Env:WRAITH_BIN_DIR
```

The package and matching `.zip.sha256` live beside the expanded folder. Hashes detect changes against a trusted copy. They do not authenticate the publisher. Run the test commands only with a trusted build. The Windows checks are configured in `.github/workflows/ci.yml` along with a Linux CLI job. Remote CI and Linux behavior were not verified in the local Windows session.

## What remains unverified

This work cannot establish USB driver behavior, power, adapter firmware, baud rate, switch position, VPW electrical support, the actual Riviera responder, its PID availability, real sample rate, or the installed PCM and software. Test the [first stationary session](first-session.md) before drawing vehicle conclusions. [Acquisition research](riviera-backup-research.md) explains what is still needed before attempting a backup. No stock tune, editable vehicle definition, programming, code clearing, dyno control or recovery function ships in this preview.
