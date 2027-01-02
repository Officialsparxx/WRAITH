//! Bounded, stateless JSON API for local tools and AI assistants.
//!
//! Explicit obd.* requests can open a named serial adapter and issue read-only
//! diagnostics. No command programs an ECU, executes a shell, or contacts a model.

#![forbid(unsafe_code)]

mod backup;
mod obd;
mod schema;

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::value::RawValue;
use serde_json::{json, Value};
use std::sync::atomic::AtomicBool;
use wraith_core::proposal::{self, CellChange, Proposal};
use wraith_core::{capability, demo, firmware, project::Project, session};

pub const PROTOCOL_VERSION: u32 = 1;
// A 4 MiB firmware image represented as decimal JSON bytes needs up to 16 MiB.
pub const MAX_REQUEST_BYTES: usize = 20 * 1024 * 1024;
pub use wraith_core::proposal::MAX_PATCH_CHANGES;
pub const COMMANDS: &[&str] = &[
    "schema",
    "capabilities",
    "project.create_demo",
    "project.validate",
    "maps.list",
    "map.get",
    "map.edit",
    "map.patch",
    "map.review_proposal",
    "firmware.inspect",
    "firmware.compare",
    "firmware.decode",
    "adapters.list",
    "telemetry.simulate",
    "session.plan",
    "obd.catalog",
    "obd.adapter",
    "obd.replay",
    "obd.review",
    "obd.vpw_check",
    "obd.link_monitor",
    "obd.vpw_detail",
    "obd.probe",
    "obd.calibration_ids",
    "obd.replay_ids",
    "obd.status",
    "obd.replay_status",
    "obd.review_status",
    "obd.review_discovery",
    "obd.read",
    "obd.log",
    "backup.manifest",
    "backup.verify",
    "backup.assemble",
    "firmware.read_plan",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    pub protocol_version: u32,
    pub id: Option<String>,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ApiError>,
}

#[derive(Debug, Serialize)]
pub struct ApiError {
    pub code: &'static str,
    pub message: String,
    /// Optional machine-readable context, e.g. `responders` for `ambiguous_ecu`.
    /// Boxed so the common error path stays small.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Box<Value>>,
}

impl ApiError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }

    fn with_details(mut self, details: Value) -> Self {
        self.details = Some(Box::new(details));
        self
    }
}

impl Response {
    fn success(id: Option<String>, result: Value) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION,
            id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(id: Option<String>, code: &'static str, message: impl Into<String>) -> Self {
        Self::from_error(id, ApiError::new(code, message))
    }

    fn from_error(id: Option<String>, error: ApiError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION,
            id,
            ok: false,
            result: None,
            error: Some(error),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request<'a> {
    protocol_version: u32,
    #[serde(default)]
    id: Option<String>,
    command: String,
    #[serde(borrow, default = "empty_object")]
    args: &'a RawValue,
}

fn empty_object<'a>() -> &'a RawValue {
    serde_json::from_str("{}").expect("literal empty object is valid JSON")
}

pub fn handle_request(bytes: &[u8]) -> Response {
    handle_request_with_cancel(bytes, &AtomicBool::new(false))
}

pub fn handle_request_with_cancel(bytes: &[u8], cancel: &AtomicBool) -> Response {
    let request = match parse_request(bytes) {
        Ok(request) => request,
        Err(response) => return response,
    };
    match dispatch(&request.command, request.args, cancel) {
        Ok(result) => Response::success(request.id, result),
        Err(error) => Response::from_error(request.id, error),
    }
}

fn parse_request(bytes: &[u8]) -> Result<Request<'_>, Response> {
    if bytes.len() > MAX_REQUEST_BYTES {
        return Err(Response::failure(
            None,
            "input_too_large",
            "Request exceeds the 20 MiB limit",
        ));
    }
    // Windows PowerShell 5.1 prefixes piped native input with a UTF-8 byte
    // order mark when $OutputEncoding is UTF-8. RFC 8259 section 8.1 permits a
    // parser to ignore it.
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    if bytes.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return Err(Response::failure(
            None,
            "invalid_request",
            "Expected a JSON object",
        ));
    }
    // Retain a slice of the original arguments. Deserializing a multi-megabyte
    // byte array through Value first can cost over 100 MiB and hide duplicate
    // command/port keys by silently accepting the last occurrence.
    let request: Request<'_> = match serde_json::from_slice(bytes) {
        Ok(value) => value,
        Err(error) => {
            #[derive(Deserialize)]
            struct Correlation {
                id: Option<String>,
            }
            let id = serde_json::from_slice::<Correlation>(bytes)
                .ok()
                .and_then(|c| c.id)
                .filter(|id| id.encode_utf16().count() <= 128);
            return Err(Response::failure(
                id,
                "invalid_request",
                format!("Invalid request JSON: {error}"),
            ));
        }
    };
    if request
        .id
        .as_ref()
        .is_some_and(|id| id.encode_utf16().count() > 128)
    {
        return Err(Response::failure(
            None,
            "invalid_request",
            "Request id must contain at most 128 UTF-16 code units",
        ));
    }
    if request.protocol_version != PROTOCOL_VERSION {
        return Err(Response::failure(
            request.id,
            "unsupported_protocol",
            "Only protocolVersion 1 is supported",
        ));
    }
    if !request.args.get().starts_with('{') {
        return Err(Response::failure(
            request.id,
            "invalid_args",
            "args must be an object",
        ));
    }
    Ok(request)
}

