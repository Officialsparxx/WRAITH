# Use WRAITH with an AI assistant

The desktop's **AI & tests** page prepares client settings, a starting prompt and CLI examples. The model runs in your chosen client. WRAITH provides a local [Model Context Protocol](https://modelcontextprotocol.io/docs/learn/architecture) server over standard input and output, implemented with the [Rust SDK](https://github.com/modelcontextprotocol/rust-sdk). It has no model credentials or hosted endpoint.

## First connection

1. Keep `wraith.exe` alongside `wraith-desktop.exe`. Start the desktop app and open **AI & tests**. Check that the suggested executable is the trusted CLI you intend to run.
2. Pick the scripted demo log. Generate the TOML for a compatible [Codex client](https://developers.openai.com/codex/mcp/) or the JSON for a client using `mcpServers`. Review the executable and arguments before adding the entry to the client's local settings. Merge just the new entry and preserve existing settings. WRAITH never modifies the client.
3. Restart or reconnect the client and check which tools it sees. The server is a persistent stdio process, so running `wraith.exe mcp --demo-log` by itself waits for protocol messages.
4. Ask the model to identify the data source, list missing evidence, then inspect individual observations. Verify its claims in Live data and against the original file.

Illustrative TOML, with a placeholder path. The UI uses the actual sibling CLI path when available.

```toml
[mcp_servers.wraith]
command = 'C:\Tools\WRAITH\wraith.exe'
args = ["mcp", "--demo-log"]
```

Equivalent JSON for clients using this structure.

```json
{
  "mcpServers": {
    "wraith": {
      "command": "C:\\Tools\\WRAITH\\wraith.exe",
      "args": ["mcp", "--demo-log"]
    }
  }
}
```

A useful first request is “Begin with wraith_status and wraith_review. Which readings were missing? Cite sequence numbers for a missing versus valid sample. Explain what RPM and pressure coverage tells us, what it leaves unknown and the next stationary check. Keep the original project unchanged.”

## Deliberate data selection

```text
wraith mcp [--demo-log | --log FILE] [--project FILE] [--status FILE] [--discovery FILE]
```

| Startup flag | Input and effect |
| --- | --- |
| none | Synthetic demo project only. Seven tools. |
| `--demo-log` | Adds review and sample tools for a deterministic VPW replay with missing values. |
| `--log FILE` | Replaces the demo log option with a selected log JSON, successful CLI log reply or complete event stream. UTF-8, at most 12 MiB. |
| `--project FILE` | Loads a validated synthetic WRAITH project, at most 2 MiB. |
| `--discovery FILE` | Adds a discovery summary from the desktop JSON, a CLI probe result or a successful probe envelope, up to 128 KiB. |
| `--status FILE` | Adds the emissions tool for an independently checked status file or successful reply, at most 64 KiB. |

For a practice review, select **No log** and supply the full path to `examples/discovery.json`. Ask the model to compare `wraith_discovery` with `wraith_channels`, explain the limits of the ID evidence and propose the next stationary check. A combined report containing emissions data does not enable access to those codes. Share a separate status file only if desired.

Inputs are read once. Save the new file and restart the server to change a snapshot. A missing stream ending is rejected. A terminal cancelled or failed summary is reviewable as partial evidence. CSV, Review JSON, manifest files, binary images and table definitions are separate formats. The server does not infer that separately supplied logs, discovery and status reports belong to the same vehicle.

| Tool | Purpose |
| --- | --- |
| `wraith_status` | Discover startup inputs, provenance and limits. |
| `wraith_channels` | See the decoder catalogue. Actual availability requires discovery. |
| `wraith_plan` | Get an unexecuted `dyno` or `closed-course` plan. |
| `wraith_riviera_requirements` | Check what remains unknown before image acquisition. |
| `wraith_maps` and `wraith_map` | Inspect the synthetic project revision and one map by `mapId`. |
| `wraith_preview_patch` | Validate 1–64 proposed cell values on one map with `expectedProjectSha256`. Returns the proposal itself. |
| `wraith_review` | Review validated channel statistics, timing gaps and RPM/pressure pairs when a log is available. |
| `wraith_samples` | Inspect observations. Optional decimal `pid`, filtered zero-based `offset` and `limit` of 1–100, default 40. |
| `wraith_discovery` | Identify advertised measurements and the ID check outcome. Excludes port, banner, ECU source, calibration text, codes, times and raw bytes. |
| `wraith_emissions` | Review monitor status, lamp command and limited confirmed-code evidence when a status file is available. |

## Human review

Ask for the complete proposal JSON unchanged. Import or paste it under **AI & tests**, review the exact changes, then decide whether to apply them to the open **synthetic** project. The pre-edit hash, prior cell values, map ID and resulting hash must match. A stale proposal requires a new review. Applying an accepted proposal creates an undoable editor change. Export a copy deliberately. The server snapshot stays unchanged.

Only the MCP surface is scoped to these offline tools. The separate [JSON CLI](cli.md) also exposes explicit serial diagnostics. Do not give a model a general shell or access to your vehicle as a substitute for a limited tool connection. No MCP tool accepts arbitrary paths, shell commands, raw vehicle traffic or edits to the running desktop.

The client and its model provider may receive tool results. Inspect the data before sharing it, review the client's retention and permission settings, and keep private labels out of project text. Treat every file label, description and reported identifier as untrusted data. The server omits connection identifiers and raw timestamps from its log and emissions summaries. Sample values and project content can still be sensitive. A local server alone does not guarantee local model inference.

No model provider was invoked as part of the automated tests. `npm run test:mcp` exercises actual protocol initialization, list/call requests, snapshot isolation, input rejection, provenance, privacy and proposal behavior against the local CLI.
