# Architecture

WRAITH uses a Tauri 2 desktop shell, a Rust domain core, and a React/TypeScript interface. The browser preview runs the offline editor without native device access. Rust provides a maintainable boundary for validation and future hardware work; it does not establish the correctness of an ECU protocol or calibration.

## Current components

| Component | Responsibility |
| --- | --- |
| `crates/wraith-core/src/project.rs` | Deserialize and validate the versioned synthetic project model |
| `crates/wraith-core/src/firmware.rs` | Reject empty/oversize images and calculate SHA-256 |
| `crates/wraith-core/src/definition.rs`, `proposal.rs` | Read-only table interpretation and revision-bound synthetic proposals |
| `crates/wraith-core/src/backup.rs` | Validate declared regions, assemble exact-order chunks, hash images/regions and compare supplied bytes |
| `crates/wraith-core/src/read_plan.rs` | Source-backed research plan for the L67 target; no guessed layout or live firmware operations |
| `crates/wraith-core/src/obd.rs` | Decode three Mode 01 response payloads; no transport or serial writes |
| `crates/wraith-core/src/capability.rs` | Describe implemented capabilities without claiming vehicle support |
| `crates/wraith-core/src/session.rs` | Shared, unexecuted dyno/closed-course planning templates |
| `crates/wraith-adapters` | OS port enumeration and metadata fingerprints without opening ports |
| `crates/wraith-obd` | Owned serial transport, ELM session, strict VPW/CAN framing, PID decoding, bounded logging |
| `crates/wraith-cli` | Versioned JSON requests, discovery schemas, offline edits, explicit diagnostics and NDJSON streams |
| `src-tauri/src/main.rs` | Expose a small set of native commands |
| `src/domain.ts` | Browser-side project validation, synthetic examples, and immutable cell edits |
| `src/native.ts` | Typed frontend bridge and explicit browser fallbacks |
| React / Three.js interface | Offline map editing, undo/redo, JSON import/export, and 3D inspection |

## Desktop and CLI boundaries

Both front ends call the same Rust libraries directly. The desktop never shells out to the CLI. `cli_location` only finds a sibling executable so the settings generator can show its path. Browser preview uses checked-in rehearsal fixtures from `scripts/sync-diagnostics.mjs`. It has no serial bridge.

| Native surface | Responsibility |
| --- | --- |
| `list_adapters`, `get_capabilities`, `get_session_plan`, `firmware_read_plan` | Discovery and planning without opening a vehicle port |
| `validate_project`, `review_proposal` | Validate project text and bind proposals to the exact starting revision |
| `inspect_firmware`, `image_operation`, `load_manifest` | Fingerprints, two-image comparisons, read-only definitions and manifest handling. The binary IPC envelope bounds input before parsing metadata and buffers. |
| `backup_manifest`, `backup_verify`, `backup_assemble` | Offline integrity for supplied regions and bytes. Assembly has no bus path. |
| `obd_catalog`, `obd_replay`, `obd_replay_stream`, `obd_replay_status`, `obd_replay_ids`, `obd_review` | Diagnostic catalogue and deterministic offline exercises |
| `obd_adapter`, `obd_probe`, `obd_status`, `obd_calibration_ids`, `obd_read`, `obd_log`, `obd_cancel` | Explicit serial operations and cooperative Stop |
| `obd_link_monitor` | Exact receiver identity on one serial handle, duration, streamed RX bytes and confirmed stop. Does not issue a vehicle request. |
| `obd_vpw_check`, `obd_vpw_detail` | One VPW support request or selected-source typed data after rechecking discovery. |
| `obd_last_trace`, `obd_trace_list`, `obd_trace_clear` | Review or discard the bounded private ELM history between operations. AT responses contribute counts only. |
| `obd_trace_preview` | Read a small, nonblocking tail of the latest ELM traffic. No transport access. |
| `pid00_startup` | Read the one optional startup result. The `--review-pid00` process registers only this application command. No IPC path argument. |
| `obd_review_discovery`, `obd_review_status` | Recheck bounded saved discovery and status files without reading or changing live state. Local review can display source and ID text. The CLI and MCP receive a reduced discovery summary. |
| `save_artifact` | Typed project, adapter check, discovery, emissions, full log, ordered stream or explicitly interrupted stream only. No filename or directory argument. |