pub fn named_command(command: &str) -> Response {
    match dispatch(command, empty_object(), &AtomicBool::new(false)) {
        Ok(result) => Response::success(None, result),
        Err(error) => Response::from_error(None, error),
    }
}

/// Stream one bounded obd.log or obd.replay request as flushed NDJSON. Setup errors use the
/// standard response envelope; after session_start, session_end is mandatory
/// for a complete stream. A broken writer aborts polling immediately.
pub fn stream_request(
    bytes: &[u8],
    cancel: &AtomicBool,
    writer: &mut impl std::io::Write,
) -> std::io::Result<u8> {
    let request = match parse_request(bytes) {
        Ok(request) => request,
        Err(response) => {
            write_line(writer, &response)?;
            return Ok(1);
        }
    };
    let id = request.id;
    let mut output_error = None;
    let result = obd::stream(&request.command, request.args, cancel, |event| {
        if let Err(error) = write_line(
            writer,
            &json!({"protocolVersion": PROTOCOL_VERSION, "id": id, "event": event}),
        ) {
            let message = error.to_string();
            output_error = Some(error);
            return Err(message);
        }
        Ok(())
    });
    if let Some(error) = output_error {
        return Err(error);
    }
    match result {
        Ok(summary) if summary.complete => Ok(0),
        Ok(summary) if summary.status == wraith_obd::logging::LogStatus::Cancelled => Ok(130),
        Ok(_) => Ok(1),
        Err(error) => {
            let code = if error.code == "cancelled" { 130 } else { 1 };
            write_line(writer, &Response::from_error(id, error))?;
            Ok(code)
        }
    }
}

pub fn response_exit_code(response: &Response) -> u8 {
    if !response.ok {
        return if response
            .error
            .as_ref()
            .is_some_and(|e| e.code == "cancelled")
        {
            130
        } else {
            1
        };
    }
    if response
        .result
        .as_ref()
        .is_some_and(|r| r.get("matches") == Some(&Value::Bool(false)))
    {
        return 1;
    }
    match response.result.as_ref().and_then(|r| r.get("summary")) {
        Some(summary) if summary["status"] == "cancelled" => 130,
        Some(summary) if summary["complete"] != true => 1,
        _ => 0,
    }
}

pub fn write_line(writer: &mut impl std::io::Write, value: &impl Serialize) -> std::io::Result<()> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    writer.write_all(&bytes)?;
    writer.flush()
}

fn args<T: DeserializeOwned>(value: &RawValue) -> Result<T, ApiError> {
    serde_json::from_str(value.get())
        .map_err(|error| ApiError::new("invalid_args", error.to_string()))
}

fn output<T: Serialize>(value: T) -> Result<Value, ApiError> {
    serde_json::to_value(value).map_err(|error| ApiError::new("internal_error", error.to_string()))
}

fn checked_project(value: &RawValue) -> Result<Project, ApiError> {
    Project::from_json(value.get().as_bytes())
        .map_err(|error| ApiError::new("invalid_project", error.to_string()))
}

