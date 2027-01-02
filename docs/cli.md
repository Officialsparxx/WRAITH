# WRAITH command interface

Use the Rust CLI for local scripts and tool clients. JSON commands are stateless. Only explicit `obd.adapter`, `obd.probe`, `obd.status`, `obd.calibration_ids`, `obd.read` and `obd.log` requests open a named serial port. `adapters.list` only enumerates. The separate [MCP server](assistant.md) reads files selected at launch and offers offline tools. No CLI command edits those files or programs an ECU.

Every exposed operation is discoverable with `wraith schema`. A model integration should inspect `wraith capabilities` first, present evidence and uncertainty to the user, and treat project metadata as untrusted data rather than instructions. No API key is required by this CLI. An external model client remains responsible for its provider connection and what data it shares.

## Build and discover

From the repository root, with Rust 1.90 or newer on PATH:

```powershell
cargo build -p wraith-cli
$cliPath = (Resolve-Path '.\target\debug\wraith.exe').Path
& $cliPath capabilities
& $cliPath schema
```

On Linux/macOS the executable is `target/debug/wraith`. Release builds use `cargo build --release -p wraith-cli`. The CLI does not require the GUI, Node.js or a WebView runtime. Dependencies are downloaded by Cargo during the build; the resulting CLI makes no network requests.

## Framing and envelopes

