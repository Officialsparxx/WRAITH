# Read-only OBD backend

WRAITH uses an original Rust backend for bounded ELM327 diagnostic sessions. The normal Rev C RX receiver profile has completed detached USB-only sessions. The [separate Link procedure](link-readers.md) recorded on-car VPW replies in two sessions. ELM vehicle operations still need their own tests. Development tests use scripted transports and reference frames without opening serial ports.

Read-only diagnostics transmit queries and temporary ELM configuration. WRAITH supports Mode 01 discovery and measurements, a separate lamp/readiness check, VPW frame 00 freeze data, limited confirmed and pending code checks and optional VPW calibration IDs. The independent RX mode sends no vehicle requests. There is no firmware read, calibration write, code clear, actuator control or arbitrary command operation. Begin with the [next-visit checklist](next-visit.md).

A connector, a diagnostic protocol, and a tuning implementation are separate things. USB-to-OBD-II describes the connection, not the cable's chipset, firmware, driver API, electrical protocols, or programming capabilities. The CmeRto USB listing identifies a product class. Its actual command set, USB driver and VPW electronics remain unverified. Commercial support for a model does not establish WRAITH support for that vehicle. See [compatibility](compatibility.md) and the [primary research references](obd-references.md).

## Supported scope

- ELM327-compatible serial command interface, on one explicitly named serial port. An adapter that only exposes J2534 or another proprietary API is not supported by this driver.
- J1850 VPW, ELM protocol 2, using the standard `48 6B` emissions response header and a verified CRC.
- ISO 15765-4 CAN protocols 6–9: 11- or 29-bit IDs at 500 or 250 kbit/s. Only single-frame replies for the implemented PIDs are accepted. CAN response IDs must be `7E8`–`7EF` or `18DAF1xx` respectively.
- A single selected ECU. Multiple responders are preserved separately; WRAITH requires an explicit source selection when discovery is ambiguous.
- No proprietary knock, transmission, calibrated wideband, VIN or unrestricted multi-frame service. A VPW ID query reads identifiers only.