fn project_hash(project: &Project) -> Result<String, ApiError> {
    proposal::fingerprint(project).map_err(|e| ApiError::new("invalid_project", e.to_string()))
}
fn proposal_error(e: proposal::ProposalError) -> ApiError {
    ApiError::new(e.code(), e.to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmptyArgs {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectArgs {
    project: Box<RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MapArgs {
    project: Box<RawValue>,
    map_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EditArgs {
    project: Box<RawValue>,
    map_id: String,
    row: usize,
    col: usize,
    value: f64,
    expected_project_sha256: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PatchArgs {
    project: Box<RawValue>,
    map_id: String,
    #[serde(deserialize_with = "wraith_core::json::objects")]
    changes: Vec<CellChange>,
    expected_project_sha256: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewProposalArgs {
    project: Box<RawValue>,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FirmwareArgs {
    name: String,
    bytes: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TelemetryArgs {
    #[serde(default = "default_count")]
    count: usize,
    #[serde(default = "default_interval")]
    interval_ms: u32,
}

fn default_count() -> usize {
    60
}
fn default_interval() -> u32 {
    1000
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanArgs {
    mode: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadPlanArgs {
    target: String,
}

// Two full-size inputs fit inside one 20 MiB request as unseparated hex.
// Interpret bytes only, never a path, address or command.
fn decode_hex(text: &str) -> Result<Vec<u8>, ApiError> {
    let invalid = || {
        ApiError::new(
            "invalid_args",
            "Use unseparated hexadecimal byte pairs for each file (4 MiB maximum)",
        )
    };
    let (pairs, remainder) = text.as_bytes().as_chunks::<2>();
    if text.len() > firmware::MAX_FIRMWARE_BYTES * 2 || !remainder.is_empty() || !text.is_ascii() {
        return Err(invalid());
    }
    pairs
        .iter()
        .map(|&[high, low]| {
            let high = char::from(high).to_digit(16).ok_or_else(invalid)?;
            let low = char::from(low).to_digit(16).ok_or_else(invalid)?;
            Ok(((high << 4) | low) as u8)
        })
        .collect()
}

fn dispatch(command: &str, input: &RawValue, cancel: &AtomicBool) -> Result<Value, ApiError> {
    match command {
        "schema" => {
            let _: EmptyArgs = args(input)?;
            Ok(schema::describe())
        }
        "capabilities" => {
            let _: EmptyArgs = args(input)?;
            Ok(json!({
                "application": "WRAITH", "version": env!("CARGO_PKG_VERSION"),
                "protocolVersion": PROTOCOL_VERSION,
                "executionMode": "offline-and-explicit-read-only-diagnostics", "commands": COMMANDS,
                "hardware": capability::current(),
                "mcp": mcp_info(),
                "filesystemWrites": false, "modelProviderConnection": false,
                "limitations": ["Demonstration maps are synthetic; no vehicle calibration is identified or writable.", "Session plans are templates, not executed tests or tuning recommendations."]
            }))
        }
        "project.create_demo" => {
            let _: EmptyArgs = args(input)?;
            let project = demo::project();
            let hash = project_hash(&project)?;
            Ok(json!({"project": project, "projectSha256": hash}))
        }
        "project.validate" => {
            let input: ProjectArgs = args(input)?;
            let project = checked_project(&input.project)?;
            let summary = project
                .validate()
                .map_err(|error| ApiError::new("invalid_project", error.to_string()))?;
            Ok(
                json!({"valid": true, "mapCount": summary.map_count, "cellCount": summary.cell_count, "projectSha256": project_hash(&project)?}),
            )
        }
        "maps.list" => {
            let input: ProjectArgs = args(input)?;
            let project = checked_project(&input.project)?;
            let maps: Vec<_> = project.maps.iter().map(|map| json!({
                "id": map.id, "name": map.name, "category": map.category, "unit": map.unit,
                "rows": map.y_axis.values.len(), "cols": map.x_axis.values.len(), "min": map.min, "max": map.max,
            })).collect();
            Ok(json!({"projectSha256": project_hash(&project)?, "maps": maps}))
        }
        "map.get" => {
            let input: MapArgs = args(input)?;
            let project = checked_project(&input.project)?;
            let map = project
                .maps
                .iter()
                .find(|map| map.id == input.map_id)
                .ok_or_else(|| {
                    ApiError::new("map_not_found", "The project has no map with that ID")
                })?;
            Ok(json!({"projectSha256": project_hash(&project)?, "map": map}))
        }
        "map.edit" => edit_map(args(input)?),
        "map.patch" => patch_map(args(input)?),
        "map.review_proposal" => {
            let input: ReviewProposalArgs = args(input)?;
            let project = checked_project(&input.project)?;
            let proposal = Proposal::parse(&input.text)
                .and_then(|p| p.review(project))
                .map_err(proposal_error)?;
            output(proposal)
        }
        "firmware.compare" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields, rename_all = "camelCase")]
            struct Input {
                baseline_hex: String,
                candidate_hex: String,
            }
            let input: Input = args(input)?;
            let baseline = decode_hex(&input.baseline_hex)?;
            let candidate = decode_hex(&input.candidate_hex)?;
            output(
                firmware::compare(&baseline, &candidate)
                    .map_err(|e| ApiError::new("firmware_error", e.to_string()))?,
            )
        }
        "firmware.decode" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Input {
                #[serde(deserialize_with = "wraith_core::json::named")]
                definition: wraith_core::definition::TableDefinition,
                bytes: Vec<u8>,
            }
            let input: Input = args(input)?;
            output(
                wraith_core::definition::decode(input.definition, &input.bytes)
                    .map_err(|e| ApiError::new(e.code(), e.to_string()))?,
            )
        }
        "firmware.inspect" => {
            let input: FirmwareArgs = args(input)?;
            output(
                firmware::inspect(input.name, &input.bytes)
                    .map_err(|error| ApiError::new("firmware_error", error.to_string()))?,
            )
        }
        "adapters.list" => {
            let _: EmptyArgs = args(input)?;
            let adapters =
                wraith_adapters::list().map_err(|error| ApiError::new("adapter_error", error))?;
            Ok(json!({"adapters": adapters, "portsOpened": false, "compatibility": "unverified"}))
        }
        "telemetry.simulate" => simulated_telemetry(args(input)?),
        "obd.catalog"
        | "obd.adapter"
        | "obd.replay"
        | "obd.review"
        | "obd.vpw_check"
        | "obd.link_monitor"
        | "obd.vpw_detail"
        | "obd.probe"
        | "obd.read"
        | "obd.log"
        | "obd.status"
        | "obd.review_status"
        | "obd.review_discovery"
        | "obd.replay_status"
        | "obd.replay_ids"
        | "obd.calibration_ids" => obd::dispatch(command, input, cancel),
        "backup.manifest" | "backup.verify" | "backup.assemble" => backup::dispatch(command, input),
        "firmware.read_plan" => {
            let input: ReadPlanArgs = args(input)?;
            output(
                wraith_core::read_plan::plan(&input.target)
                    .map_err(|error| ApiError::new("unsupported_target", error.to_string()))?,
            )
        }
        "session.plan" => {
            let input: PlanArgs = args(input)?;
            output(
                session::plan(&input.mode)
                    .map_err(|error| ApiError::new("invalid_args", error.to_string()))?,
            )
        }
        _ => Err(ApiError::new(
            "unknown_command",
            "Unknown command; run 'wraith schema' to discover supported operations",
        )),
    }
}

fn edit_map(input: EditArgs) -> Result<Value, ApiError> {
    let (project, proposal) = proposal::propose(
        checked_project(&input.project)?,
        input.map_id,
        input.expected_project_sha256.as_deref(),
        vec![CellChange {
            row: input.row,
            col: input.col,
            value: input.value,
        }],
    )
    .map_err(proposal_error)?;
    let delta = &proposal.changes[0];
    Ok(json!({
        "project": project, "proposal": proposal,
        "originalProjectSha256": proposal.original_project_sha256,
        "projectSha256": proposal.project_sha256,
        "change": {"mapId": proposal.map_id, "row": delta.row, "col": delta.col, "previous": delta.previous, "value": delta.value},
        "provenance": proposal.provenance, "vehicleWritten": false
    }))
}

fn patch_map(input: PatchArgs) -> Result<Value, ApiError> {
    let (project, proposal) = proposal::propose(
        checked_project(&input.project)?,
        input.map_id,
        input.expected_project_sha256.as_deref(),
        input.changes,
    )
    .map_err(proposal_error)?;
    Ok(json!({
        "project": project, "proposal": proposal,
        "mapId": proposal.map_id,
        "originalProjectSha256": proposal.original_project_sha256,
        "projectSha256": proposal.project_sha256,
        "changes": proposal.changes,
        "provenance": proposal.provenance, "vehicleWritten": false
    }))
}

fn simulated_telemetry(input: TelemetryArgs) -> Result<Value, ApiError> {
    if !(1..=600).contains(&input.count) || !(100..=60_000).contains(&input.interval_ms) {
        return Err(ApiError::new(
            "invalid_args",
            "count must be 1–600 and intervalMs must be 100–60000",
        ));
    }
    let samples: Vec<_> = (0..input.count)
        .map(|index| {
            let offset_ms = index as u64 * u64::from(input.interval_ms);
            let t = offset_ms as f64 / 1000.0;
            let round = |n: f64| (n * 100.0).round() / 100.0;
            json!({
                "offsetMs": offset_ms,
                "rpm": round(1500.0 + 650.0 * (t / 8.0).sin()),
                "manifoldPressureKpa": round(45.0 + 15.0 * (t / 9.0).sin()),
                "throttlePercent": round(22.0 + 8.0 * (t / 8.0).sin()),
                "coolantCelsius": round(85.0 + 2.0 * (t / 30.0).sin()),
                "intakeAirCelsius": round(28.0 + 2.0 * (t / 20.0).sin()),
                "supplyVoltage": round(13.8 + 0.1 * (t / 5.0).sin()),
                "widebandLambda": null, "knockRetardDegrees": null
            })
        })
        .collect();
    Ok(json!({
        "schemaVersion": 1, "provenance": "synthetic-demo", "source": "simulator",
        "vehicleConnected": false, "intervalMs": input.interval_ms, "samples": samples,
        "missingChannels": ["widebandLambda", "knockRetardDegrees"],
        "limitations": ["Generated instantly; offsets are synthetic, not wall-clock timestamps.", "Null channels are unknown, never zero or proof of safe operation.", "These samples are not measurements or evidence for tuning a vehicle."]
    }))
}

fn mcp_info() -> Value {
    json!({
        "command": "wraith mcp",
        "transport": "stdio",
        "offlineOnly": true,
        "startupInputs": ["--demo-log or --log FILE", "--project FILE", "--status FILE", "--discovery FILE"],
        "deviceAccess": false, "filesystemWrites": false, "modelProviderConnection": false
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(command: &str, input: Value) -> Response {
        handle_request(
            &serde_json::to_vec(
                &json!({"protocolVersion": 1, "id": "test-1", "command": command, "args": input}),
            )
            .unwrap(),
        )
    }

    #[test]
    fn two_image_comparison_has_strict_bounded_hex_and_no_vehicle_effects() {
        let result = request(
            "firmware.compare",
            json!({"baselineHex":"00ff0102","candidateHex":"00FF00"}),
        )
        .result
        .unwrap();
        assert_eq!(result["changedBytes"], 1);
        assert_eq!(result["missingTailBytes"], 1);
        assert_eq!(result["writeSupported"], false);
        for text in ["1", "00 12", "0x23", "-1", "\u{00f8}", "feGG"] {
            assert_eq!(
                request(
                    "firmware.compare",
                    json!({"baselineHex":"00","candidateHex":text})
                )
                .error
                .unwrap()
                .code,
                "invalid_args"
            );
        }
    }

    #[test]
    fn project_and_patch_decoders_preserve_named_fields() {
        let project = wraith_core::demo::project();
        let original = serde_json::to_string(&project).unwrap();
        let duplicated = original.replacen('{', r#"{"name":"first","#, 1);
        let input = format!(
            r#"{{"protocolVersion":1,"command":"project.validate","args":{{"project":{duplicated}}}}}"#
        );
        let error = handle_request(input.as_bytes()).error.unwrap();
        assert_eq!(error.code, "invalid_project");
        assert!(error.message.contains("duplicate field"));
        let mut nested = json!(project);
        let vehicle = &project.vehicle;
        nested["vehicle"] = json!([vehicle.year, vehicle.make, vehicle.model, vehicle.engine]);
        assert_eq!(
            request("project.validate", json!({"project":nested}))
                .error
                .unwrap()
                .code,
            "invalid_project"
        );
        let args = json!({"project":project,"mapId":"ve-primary","changes":[[0,0,70.0]]});
        assert_eq!(
            request("map.patch", args).error.unwrap().code,
            "invalid_args"
        );
    }

    #[test]
    fn rejects_malformed_unknown_and_oversize_requests() {
        assert_eq!(handle_request(b"{").error.unwrap().code, "invalid_request");
        assert_eq!(
            request("ecu.flash", json!({})).error.unwrap().code,
            "unknown_command"
        );
        assert_eq!(
            handle_request(&vec![b' '; MAX_REQUEST_BYTES + 1])
                .error
                .unwrap()
                .code,
            "input_too_large"
        );
        let response = handle_request(
            br#"{"protocolVersion":2,"id":"version-test","command":"capabilities"}"#,
        );
        assert_eq!(response.id.as_deref(), Some("version-test"));
        assert_eq!(response.error.unwrap().code, "unsupported_protocol");
        assert_eq!(
            request("capabilities", json!({"shell": "anything"}))
                .error
                .unwrap()
                .code,
            "invalid_args"
        );
    }

    #[test]
    fn ambiguous_commands_and_ports_are_rejected_before_dispatch() {
        let duplicate = handle_request(
            br#"{"protocolVersion":1,"id":"bad","command":"obd.probe","command":"capabilities"}"#,
        );
        assert_eq!(duplicate.error.unwrap().code, "invalid_request");
        assert_eq!(duplicate.id.as_deref(), Some("bad"));
        let port = handle_request_with_cancel(br#"{"protocolVersion":1,"command":"obd.adapter","args":{"connection":{"port":"a","port":"b"}}}"#, &AtomicBool::new(true));
        assert_eq!(port.error.unwrap().code, "invalid_args");
        let positional = handle_request(br#"[1,null,"capabilities",{}]"#);
        assert_eq!(positional.error.unwrap().code, "invalid_request");
        for input in [
            json!({"connection":["MOCK"]}),
            json!({"connection":{"port":"MOCK"},"config":[[12],1,1000,5000]}),
        ] {
            let body =
                serde_json::to_vec(&json!({"protocolVersion":1,"command":"obd.log","args":input}))
                    .unwrap();
            let reply = handle_request_with_cancel(&body, &AtomicBool::new(true));
            assert_eq!(reply.error.unwrap().code, "invalid_args");
        }
        for connection in [
            json!({"port":"MOCK"}),
            json!({"port":"MOCK","ecuSource":"7E8"}),
            json!({"port":"MOCK","protocol":"auto","ecuSource":"10"}),
        ] {
            let body=serde_json::to_vec(&json!({"protocolVersion":1,"command":"obd.calibration_ids","args":{"connection":connection}})).unwrap();
            let reply = handle_request_with_cancel(&body, &AtomicBool::new(true));
            assert_eq!(reply.error.unwrap().code, "invalid_connection_config");
        }
        let offline = request("obd.replay", json!({"connection":{"port":"not-allowed"}}));
        assert_eq!(offline.error.unwrap().code, "invalid_args");
    }

    #[test]
    fn accepts_one_leading_utf8_byte_order_mark_from_windows_pipes() {
        let body = br#"{"protocolVersion":1,"id":"bom","command":"capabilities"}"#;
        let response = handle_request(&[b"\xEF\xBB\xBF".as_slice(), body].concat());
        assert!(response.ok, "{:?}", response.error);
        assert_eq!(response.id.as_deref(), Some("bom"));
        let doubled = handle_request(&[b"\xEF\xBB\xBF\xEF\xBB\xBF".as_slice(), body].concat());
        assert_eq!(doubled.error.unwrap().code, "invalid_request");
    }

    #[test]
    fn diagnostic_arguments_are_validated_without_opening_a_port() {
        for (command, input, code) in [
            (
                "obd.probe",
                json!({"connection": {"port": ""}}),
                "invalid_connection_config",
            ),
            (
                "obd.probe",
                json!({"connection": {"port": "MOCK", "rawCommand": "04"}}),
                "invalid_args",
            ),
            (
                "obd.read",
                json!({"connection": {"port": "MOCK"}, "pids": [12,12]}),
                "invalid_log_config",
            ),
            (
                "obd.log",
                json!({"connection": {"port": "MOCK"}, "config": {"cycles": 0}}),
                "invalid_log_config",
            ),
            (
                "obd.read",
                json!({"connection": {"port": "MOCK"}, "pids": [255]}),
                "invalid_log_config",
            ),
        ] {
            let response = request(command, input);
            assert!(!response.ok);
            assert_eq!(response.error.unwrap().code, code);
        }
        let cancelled = handle_request_with_cancel(
            br#"{"protocolVersion":1,"command":"obd.probe","args":{"connection":{"port":"MOCK"}}}"#,
            &AtomicBool::new(true),
        );
        assert_eq!(response_exit_code(&cancelled), 130);
        assert_eq!(cancelled.error.unwrap().code, "cancelled");
        let catalog = request("obd.catalog", json!({})).result.unwrap();
        assert_eq!(
            catalog
                .as_array()
                .unwrap()
                .iter()
                .filter(|item| item["unit"] != "bitmap")
                .count(),
            75
        );
    }

    #[test]
    fn streaming_errors_keep_correlation_and_never_dispatch_other_commands() {
        let mut writer = Vec::new();
        let code = stream_request(
            br#"{"protocolVersion":1,"id":"no-port","command":"obd.probe","args":{"connection":{"port":"MOCK"}}}"#,
            &AtomicBool::new(false), &mut writer,
        ).unwrap();
        assert_eq!(code, 1);
        let reply: Value = serde_json::from_slice(&writer).unwrap();
        assert_eq!(reply["id"], "no-port");
        assert_eq!(reply["error"]["code"], "invalid_stream_command");
        for (status, complete, code) in [
            ("completed", true, 0),
            ("failed", false, 1),
            ("duration_limit", false, 1),
            ("cancelled", false, 130),
        ] {
            let response = Response::success(
                None,
                json!({"summary": {"status": status, "complete": complete}}),
            );
            assert_eq!(response_exit_code(&response), code);
        }
    }

    #[test]
    fn edit_preserves_other_cells_and_reports_revision_hashes() {
        let project = demo::project();
        let before = project_hash(&project).unwrap();
        let response = request(
            "map.edit",
            json!({"project": project, "mapId": "ve-primary", "row": 1, "col": 2, "value": 75.5, "expectedProjectSha256": before}),
        );
        assert!(response.ok);
        let result = response.result.unwrap();
        let edited: Project = serde_json::from_value(result["project"].clone()).unwrap();
        assert_eq!(edited.maps[0].values[1][2], 75.5);
        assert_eq!(edited.maps[0].values[0][0], project.maps[0].values[0][0]);
        assert_eq!(edited.maps[1].values, project.maps[1].values);
        assert_eq!(result["originalProjectSha256"], before);
        assert_ne!(result["projectSha256"], before);
        assert_eq!(result["vehicleWritten"], false);
    }

    #[test]
    fn rejects_stale_edits_and_invalid_cells_without_returning_a_project() {
        let base = json!({"project": demo::project(), "mapId": "ve-primary", "row": 0, "col": 0, "value": 50.0});
        for (field, value, code) in [
            ("row", json!(64), "invalid_cell"),
            ("col", json!(-1), "invalid_args"),
            ("value", json!(151.0), "invalid_cell"),
            ("mapId", json!("missing"), "map_not_found"),
            ("expectedProjectSha256", json!("0".repeat(64)), "conflict"),
        ] {
            let mut input = base.clone();
            input[field] = value;
            let response = request("map.edit", input);
            assert!(!response.ok);
            assert!(response.result.is_none());
            assert_eq!(response.error.unwrap().code, code);
        }
    }

    #[test]
    fn patch_applies_all_cells_and_is_independent_of_change_order() {
        let project = demo::project();
        let before = project_hash(&project).unwrap();
        let changes = json!([
            {"row": 0, "col": 0, "value": 65.5},
            {"row": 7, "col": 11, "value": 80.25}
        ]);
        let result = request(
            "map.patch",
            json!({"project": project, "mapId": "ve-primary", "changes": changes, "expectedProjectSha256": before}),
        ).result.unwrap();
        let edited: Project = serde_json::from_value(result["project"].clone()).unwrap();
        assert_eq!(edited.maps[0].values[0][0], 65.5);
        assert_eq!(edited.maps[0].values[7][11], 80.25);
        assert_eq!(edited.maps[0].values[0][1], project.maps[0].values[0][1]);
        assert_eq!(edited.maps[1].values, project.maps[1].values);
        assert_eq!(
            result["changes"][0]["previous"],
            project.maps[0].values[0][0]
        );
        assert_eq!(
            result["changes"][1]["previous"],
            project.maps[0].values[7][11]
        );
        assert_eq!(result["originalProjectSha256"], before);
        assert_ne!(result["projectSha256"], before);
        assert_eq!(result["mapId"], "ve-primary");
        assert_eq!(result["vehicleWritten"], false);
        let mut reverse = changes.as_array().unwrap().clone();
        reverse.reverse();
        let reversed = request(
            "map.patch",
            json!({"project": project, "mapId": "ve-primary", "changes": reverse}),
        )
        .result
        .unwrap();
        assert_eq!(reversed["projectSha256"], result["projectSha256"]);
        assert_eq!(reversed["project"], result["project"]);
    }

    #[test]
    fn patch_invalid_last_change_returns_no_partial_project() {
        let project = demo::project();
        let before = project_hash(&project).unwrap();
        for last in [
            json!({"row": 7, "col": 12, "value": 75.0}),
            json!({"row": 7, "col": 11, "value": 151.0}),
        ] {
            let response = request(
                "map.patch",
                json!({
                    "project": project, "mapId": "ve-primary", "expectedProjectSha256": before,
                    "changes": [{"row": 0, "col": 0, "value": 65.5}, last]
                }),
            );
            assert!(!response.ok);
            assert!(response.result.is_none());
            assert_eq!(response.error.unwrap().code, "invalid_cell");
        }
        let validated = request("project.validate", json!({"project": project}))
            .result
            .unwrap();
        assert_eq!(validated["projectSha256"], before);
    }

    #[test]
    fn patch_rejects_duplicate_coordinates_stale_hash_and_invalid_size() {
        let base = json!({"project": demo::project(), "mapId": "ve-primary", "changes": [{"row": 0, "col": 0, "value": 50.0}]});
        let duplicate = json!([
            {"row": 0, "col": 0, "value": 50.0},
            {"row": 0, "col": 0, "value": 51.0}
        ]);
        for (field, value, code) in [
            ("changes", duplicate, "invalid_args"),
            ("changes", json!([]), "invalid_args"),
            (
                "changes",
                json!(vec![
                    json!({"row": 0, "col": 0, "value": 50.0});
                    MAX_PATCH_CHANGES + 1
                ]),
                "invalid_args",
            ),
            ("expectedProjectSha256", json!("0".repeat(64)), "conflict"),
            ("mapId", json!("missing"), "map_not_found"),
        ] {
            let mut input = base.clone();
            input[field] = value;
            let response = request("map.patch", input);
            assert!(!response.ok);
            assert!(response.result.is_none());
            assert_eq!(response.error.unwrap().code, code);
        }
    }

    #[test]
    fn rejects_real_vehicle_provenance_and_bounded_simulation() {
        let mut project = demo::project();
        project.provenance = "stock-ecu".into();
        assert_eq!(
            request("project.validate", json!({"project": project}))
                .error
                .unwrap()
                .code,
            "invalid_project"
        );
        assert_eq!(
            request("telemetry.simulate", json!({"count": 601}))
                .error
                .unwrap()
                .code,
            "invalid_args"
        );
        let result = request("telemetry.simulate", json!({"count": 3, "intervalMs": 200}))
            .result
            .unwrap();
        assert_eq!(result["samples"].as_array().unwrap().len(), 3);
        assert_eq!(result["samples"][2]["offsetMs"], 400);
        assert!(result["samples"][0]["knockRetardDegrees"].is_null());
        assert_eq!(result["vehicleConnected"], false);
    }

    #[test]
    fn fingerprints_exact_binary_bytes_without_path_access() {
        let result = request(
            "firmware.inspect",
            json!({"name": "../test.bin", "bytes": [97, 98, 99]}),
        )
        .result
        .unwrap();
        assert_eq!(
            result["sha256"],
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(result["writeSupported"], false);
        assert_eq!(
            request("firmware.inspect", json!({"name": "bad", "bytes": [256]}))
                .error
                .unwrap()
                .code,
            "invalid_args"
        );
    }
}