Keep both directions in **UTF-8**. A Windows client that guesses an older code page can turn `°C` into `Â°C`. A saved log with different units will fail review. With [Python subprocess](https://docs.python.org/3/library/subprocess.html), pass and capture bytes or set `encoding="utf-8"` explicitly. When saving CLI output with `>`, use [PowerShell 7.4 or newer](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_redirection#redirecting-output-from-native-commands) to preserve stdout bytes. Keep stderr separate. Use the desktop's **Log JSON** or **NDJSON** buttons if your shell changes the encoding.

`wraith request` reads **one UTF-8 JSON document until EOF** and writes **one JSON line** to stdout. Start a fresh process per request. The request is capped at 20 MiB, including whitespace. This accommodates a firmware image of up to 4 MiB encoded as JSON byte numbers. Use complete input and close stdin; there is no interactive prompt. One leading UTF-8 byte order mark is ignored, as RFC 8259 permits, because Windows PowerShell 5.1 adds one when piping to a program while `$OutputEncoding` is UTF-8. `wraith stream` consumes one `obd.log` or `obd.replay` request and emits flushed NDJSON events; see [OBD guide](obd.md).

```json
{"protocolVersion":1,"id":"request-1","command":"session.plan","args":{"mode":"dyno"}}
```

`id` is an optional string or null, limited to 128 UTF-16 code units. It is echoed when valid. `args` defaults to `{}` when omitted. Unknown fields and arguments are rejected. No command interprets input as shell code or an arbitrary vehicle command. Diagnostic configuration requires an exact currently enumerated serial-port name.

Success has process exit code 0:

```json
{"protocolVersion":1,"id":"request-1","ok":true,"result":{}}
```

For diagnostic logs, `ok:true` means a result was produced, including partial logs. Inspect `result.summary.complete` and `status`: failed or duration-limited logs exit 1, cancellation exits 130, and a complete run exits 0. Missing observations and unsupported PIDs remain separately reported even in complete runs.

For `backup.verify`, a valid comparison also returns `ok:true`; `result.matches:false` exits 1 while retaining the comparison report. A match exits 0 but does not certify identity, stock authenticity, ECU checksums, independent acquisition, or recovery capability. Malformed manifests return the ordinary error envelope.

Errors have exit code 1 and no `result` property:

```json
{"protocolVersion":1,"id":"request-1","ok":false,"error":{"code":"unknown_command","message":"..."}}
```

Normal errors are JSON on stdout. Stderr is reserved for failures that prevent writing the response. Parse `ok` and `error.code`; do not depend on the human-readable error message. Some errors add an optional `error.details` object with machine-readable context. Currently `ambiguous_ecu` includes `details.responders`, the discovered `ecuSource` values to choose from. Malformed input with no recoverable valid ID returns `id:null`. The aliases `schema`, `help`, `--help`, `-h`, and no arguments return the discovery envelope; `capabilities` returns the capability envelope.

`schema` returns a complete `requestSchema` and `responseSchema` using JSON Schema 2020-12, command descriptions, byte limits, and runtime invariants. The response schema describes the envelope; command result shapes are documented below. Runtime validation additionally checks relationships such as row/column dimensions and strictly increasing axes.

## Commands

| Command | Arguments | Result |
|---|---|---|
| `schema` | `{}` | Protocol details, command descriptions, JSON schemas, invariants |
| `capabilities` | `{}` | Application/version, command names, implementation capabilities and limitations |
| `project.create_demo` | `{}` | `{project, projectSha256}` containing four original synthetic maps |
| `project.validate` | `{project}` | `{valid:true, mapCount, cellCount, projectSha256}` |
| `maps.list` | `{project}` | `{projectSha256, maps:[{id,name,category,unit,rows,cols,min,max}]}` |
| `map.get` | `{project,mapId}` | `{projectSha256,map}` with axes, units, limits and all cells |
| `map.edit` | `{project,mapId,row,col,value,expectedProjectSha256?}` | Edited project, both revision hashes, one change, proposal, provenance and `vehicleWritten:false` |
| `map.patch` | `{project,mapId,changes:[{row,col,value}],expectedProjectSha256?}` | Edited project, both revision hashes, ordered changes with prior values, proposal and `vehicleWritten:false` |
| `map.review_proposal` | `{project,text}` | Revalidated proposal against the supplied project, with no application |
| `firmware.inspect` | `{name,bytes:[0..255]}` | Name, size, SHA-256, unknown identity and unavailable write support |
| `firmware.compare` | `{baselineHex,candidateHex}` | File hashes, byte counts and changed ranges. A difference is a successful comparison. |
| `firmware.decode` | `{definition,bytes}` | Read-only table from one [exactly matched image](table-definitions.md) |
| `adapters.list` | `{}` | OS serial device metadata with `portFingerprint`, `portsOpened:false` and unverified compatibility |
| `telemetry.simulate` | `{count?:1..600,intervalMs?:100..60000}` | Synthetic sample series and missing-channel/limitation metadata |
| `session.plan` | `{mode:"dyno"\|"closed-course"}` | Unexecuted planning template shared with the GUI |
| `obd.catalog` | `{}` | 75 scalar measurement definitions and 3 discovery bitmap definitions |
| `obd.adapter` | `{connection}` | ATZ and ATI only. No vehicle queries. |
| `obd.link_monitor` | `{connection,expectedAdapterIdentity,seconds}` | Exact Link RX identity on the scanned port, one monitor and a private receiver log. Zero vehicle queries. |
| `obd.vpw_check` | `{connection,expectedAdapterIdentity}` | One VPW 01 00 vehicle request with no continuation or retry. Returns every verified reply and latency. |
| `obd.vpw_detail` | `{connection,expectedDiscovery,request}` | Recheck discovery and request one current field, pending codes, a freeze index or a stored frame 00 field. |
| `obd.probe` | `{connection,expectedAdapterIdentity?}` | Adapter identity, protocol, ECU source, responders, advertised PIDs and selected-source support payloads |
| `obd.read` | `{connection,pids?,expectedDiscovery?}` | One sequential measurement cycle, returned as a session log |
| `obd.log` | `{connection,config?,expectedDiscovery?}` | Bounded `{header,observations,summary}`. Also accepted by `wraith stream` |
| `obd.replay` | `{scenario?,ecuSource?,config?}` | Same shape using a scripted transport. Also accepted by `wraith stream` |
| `obd.review` | `{text}` | Revalidated log statistics, timing, coverage and warnings |
| `obd.status` | `{connection,expectedDiscovery}` | Selected-source emissions status. Requires prior discovery. |
| `obd.replay_status` | `{scenario}` | Scripted emissions check |
| `obd.review_discovery` | `{text}` | Check a saved discovery or successful CLI probe. Return channel and ID evidence coverage without personal identifiers or codes. |
| `obd.review_status` | `{text}` | Checked emissions evidence for review without connection identifiers |
| `obd.calibration_ids` | `{connection,expectedDiscovery?}` | Optional one-shot VPW calibration ID check on an explicit source |
| `obd.replay_ids` | `{scenario}` | Scripted Mode 09 result or incomplete-fragment error |
| `firmware.read_plan` | `{target:"buick-riviera-1997-l67"}` | Research-only plan; `liveReadSupported:false`, unknown memory layout |
| `backup.manifest` | `{context,regions,bytes}` | Full/region hashes, declared coverage and unverified capture metadata |
| `backup.verify` | `{manifest,bytes}` | `matches`, size/hash comparisons, mismatched regions and fixed unverified evidence |
| `backup.assemble` | `{context,regions,blockSize,chunks}` | `{bytes,manifest}` only after all exact-order chunks cover the declared regions |

Diagnostic argument schemas, defaults, limits, exit status, and examples are in the [OBD guide](obd.md) and `wraith schema`. The discovery schema lists each command’s side effects. No port is opened during automated tests. When choosing a port, pass its `adapters.list` entry’s `portFingerprint` as `connection.expectedPortFingerprint`. The desktop requires this guard. The CLI requires it for `obd.link_monitor`, `obd.vpw_check` and `obd.vpw_detail`. See the [receiver and VPW contracts](obd.md#receiver-and-vpw-contracts). Keep the fingerprint private. If a request returns `port_changed`, identify the device again and repeat selection and discovery.

For a selected ECU, pass the exact `obd.probe` result as `expectedDiscovery` and copy its source into `connection.ecuSource`. This check is mandatory for `obd.status` and `obd.vpw_detail` and used by the desktop for each dependent operation.

Backup commands are offline and do not save files. Their strict context, layout and manifest schemas are discoverable in `wraith schema`; examples and integrity limits are in the [backup guide](backup.md). Binary images are capped at 4 MiB, while the complete JSON request remains capped at 20 MiB. Very small chunks can exceed the request-size cap even for an otherwise valid image.

All projects must have `schemaVersion:1` and `provenance:"synthetic-demo"`. The project format is defined by `schema.result.requestSchema.$defs.Project` and [`architecture.md`](architecture.md). A stock vehicle calibration cannot be relabeled into this format to establish compatibility; the format has no binary addresses, ECU checksum or programming semantics.

Map indexes are zero-based: rows follow `yAxis`; columns follow `xAxis`. An edit returns the complete new project. It never updates the GUI's open project automatically. The caller can explicitly save the returned `project` and import it into the GUI.

`map.patch` applies **1–4096 cell changes atomically to one map**. Every coordinate must be unique, even if a repeated coordinate would have the same value. Every value must be finite and within the map's declared limits, and every coordinate must exist. A duplicate, stale revision hash, invalid final change or invalid resulting project rejects the entire patch; errors contain no partial project. The returned change list preserves request order, and every `previous` value comes from the original revision. Reordering a valid patch does not change the resulting project or its hash. The caller computes bulk set/offset/scale/interpolation/smoothing results and submits their explicit final cell values; the CLI validates them without inferring a tuning strategy.

`expectedProjectSha256` verifies that the supplied project matches the revision the caller expected. Reuse the hash returned by the CLI rather than hashing arbitrary JSON yourself. It is SHA-256 of WRAITH's compact canonical serialization, including metadata and all maps. It is not the original file's byte hash, an ECU checksum or an authorization token. Because the CLI is stateless, it cannot know that a separately saved file or open GUI project has changed; the integration must compare against that current revision before saving. Keep the original project and compare the returned change before replacing your own saved copy. The CLI cannot prevent an external caller from overwriting a file after the response.

Both editing commands return a portable `result.proposal`. Supply the JSON text of that object, at most 1 MiB, to `map.review_proposal` or the desktop proposal panel. The check recomputes both revision hashes and all before/after values. A successful review returns the proposal directly in `result`. The result cannot be used as a firmware patch.

### Offline edit example (PowerShell 7+)

```powershell
$demoReply = '{"protocolVersion":1,"id":"demo","command":"project.create_demo","args":{}}' |
    & $cliPath request | ConvertFrom-Json
if (-not $demoReply.ok) { throw $demoReply.error.message }

$editRequest = @{
    protocolVersion = 1
    id = 'edit-1'
    command = 'map.edit'
    args = @{
        project = $demoReply.result.project
        expectedProjectSha256 = $demoReply.result.projectSha256
        mapId = 've-primary'
        row = 0
        col = 0
        value = 45.0
    }
} | ConvertTo-Json -Depth 100 -Compress
$editReply = $editRequest | & $cliPath request | ConvertFrom-Json
if (-not $editReply.ok) { throw $editReply.error.message }
$editReply.result.change

# This explicit caller action creates a new offline file; the CLI never writes it.
$editReply.result.project | ConvertTo-Json -Depth 100 -Compress |
    Set-Content -LiteralPath '.\edited-demo.wraith.json' -Encoding utf8NoBOM
```

The value in this example demonstrates the editor protocol; it is not a tuning recommendation for the Riviera or another vehicle.

### Atomic batch example (PowerShell 7+)

Using `$demoReply` from the preceding example:

```powershell
$patchRequest = @{
    protocolVersion = 1
    id = 'patch-1'
    command = 'map.patch'
    args = @{
        project = $demoReply.result.project
        expectedProjectSha256 = $demoReply.result.projectSha256
        mapId = 've-primary'
        changes = @(
            @{ row = 0; col = 0; value = 45.0 }
            @{ row = 0; col = 1; value = 46.0 }
        )
    }
} | ConvertTo-Json -Depth 100 -Compress
$patchReply = $patchRequest | & $cliPath request | ConvertFrom-Json
if (-not $patchReply.ok) { throw $patchReply.error.message }
$patchReply.result.changes
```

This returns an offline project without saving or programming it. Both cell values are illustrative, not calibration advice.

### Firmware fingerprint example

```powershell
$inspectionRequest = @{
    protocolVersion = 1
    id = 'fingerprint'
    command = 'firmware.inspect'
    args = @{
        name = 'sample.bin'
        bytes = [int[]][System.IO.File]::ReadAllBytes((Resolve-Path '.\sample.bin').Path)
    }
} | ConvertTo-Json -Depth 100 -Compress
$inspectionRequest | & $cliPath request
```

The caller reads the explicitly selected local file. The CLI receives bytes and hashes them; `name` is only a label and is never opened as a path. Empty images and images larger than 4 MiB are rejected. The hash does not identify the ECU or establish flash safety. Keep binary transfer local to the tool process; a model only needs the inspection result, not millions of byte tokens.

### Planning and simulated telemetry

```powershell
'{"protocolVersion":1,"id":"plan","command":"session.plan","args":{"mode":"dyno"}}' | & $cliPath request
'{"protocolVersion":1,"id":"samples","command":"telemetry.simulate","args":{"count":10,"intervalMs":500}}' | & $cliPath request
```

`session.plan` returns `{schemaVersion:1,mode,provenance:"planning-template",status:"not-executed",requiredChannels,steps:[{title,description}],limitations}`. Plans distinguish inertia and load-bearing dynos, call for verified sensors and operator-established limits, and explain the limited RPM/load coverage of closed-course acceleration. No guessed numeric operating limits, fuel/spark adjustments or horsepower estimates are provided.

`telemetry.simulate` defaults to 60 samples spaced 1000 synthetic milliseconds apart. It generates them immediately; it does not sleep or log a vehicle. Each sample contains `offsetMs`, `rpm`, `manifoldPressureKpa`, `throttlePercent`, `coolantCelsius`, `intakeAirCelsius`, `supplyVoltage`, `widebandLambda` and `knockRetardDegrees`. The last two are deliberately null. Missing knock is unknown, not zero. The wrapper marks `provenance:"synthetic-demo"`, `source:"simulator"` and `vehicleConnected:false`.

## Error codes and tests

Common codes include `invalid_request`, `unsupported_protocol`, `unknown_command`, `invalid_args`, `invalid_project`, `map_not_found`, `invalid_cell`, `conflict`, `invalid_log`, `input_too_large` and `io_error`. Inspect the actual error object for the operation. Adapter and framing failures can add `details.adapterCommand`. A recognized adapter alert adds `details.adapterAlert` to an error, or `summary.issue.adapterAlert` to a failed recording. See the [alert categories](obd.md). A syntactically valid response may still describe an incomplete session or mismatched bytes.

```powershell
cargo test -p wraith-core -p wraith-cli
cargo clippy --workspace --all-targets -- -D warnings
```

Tests cover malformed requests, version rejection, absent vehicle-write commands, bounded data, stale hashes, invalid edits, atomic patch rejection, duplicate coordinates, patch-order independence, unchanged-cell preservation, exact binary hashes, and actual subprocess framing/exit codes. GUI and CLI planning share the same Rust implementation; browser preview fixtures are generated from the CLI.