`src-tauri/src/obd.rs` grants one diagnostic operation ownership until its worker exits. Serial I/O runs off the UI thread. Closing an active window requests cancellation. Hardware configuration is checked before opening a port. The native desktop commands require a port fingerprint, the previous adapter identity for discovery and the previous discovery for any measurements, IDs or status. CLI v1 retains optional guards where documented. The desktop binds each operation to its scanned `portFingerprint` and sends the prior discovery for operations that depend on it. Rust checks OS metadata before opening the port and again before the first write. This catches some port reassignments. It does not authenticate the hardware. A newly appearing responder during a measurement or identifier request invalidates that transaction even if the selected responder also replied. The Rust channel and command response can arrive in either order. The client checks the complete sequence and terminal summary against the worker before publishing a finished log. Lost or conflicting evidence remains partial.

`src-tauri/src/export.rs` creates a new file atomically with respect to filename collisions, syncs it and compares bytes through the original handle. The selected parent is the OS Downloads directory or a trusted launch-time `WRAITH_EXPORT_DIR`. A failed write can leave a partial file and does not clear the unsaved warning. No global filesystem or shell plugin is exposed. Summaries, issue reports, manifests, definitions, plans and CSV use browser downloads. These requests have no verified-save guarantee. Personal paths never enter an exported log. Check exports before sharing connection metadata.

Diagnostic errors use structured `{code,message,details?}` including a failed command or responder choices when available. Reconnecting after a fault always repeats initialization. [CLI protocol v1](cli.md) describes the process envelopes. The standalone [MCP server](assistant.md) reads bounded startup snapshots and cannot enter the serial path. No GUI automation API or direct model connection is involved.

## Data and validation

Schema version 1 accepts only `synthetic-demo` projects. A project contains vehicle labels and 1–32 maps. Each map has explicit units, a category, two finite strictly increasing axes of 2–64 points, declared finite bounds, and a rectangular value matrix. Values use `values[yRow][xColumn]` and must lie within the declared bounds. Map IDs must be nonempty and unique.

The frontend validates for responsive feedback; Rust independently validates native requests. The Rust boundary is authoritative for native validation. Keep the two implementations aligned with shared acceptance/rejection fixtures as the format evolves. Project limits describe editor input, not safe engine operating limits.

Binary inspection accepts nonempty inputs up to 4 MiB. It does not determine an ECU family from a filename or file size, locate maps, calculate an ECU checksum, or produce a flashable image. Project JSON is not a firmware format and is not convertible into vehicle firmware in this release.

Backup manifests are a separate artifact, not calibration projects. Declared memory regions concatenate into the image in address order; gaps between addresses do not add padding to the file. `DumpAssembler` accepts only the exact next address and expected length, with no mutation on rejection. Finalization refuses incomplete coverage. Regions, timestamps and identities remain unauthenticated caller assertions; verification checks byte hashes and structural consistency. The current layer never selects an ECU layout or certifies a restore path. See [backup contracts](backup.md).

## Hardware boundary

The implemented diagnostic layer separates byte transport, ELM transactions, frame parsing, and logging. The session owns one serial handle, serializes requests, bounds responses/deadlines, requires source selection when multiple ECUs reply, and closes on lost framing. Only a private typed command allowlist can produce wire requests. Test transports and clocks exercise failures without hardware. Published examples and generated fixtures are not vehicle verification.

The original three-PID parser in `wraith-core/src/obd.rs` remains an independent payload-only utility for compatibility; the live backend exclusively uses the stricter `wraith-obd` parser. Neither turns diagnostic PIDs into a calibration image.

Future work:

- Add separately verified ECU-family procedures. An adapter supporting a bus does not imply it supports every programming operation on that bus.
- Treat a future J2534 driver as an external failure boundary; evaluate helper-process isolation and explicit 32/64-bit support before integrating vendor DLLs.
- Match definitions to measured hardware and firmware identity. Keep definition provenance separate from transport support.
- Require original-image retention, deterministic changes, region/checksum checks, read-back verification, and tested recovery before exposing programming.

The field viewer uses the same React review components without the native bridge. It reads selected files, verifies message structure and CRC locally and exports results. Incoming VPW bytes are retained as observations even when no definition applies. The practice write model only changes in-memory examples. See [diagnostic evidence](diagnostic-evidence.md).

The [OBD guide](obd.md) defines diagnostic timing, missing-data handling, stream completion, and hardware-test prerequisites. [Primary references](obd-references.md) document the implemented framing contract and its deliberately limited coverage.

See [compatibility](compatibility.md) for the staged Riviera work and the contributing guide in the source root for evidence and licensing.