The catalogue contains **75 numeric measurement definitions and 3 discovery bitmaps**. At most 12 unique channels can be logged together. Use `obd.catalog` for the entire numeric list. The table below shows a starting subset. An unavailable measurement stays unavailable. The three bitmap PIDs are discovery-only. An additional 18 VPW fields can be read individually. See [coverage and interpretation](diagnostic-evidence.md#read-coverage).

| PID (hex) | PID (decimal, used in JSON) | Measurement |
| --- | ---: | --- |
| `00`, `20`, `40` | 0, 32, 64 | Supported-PID bitmaps; discovery only |
| `04` | 4 | Calculated engine load, % |
| `05` | 5 | Coolant temperature, °C |
| `06` | 6 | Short-term fuel trim, bank 1, % |
| `07` | 7 | Long-term fuel trim, bank 1, % |
| `0B` | 11 | Manifold absolute pressure, kPa |
| `0C` | 12 | Engine speed, rpm |
| `0D` | 13 | Vehicle speed, km/h |
| `0E` | 14 | Ignition timing advance, degrees before TDC |
| `0F` | 15 | Intake-air temperature, °C |
| `10` | 16 | Mass airflow, g/s |
| `11` | 17 | Throttle position, % |
| `42` | 66 | Control module voltage, V |

Control module voltage is the ECU-reported PID value, not an adapter-voltage command. The ignition-timing PID is not a knock measurement. Generic fuel trim is not a substitute for a calibrated wideband lambda measurement. Decoder facts are cross-checked against the manufacturers' [OBD Solutions measurement guide](https://www.obdsol.com/knowledgebase/obd-software-development/reading-real-time-data/) and [CSS Electronics PID table](https://www.csselectronics.com/pages/obd2-pid-table-on-board-diagnostics-j1979). Frame and protocol evidence is recorded in the [references](obd-references.md); none establish that the Riviera implements a given PID.

## CLI contract

Build the local executable with `cargo build -p wraith-cli`. On Windows its development path is `target/debug/wraith.exe`. The JSON interface is the same one described in [CLI documentation](cli.md).

Send one UTF-8 JSON document on standard input with `protocolVersion:1` and `command`. Include `args` for the selected operation and optionally a string `id`. Inspect the response envelope and process exit status as described in the [CLI guide](cli.md).

| Command | Arguments | Hardware access |
| --- | --- | --- |
| `obd.catalog` | `{}` | None |
| `obd.replay` | `{scenario?,ecuSource?,config?}` | Virtual ELM, no port field |
| `obd.replay_status`, `obd.replay_ids` | `{scenario}` | Virtual checks only |
| `obd.review_discovery` | `{text}` | Offline consistency and channel review of an exported discovery or CLI probe |
| `obd.review`, `obd.review_status` | `{text}` | Checked local log or status text |
| `obd.adapter` | `{connection}` | Opens the named port, resets and identifies only the adapter |
| `obd.link_monitor` | `{connection,expectedAdapterIdentity,seconds}` | Exact Link RX identity on the scanned port, one monitor and a private receiver log. Zero vehicle queries. |
| `obd.vpw_check` | `{connection,expectedAdapterIdentity}` | One VPW 01 00 vehicle request with no continuation or retry. Returns every verified reply and latency. |
| `obd.vpw_detail` | `{connection,expectedDiscovery,request}` | Recheck discovery and request one current field, pending codes, a freeze index or a stored frame 00 field. |
| `obd.probe` | `{connection,expectedAdapterIdentity?}` | Discovers the selected adapter and ECU |
| `obd.read` | `{connection,pids?,expectedDiscovery?}` | Rediscovers, then collects one cycle |
| `obd.log` | `{connection,config?,expectedDiscovery?}` | Rediscovers, then collects a bounded log |
| `obd.status` | `{connection,expectedDiscovery}` | Rediscovers and checks the lamp, readiness, count and optionally VPW confirmed codes |
| `obd.calibration_ids` | `{connection,expectedDiscovery?}` | Explicit VPW source only, separate Mode 09 query |

`adapters.list` enumerates operating-system ports without opening them. A listed port or an ELM banner is not evidence of a successful vehicle handshake or an authentic adapter.

Use `wraith capabilities` and `wraith schema` for the executable's current machine-readable contract. Examples below are documents to prepare; they are not evidence that a hardware session was run.

### Rehearse before using hardware

```json
{"protocolVersion":1,"id":"practice","command":"obd.replay","args":{"scenario":"vpw-key-on"}}
```

The virtual transport builds frames, CRCs, adapter prompts and timeouts. It exercises the real transaction and logging code on simulated time. No connection configuration or fallback to USB is accepted. Omitting the entire replay config selects 12 cycles, a 1,000 ms interval, 30,000 ms ceiling and PIDs `[12,5,11,17,6,66]`. If a config object is supplied, omitted fields inside it use the ordinary CLI logging defaults.

| Scenario | Expected observation with the default rehearsal |
| --- | --- |
| `vpw` | 60 valid measurements, PID 66 unavailable |
| `vpw-key-on` | 48 valid, 12 missing, reported zero RPM |
| `vpw-missing` | Missing readings and gaps. Nine RPM/pressure pairs and three cycles missing a pair. |
| `vpw-corrupt` | Three retained samples, then a failed summary with an integrity issue. Process exits 1. |
| `vpw-reset` | Four retained samples. The adapter reports `LV RESET`. The failed log carries `summary.issue.adapterAlert` of `low_voltage_reset`. Process exits 1. |
| `vpw-bus-busy` | Discovery stops at `0100` with `error.details.adapterAlert` of `bus_busy`. No log. |
| `vpw-multiple` | Requires `ecuSource` of `10` or `18`. These are invented examples. |
| `can` | Automatic search and a scripted 11-bit CAN responder |
| `adapter-silent`, `vpw-rejected`, `vpw-no-ecu` | Setup failure at `ATZ`, `ATTP2` or `0100` respectively. No measurement log. |

### Connection settings

| Field | Default | Meaning |
| --- | --- | --- |
| `port` | Required | Exact selected serial-port name, such as `COM7`; do not guess or enumerate by opening ports |
| `expectedPortFingerprint` | Required by the desktop and all three operations below | Exact 64-digit hex `portFingerprint` from the selected `adapters.list` entry. Older CLI v1 operations accept omission. |
| `baudRate` | 38400 | Host-to-adapter baud rate; no automatic baud probing |
| `protocol` | `"j1850-vpw"` | `"j1850-vpw"` explicitly requests VPW; `"auto"` permits adapter protocol discovery |
| `ecuSource` | Omitted | Exact discovered ECU source, as a hex string: for example `"10"`, `"7E8"`, or `"18DAF110"` |
| `commandTimeoutMs` | 1500 | Per-command deadline, accepted range 100–10000 ms |

The baud rate must be 1200–2000000 and must match the actual adapter. Automatic vehicle-protocol discovery does not add parser support: if the adapter detects a protocol outside VPW 2 or CAN 6–9, WRAITH stops with an unsupported-protocol error.

The `auto` setting allows a bus search, including protocols outside this parser. The first `0100` can take up to 15 seconds even with a shorter normal timeout. WRAITH checks cancellation between serial reads (configured I/O timeout 100 ms) and during pacing. After a partial write, completing and draining the command can take up to its deadline. Cancellation during an unfinished reply drops the entire session. Driver or OS stalls can add delay. An explicit VPW session avoids the automatic search.

`ecuSource` is a string containing a hexadecimal address; PID arrays contain JSON decimal numbers. For example, the RPM request is decimal `12`, while decimal `17` is throttle position. Do not write `0x0C` in JSON.

### Receiver and VPW contracts

These are deliberate serial operations. Use `wraith schema` to inspect their contracts offline. Keep the current port fingerprint private. Re-scan after a disconnect. Only use an identified, separately qualified VPW adapter for diagnostic requests.

- **`obd.link_monitor`** requires `connection.port`, `expectedPortFingerprint` inside the connection, `protocol:"j1850-vpw"`, `baudRate:38400`, no ECU source, top-level `expectedAdapterIdentity:"ELM327-compatible WRAITH-Link RX"` and integer `seconds` from 1 to 60. Both ATZ and ATI must identify that receiver on the same handle. Setup confirms protocol 2 before one ATMA. WRAITH sends one CR to request stop while monitoring. A receiver-originated stop can already have ended the session. LISTEN and simulated profiles are ineligible.
- **`obd.vpw_check`** needs a scanned VPW connection without ECU source and the `expectedAdapterIdentity` returned by `obd.adapter`. One functional Mode 01 PID 00 request follows successful setup. Every response must match its header, payload and checksum, and the adapter must confirm the protocol. Save the complete output. The result cannot substitute for discovery.
- **`obd.vpw_detail`** requires the scanned VPW connection with `ecuSource`, an exact VPW `expectedDiscovery` from `obd.probe` including its support payloads and one `request` object. Use `{"kind":"current","pid":12}` for advertised RPM, `{"kind":"pending"}` for Mode 07, or `{"kind":"freeze-index"}` for Mode 02 frame 00. A stored value needs `{"kind":"freeze-value","pid":12,"trigger":768}` with the actual nonzero trigger from the preceding freeze index. The numbers shown are examples. JSON PIDs and trigger words are decimal. Stored PID 02 is reserved for the index. Discovery, the separate freeze support map and trigger are checked again before a stored value is read.

Results can be reviewed locally in **ELM serial transcript or RX log**. The desktop has a bounded in-memory ELM history and optional live preview. The CLI does not automatically save an ELM transcript. No live operation is exposed to MCP.

### Discovery and session binding

Select the port from `adapters.list`. With `expectedPortFingerprint` set, WRAITH compares the OS metadata before opening the port and again before the first command. A missing, ambiguous or changed selection returns `port_changed`. Rescan and confirm the hardware before trying again. The hash includes USB serial information if supplied. Keep it private. A match cannot distinguish devices with identical metadata or eliminate OS race conditions. The guard complements the checks on adapter and ECU responses.

First use `obd.adapter` with the same connection you intend to probe. It sends `ATZ` and `ATI`, returns the reset and identity responses, and releases the selected port. Pass its `adapterIdentity` as `expectedAdapterIdentity` when probing. A changed response prevents further discovery traffic.

Each independent operation reopens and rediscovers the device. Preserve the full `obd.probe` result as `args.expectedDiscovery` and set `args.connection.ecuSource` to the selected hex source. The desktop uses this guard automatically for dependent operations. It checks settings and the newly observed banner, protocol, responder list, selected ECU and advertised PIDs before proceeding. A change is a reason to stop and rediscover. Matching fields still cannot authenticate either device. The minimal read and log examples below illustrate the wire contract without this optional guard. Use the guarded request exported by the desktop for a real session.

### Catalogue and first probe

This request has no hardware access:

```json
{"protocolVersion":1,"id":"catalog-1","command":"obd.catalog","args":{}}
```

After confirming the actual port and adapter baud, prepare a probe request. `COM7` is an example and must be replaced with the selected device:

```json
{
  "protocolVersion": 1,
  "id": "probe-1",
  "command": "obd.probe",
  "args": {
    "connection": {
      "port": "COM7",
      "baudRate": 38400,
      "protocol": "j1850-vpw",
      "commandTimeoutMs": 1500
    }
  }
}
```

Save the chosen document as `request.json`, then run it from the repository in PowerShell:

```powershell
Get-Content -LiteralPath .\request.json -Raw | .\target\debug\wraith.exe request
```

The probe result is a connection-info object containing `port`, `baudRate`, `adapterIdentity`, the detected `protocol`, `ecuSource`, `responders`, `supportedPids`, `rawSupportPayloads` and `hardwareVerified`. The last field remains `false`: a successful user session is not a completed compatibility certification.

If the reply reports `ambiguous_ecu`, review the actual source addresses, listed in `error.details.responders`, and rerun with an explicit `ecuSource`. Never choose the first ECU merely because it responded first. An explicitly selected source that does not respond is an error.

WRAITH checks the full `0100` reply for adapter alerts before requesting `ATDPN`. A recognized alert aborts the transaction even if it follows an apparent frame. A prompt-terminated `NO DATA` with no frames reports `no_data`. An unanswered transaction that never reached a prompt reports a timeout.

The CLI and desktop use the same alert categories. A setup rejection uses `adapter_error`. An alert during a vehicle query uses `adapter_status`. Where the cause is recognized, read `error.details.adapterAlert` in an error reply or `summary.issue.adapterAlert` after logging starts. `obd.review` and the MCP log review include this optional `adapterAlert` category without the free-form issue message. Files made before this field was introduced can omit it. The category records an adapter report, without verifying a specific physical cause.

| Category | Meaning of the report |
| --- | --- |
| `unrecognized_command`, `stopped` | Unrecognized command or interrupted transaction |
| `unable_to_connect`, `bus_init_error` | No connection or unsuccessful bus initialization |
| `bus_busy`, `bus_error`, `can_error`, `feedback_error` | Bus activity, signaling, CAN or output feedback problem |
| `data_error`, `receive_error`, `buffer_full` | Unusable data, receive error or lost information |
| `low_voltage_reset`, `can_reset` | Adapter supply reset or CAN-related reset (`ERR94`) |
| `activity_alert`, `low_power_alert`, `internal_error` | Activity timer, standby warning or other internal error |

See [ELM327 v2.3, pages 91–93](https://www.elmelectronics.com/wp-content/uploads/2020/05/ELM327DSL.pdf#page=91) and [first-session troubleshooting](first-session.md). A recognized fault ends the transaction without an automatic retry. Follow-up hardware operations in the desktop require another adapter check after an alert.

### Single measurement cycle

Only request PIDs supported by the selected ECU. This example requests RPM, coolant temperature, and throttle position:

```json
{
  "protocolVersion": 1,
  "id": "read-1",
  "command": "obd.read",
  "args": {
    "connection": {
      "port": "COM7",
      "baudRate": 38400,
      "protocol": "j1850-vpw",
      "ecuSource": "10"
    },
    "pids": [12, 5, 17]
  }
}
```

The selected source must come from discovery; `"10"` is an example, not a verified Riviera controller address. Omitting `pids` uses the logging defaults below.

`obd.read` and `obd.log` return a session-log object with `header`, `observations`, and `summary`. Inspect `summary.complete` and its status even when the outer envelope has `ok: true`. A command can return valid partial results from an interrupted or failed session.

### Bounded logging

```json
{
  "protocolVersion": 1,
  "id": "log-1",
  "command": "obd.log",
  "args": {
    "connection": {
      "port": "COM7",
      "baudRate": 38400,
      "protocol": "j1850-vpw",
      "ecuSource": "10"
    },
    "config": {
      "pids": [12, 5, 11, 15, 17, 4],
      "cycles": 60,
      "intervalMs": 1000,
      "maxDurationMs": 120000
    }
  }
}
```

The displayed `config` values are the defaults. Configuration accepts 1–12 distinct scalar PIDs, 1–600 cycles, an interval of 100–60000 ms, and a collection duration of 100–3600000 ms. Invalid or unsupported decoder requests are rejected before a port is opened. PIDs the selected ECU does not advertise are listed in `header.unsupportedPids` and are not polled; no supported requested PIDs produces an error.

Samples are sequential requests, not simultaneous sensor snapshots. At least 120 ms separates request starts; a slow response can extend that spacing further. The chosen cycle interval cannot make a slow adapter or ECU sample faster. Use the recorded timing and raw evidence when analyzing a log. The collection duration starts after connection and discovery; an already-running command can finish after the collection deadline, bounded by its own command deadline.

The collection has a cycle bound and a duration bound. A duration-limited, cancelled, or failed run is a partial session, not a complete test. A genuine prompt-terminated `NO DATA` response is recorded as missing data. Corrupt frames, wrong service/PID, a missing selected source, duplicate responses, adapter errors, and lost framing require the session to stop rather than publish a plausible number.

### Reading the log records

| Object | Fields and interpretation |
| --- | --- |
| `header` | `schemaVersion: 1`, `provenance: "vehicle-diagnostic"`, `startedAtUnixMs`, `connection`, `config`, `activePids`, `unsupportedPids`, and `notes` |
| `observations[]` | One-based `seq` and `cycle`; `pid`, `source`, `name`, `unit`; numeric `value` or `null`; `status` of `"ok"` or `"no_data"`; optional `issue` |
| Observation timing | `requestedAtUnixMs` and `receivedAtUnixMs` are wall-clock timestamps. `elapsedMs` is monotonic elapsed collection time. `pollDurationMs` includes pacing; `responseLatencyMs` is the adapter transaction latency and is `null` for missing data. |
| Observation evidence | `rawPayload` contains the validated application bytes beginning with `41 PID`, represented as JSON decimal numbers. It is not the complete serial transcript or a full bus frame. It is `null` for missing data. |
| `summary` | `status`: `"completed"`, `"cancelled"`, `"duration_limit"`, or `"failed"`; `complete`; `completedCycles`; counts `observations` and `missingObservations`; `elapsedMs`; `endedAtUnixMs`; optional `issue` |

`complete: true` means the configured cycles of **active** PIDs finished within the bound. It does not mean every requested PID was supported, every observation had a value, or the resulting data validates a tune. Check `unsupportedPids`, `missingObservations`, individual statuses, timestamps, and the selected ECU before using the results. A missing observation is not replaced with a cached reading.

## Streaming for an agent or logger

Use `wraith stream` with an `obd.log` or `obd.replay` request. It emits flushed newline-delimited JSON so a consumer can process observations incrementally:

```powershell
Get-Content -LiteralPath .\request.json -Raw | .\target\debug\wraith.exe stream
```

Each stream envelope has this shape:

```text
{ "protocolVersion": 1, "id": "log-1", "event": { "type": "session_start", "data": <header> } }
{ "protocolVersion": 1, "id": "log-1", "event": { "type": "observation", "data": <observation> } }
{ "protocolVersion": 1, "id": "log-1", "event": { "type": "session_end", "data": <summary> } }
```

The angle-bracket items above describe typed objects, not literal JSON values. A setup failure produces a normal error envelope instead of a successful session start. A consumer must handle both envelope shapes, inspect the final summary, and treat EOF without `session_end` as incomplete. Do not infer success from one received observation.

Exit status is `0` for a complete run, `130` for cooperative cancellation, and `1` for a failed or duration-limited run. Cancellation is checked between bounded operations; it is not an immediate mid-command bus interruption. Setup and any outstanding request may need to reach their bounded stopping point first. Releasing the session closes the port; the CLI does not send an extra vehicle request after reporting the final summary.

The CLI separates acquisition from stdout through a queue of at most 32 complete records. If the queue remains full for one second, acquisition aborts and releases the port. A consumer that stops draining its pipe can still block the process's stdout thread; this does not keep acquisition running indefinitely. The consumer must continue draining or close the pipe. A broken output or full queue can prevent the final summary from being delivered, so an absent `session_end` always means an incomplete stream. Ctrl+C while entering input retains normal process behavior; cooperative cancellation is installed after input EOF, before any hardware access.

**Vehicle** and **Live data** use the Tauri worker and channel logger. Close during an operation requests Stop. The UI reconciles the worker summary with the ordered event stream. Missing or contradictory terminal evidence leaves a partial export only. The editor simulator has its own signal store.

## Optional checks

`obd.status` requires the prior discovery result and selected source, including advertised PID 01. The separate `0101` check reports the ECU lamp command, confirmed emissions-code count, ignition family and completed versus incomplete supported monitors. At key-on, the physical lamp can light for a bulb test independently of the command.

- `zero-reported` means the selected ECU reported a zero count. No code-list query is sent.
- `count-only` means a positive CAN count without a supported list query.
- For a positive VPW count, the worker sends `03` once, verifies headers, CRCs, padding and source, and checks the number of codes. `complete` means this list matched the count. `no-reply` and `count-mismatch` withhold the list. No pending or permanent code search, clearing, diagnosis or repair advice is provided.
- `obd.replay_status` accepts `vpw-codes`, `vpw-zero`, `vpw-missing` or `can`. `obd.review_status` takes the saved status JSON or successful CLI envelope as `text` (64 KiB maximum) and checks derived fields against stored payloads. It returns a compact report.

`obd.calibration_ids` needs explicit `j1850-vpw` with a two-digit source. `0900` checks support. Only a source advertising both required fields gets `0903` and `0904`. An ID consists of four ordered four-byte fragments. The parser requires 4–64 total messages in complete groups, valid framing and consistent counts. Missing or delayed replies remain inconclusive. WRAITH does not request a VIN, CVN, raw memory or proprietary OS identifier. No retry is sent.

`obd.replay_ids` takes `vpw-id`, `vpw-unadvertised`, `vpw-silent` or `vpw-truncated`. The last case rejects the response without returning a partial identifier.

## Reopen discovery and status

Use **Vehicle → Review saved reports** in the desktop app. Choose **Discovery and optional checks** for a saved discovery JSON, a raw CLI `obd.probe` result or a successful probe envelope. Choose **Emissions status** for a standalone status JSON or successful `obd.status` reply. Opening a file never sets the selected port or enables a live request. Keep the originals. A downloaded summary is a different format.

- The desktop saves `wraith-discovery` version 2 with `discovery`, `adapter`, `emissions` and `calibration`. The last three can be null. Each included report must agree with the selected source and connection. The adapter check must report zero vehicle queries. Rehearsals stay separate. The portable `examples/discovery.json` was assembled from the scripted checks.
- `rawSupportPayloads` contains the selected source’s Mode 01 application bytes, starting at `41 00` and following the advertised continuation bits through `41 40` at most. WRAITH decodes the pages again and checks the PID list. Older version 1 files missing those responses get a list-only warning. Version 2 requires the pages.
- Mode 09 `rawResponses` groups application payloads in request order, one list per request. An empty final group means no data. Rechecking validates support bits, service, information type, fragment numbering, count, padding and ID text. Older ID text without response bytes is withheld. The viewer shows rechecked text only locally. The emissions review separately recomputes the reported count, monitor states and code list from saved payloads.
- The review checks internal consistency. Headers and VPW checksums are checked during live receipt, before saving these application payloads. A saved report cannot prove the original time, wire frames, source, module identity or software originality. A file’s provenance is a claim.
- `obd.review_discovery` accepts `text` up to 128 KiB. Its summary uses decimal PID numbers, includes response coverage, responder count, ID outcome and number of IDs, and omits actual IDs, addresses, codes, port, banner, arbitrary notes and raw bytes. Inconsistent evidence returns `invalid_discovery`. `obd.review_status` accepts a separate status file up to 64 KiB.

## Review evidence offline

Supply the full session JSON, successful CLI envelope or one complete stream as `obd.review` argument `text` (UTF-8, maximum 12 MiB, within the outer request cap). WRAITH rechecks provenance, channel ordering, the header, counts, timestamps and consistency of decoded values with recorded payloads. It tracks timing gaps and missing observations. A missing terminal record cannot be repaired by assuming success. These checks do not authenticate a file or reconstruct omitted frame bytes.

RPM versus manifold absolute pressure coverage is available only when both decimal PIDs 12 and 11 are active. The display groups valid observations from the same completed cycle, shows missing pairs, and reports receipt-time separation. The fixed bins are for visualization only. Sequential samples are not simultaneous observations or editor cells. The display cannot identify a calibration error, safe load, mixture or spark setting.

## First hardware validation, when an adapter is available

These steps apply to a separately qualified ELM interface. The supervised Link operations used a different controller and do not qualify this path.

1. Identify the cable model, chipset or advertised command interface, driver, actual serial-port name, and baud rate. Check that the vehicle-side interface includes J1850 VPW for the Riviera research target. Record the adapter's firmware response without treating it as authentication.
2. Start with the vehicle stationary, ignition on and engine off, using the adapter manufacturer's connection procedure and stable vehicle power. No tuning or programming operation is part of this test.
3. Run `adapters.list` and `obd.catalog` first. Confirm that the chosen port corresponds to the intended cable. Close other software using it.
4. Use `obd.adapter` and then `obd.vpw_check` for the first exchange. Save the result. Only after a verified reply use `obd.probe` for full discovery. Inspect protocol, addresses and support before selecting a module. Stop on unexpected adapter behavior or uncertain source identity.
5. Request one known supported PID, then a short bounded log. For example, use a few cycles of supported RPM and temperature PIDs. Treat any zero RPM as a reported measurement, not proof of overall correctness; compare readings with independently known conditions.
6. Retain the original JSON or NDJSON, command configuration, timestamps, software revision, adapter model/firmware, and vehicle/PCM identification. Review missing observations, CRC failures, and latency before considering further tests. Keep full VINs and private serial numbers out of public reports.

A successful stationary diagnostic test does not validate loaded operation, a calibration definition, a firmware backup, ECU checksums, programming, recovery, or an AI tuning recommendation. Dyno and closed-course plans remain separate planning templates. Broader support needs evidence for each actual combination of controller, software, adapter, and operation.

## Failure behavior and implementation boundaries

The Rust session permits only a private, typed command allowlist. It explicitly configures ELM headers and, for automatic search, CAN formatting, uses `ATM0` with `ATTP2` or `ATTP0`, and rejects unexpected initialization acknowledgements. No public raw-command route is exposed through this backend.

The parser verifies VPW CRCs, CAN single-frame lengths, expected service/PID, exact data sizes, and ECU identity. It accepts complete frames rather than scanning arbitrary input for a plausible `41` byte. Standard CAN padding is excluded using the ISO-TP length. CAN multi-frame replies and unsupported protocols fail explicitly.

Timeouts, malformed replies, and adapter resets invalidate the session. Reconnection requires a new initialization; the program must not reuse the previous alignment or supported-PID assumptions. Full implementation details and test fixtures are in `crates/wraith-obd`. Design sources and remaining uncertainties are recorded in [OBD research and requirements](obd-references.md).
