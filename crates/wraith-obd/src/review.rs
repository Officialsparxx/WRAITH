//! Offline consistency checks for WRAITH logs. The file's provenance is a
//! claim, not authentication. Parser/sequence checks can catch damaged data.
use crate::logging::{
    named_fields, required_nullable, LogEvent, LogIssue, LogStatus, ObservationStatus, SessionLog,
};
use crate::pid;
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const MAX_LOG_BYTES: usize = 12 * 1024 * 1024;
const MAX_TIMESTAMP: u64 = 9_007_199_254_740_991;

#[derive(Debug, Error)]
#[error("Invalid diagnostic log: {0}")]
pub struct ReviewError(pub String);

fn invalid(reason: impl Into<String>) -> ReviewError {
    ReviewError(reason.into())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelReport {
    pub pid: u8,
    pub name: String,
    pub unit: String,
    pub valid: u32,
    pub missing: u32,
    pub minimum: Option<f64>,
    pub maximum: Option<f64>,
    pub mean: Option<f64>,
    pub longest_gap_ms: Option<u64>,
    pub mean_interval_ms: Option<f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub schema_version: u32,
    pub provenance: String,
    pub status: LogStatus,
    pub complete: bool,
    /// Constrained enum only. Never forward the file's free-form error text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adapter_alert: Option<crate::protocol::AdapterAlert>,
    pub valid_observations: u32,
    pub missing_observations: u32,
    pub unsupported_pids: Vec<u8>,
    pub channels: Vec<ChannelReport>,
    pub coverage: Option<crate::coverage::Coverage>,
    pub warnings: Vec<String>,
    pub identity_verified: bool,
    pub tuning_validated: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reply {
    protocol_version: u32,
    #[serde(deserialize_with = "required_nullable")]
    id: Option<String>,
    ok: bool,
    #[serde(deserialize_with = "named_fields")]
    result: SessionLog,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Record {
    protocol_version: u32,
    #[serde(deserialize_with = "required_nullable")]
    id: Option<String>,
    #[serde(deserialize_with = "named_fields")]
    event: LogEvent,
}

fn record(text: &str) -> Result<Record, ReviewError> {
    if !text.trim_start().starts_with('{') {
        return Err(invalid("expected a JSON object per line"));
    }
    let e: Record = serde_json::from_str(text).map_err(|e| invalid(e.to_string()))?;
    if e.protocol_version != 1
        || e.id
            .as_ref()
            .is_some_and(|id| id.encode_utf16().count() > 128)
    {
        return Err(invalid("unexpected CLI protocol or correlation ID"));
    }
    Ok(e)
}

/// An interrupted capture can be preserved for investigation, but it cannot
/// be reopened as a finished log. Do not synthesize an end time or status.
pub fn validate_interrupted_stream(input: &str) -> Result<(), ReviewError> {
    if input.len() > MAX_LOG_BYTES {
        return Err(invalid("log exceeds 12 MiB"));
    }
    let mut lines = input.lines();
    let start = record(lines.next().ok_or_else(|| invalid("empty file"))?)?;
    let LogEvent::SessionStart(header) = start.event else {
        return Err(invalid("stream must start with session_start"));
    };
    header
        .config
        .validate()
        .map_err(|e| invalid(e.to_string()))?;
    if header.schema_version != 1
        || !header.connection.consistent()
        || !matches!(
            header.provenance.as_str(),
            "scripted-replay" | "vehicle-diagnostic"
        )
    {
        return Err(invalid("invalid stream header"));
    }
    for (index, line) in lines.enumerate() {
        let item = record(line)?;
        let LogEvent::Observation(obs) = item.event else {
            return Err(invalid("expected observations without a terminal record"));
        };
        if item.id != start.id || index >= 7200 || obs.seq as usize != index + 1 {
            return Err(invalid("invalid interrupted stream order"));
        }
    }
    Ok(())
}

/// Accept a single SessionLog, a successful CLI envelope, or one complete,
/// ordered WRAITH NDJSON stream. An interrupted stream has no trusted ending.
pub fn parse(input: &str) -> Result<SessionLog, ReviewError> {
    if input.len() > MAX_LOG_BYTES {
        return Err(invalid("log exceeds 12 MiB"));
    }
    let input = input.strip_prefix('\u{feff}').unwrap_or(input).trim();
    if !input.starts_with('{') {
        return Err(invalid("expected a WRAITH JSON object or NDJSON stream"));
    }
    if let Ok(log) = serde_json::from_str::<SessionLog>(input) {
        return Ok(log);
    }
    if let Ok(reply) = serde_json::from_str::<Reply>(input) {
        if reply.ok
            && reply.protocol_version == 1
            && reply
                .id
                .as_ref()
                .is_none_or(|id| id.encode_utf16().count() <= 128)
        {
            return Ok(reply.result);
        }
        return Err(invalid("expected a successful CLI log response"));
    }
    parse_stream(input)
}

/// Require an ordered stream including an explicit terminal record.
pub fn parse_stream(input: &str) -> Result<SessionLog, ReviewError> {
    if input.len() > MAX_LOG_BYTES {
        return Err(invalid("log exceeds 12 MiB"));
    }
    let mut lines = input.lines().filter(|s| !s.trim().is_empty());
    let first = lines.next().ok_or_else(|| invalid("empty file"))?;
    let start = record(first).map_err(|_| {
        invalid("expected a WRAITH log, successful CLI log response or session_start record")
    })?;
    let LogEvent::SessionStart(header) = start.event else {
        return Err(invalid("stream must start with session_start"));
    };
    let mut observations = Vec::new();
    let mut end = None;
    for line in lines {
        if end.is_some() {
            return Err(invalid("data after session_end"));
        }
        let record = record(line)?;
        if record.id != start.id {
            return Err(invalid("mixed stream correlation IDs"));
        }
        match record.event {
            LogEvent::SessionStart(_) => return Err(invalid("duplicate session_start")),
            LogEvent::Observation(obs) => {
                if observations.len() >= 7200 {
                    return Err(invalid("too many observations"));
                }
                observations.push(obs);
            }
            LogEvent::SessionEnd(summary) => end = Some(summary),
        }
    }
    let summary = end.ok_or_else(|| invalid("incomplete stream, missing session_end"))?;
    Ok(SessionLog {
        header,
        observations,
        summary,
    })
}

fn valid_issue(issue: &LogIssue) -> bool {
    (issue.adapter_alert.is_none() || issue.code == "adapter_status")
        && !issue.code.is_empty()
        && issue.code.len() <= 64
        && issue
            .code
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        && !issue.message.trim().is_empty()
        && issue.message.len() <= 4096
        && !issue.message.contains('\0')
}

pub fn review(log: &SessionLog) -> Result<Review, ReviewError> {
    let header = &log.header;
    let info = &header.connection;
    let config = &header.config;
    let summary = &log.summary;
    config.validate().map_err(|e| invalid(e.to_string()))?;
    let scripted = header.provenance == "scripted-replay";
    if header.schema_version != 1
        || (!scripted && header.provenance != "vehicle-diagnostic")
        || scripted != (info.port == "offline-replay")
        || !info.consistent()
        || header.started_at_unix_ms > MAX_TIMESTAMP
        || summary.ended_at_unix_ms > MAX_TIMESTAMP
        || summary.elapsed_ms > MAX_TIMESTAMP
        || header.notes.len() > 32
        || header.notes.iter().any(|n| n.len() > 4096)
    {
        return Err(invalid(
            "inconsistent schema, provenance, timing or connection metadata",
        ));
    }
    let (active, unsupported): (Vec<_>, Vec<_>) = config
        .pids
        .iter()
        .copied()
        .partition(|pid| info.supported_pids.contains(pid));
    if active.is_empty() || header.active_pids != active || header.unsupported_pids != unsupported {
        return Err(invalid(
            "active or unsupported PIDs differ from discovery and configuration",
        ));
    }
    let count = log.observations.len();
    let requested = config.cycles as usize * active.len();
    if count > requested
        || summary.observations as usize != count
        || summary.completed_cycles as usize != count / active.len()
        || summary.complete != (summary.status == LogStatus::Completed)
        || (summary.complete
            && (count != requested || summary.elapsed_ms >= config.max_duration_ms))
        || (summary.status == LogStatus::DurationLimit
            && summary.elapsed_ms < config.max_duration_ms)
        || (summary.status == LogStatus::Failed) != summary.issue.is_some()
        || summary.issue.as_ref().is_some_and(|issue| {
            !valid_issue(issue) || issue.code == "no_data" || count == requested
        })
    {
        return Err(invalid(
            "summary disagrees with the configured session or observation count",
        ));
    }
    let catalog = pid::catalog();
    let mut channels: Vec<_> = active
        .iter()
        .map(|&pid| {
            let def = catalog
                .iter()
                .find(|d| d.pid == pid)
                .expect("validated scalar PID");
            ChannelReport {
                pid,
                name: def.name.clone(),
                unit: def.unit.clone(),
                valid: 0,
                missing: 0,
                minimum: None,
                maximum: None,
                mean: None,
                longest_gap_ms: None,
                mean_interval_ms: None,
            }
        })
        .collect();
    let mut first_valid = vec![None; active.len()];
    let mut last_valid = first_valid.clone();
    let mut last_time = 0;
    let mut wall_time = header.started_at_unix_ms;
    let mut clock_changed = false;
    let mut missing = 0;
    for (i, obs) in log.observations.iter().enumerate() {
        let slot = i % active.len();
        let channel = &mut channels[slot];
        let bad = |why: &str| invalid(format!("observation {} {why}", i + 1));
        if obs.seq as usize != i + 1
            || obs.cycle as usize != i / active.len() + 1
            || obs.pid != channel.pid
            || obs.source != info.ecu_source
            || obs.name != channel.name
            || obs.unit != channel.unit
        {
            return Err(bad(
                "has incorrect order, cycle, source or channel metadata",
            ));
        }
        if obs.elapsed_ms < last_time
            || obs.elapsed_ms > summary.elapsed_ms
            || obs.poll_duration_ms > obs.elapsed_ms - last_time
            || obs
                .response_latency_ms
                .is_some_and(|t| t > obs.poll_duration_ms)
            || obs.received_at_unix_ms > MAX_TIMESTAMP
            || obs.requested_at_unix_ms > MAX_TIMESTAMP
        {
            return Err(bad("has impossible timing"));
        }
        clock_changed |= obs.requested_at_unix_ms < wall_time
            || obs.received_at_unix_ms < obs.requested_at_unix_ms;
        wall_time = obs.received_at_unix_ms;
        last_time = obs.elapsed_ms;
        match obs.status {
            ObservationStatus::NoData => {
                if obs.value.is_some()
                    || obs.raw_payload.is_some()
                    || obs.response_latency_ms.is_some()
                    || obs.issue.as_ref().map(|e| e.code.as_str()) != Some("no_data")
                    || obs.issue.as_ref().is_some_and(|issue| !valid_issue(issue))
                {
                    return Err(bad("contains inconsistent missing data"));
                }
                missing += 1;
                channel.missing += 1;
            }
            ObservationStatus::Ok => {
                let decoded = pid::decode(obs.pid, obs.raw_payload.as_deref().unwrap_or_default())
                    .map_err(|_| bad("has an invalid raw payload"))?;
                let value = decoded.value;
                if obs.value != Some(value)
                    || obs.issue.is_some()
                    || obs.response_latency_ms.is_none()
                {
                    return Err(bad("does not match its raw diagnostic data"));
                }
                channel.valid += 1;
                channel.minimum = Some(channel.minimum.map_or(value, |v| v.min(value)));
                channel.maximum = Some(channel.maximum.map_or(value, |v| v.max(value)));
                let prior = channel.mean.unwrap_or_default();
                channel.mean = Some(prior + (value - prior) / f64::from(channel.valid));
                if let Some(last) = last_valid[slot] {
                    let gap = obs.elapsed_ms - last;
                    channel.longest_gap_ms =
                        Some(channel.longest_gap_ms.unwrap_or_default().max(gap));
                }
                let first = *first_valid[slot].get_or_insert(obs.elapsed_ms);
                last_valid[slot] = Some(obs.elapsed_ms);
                if channel.valid > 1 {
                    channel.mean_interval_ms =
                        Some((obs.elapsed_ms - first) as f64 / f64::from(channel.valid - 1));
                }
            }
        }
    }
    if missing != summary.missing_observations {
        return Err(invalid("missing count disagrees with observations"));
    }
    let mut warnings = Vec::new();
    if scripted {
        warnings.push("Generated rehearsal. No vehicle measurements.".into());
    }
    if !summary.complete {
        warnings.push("Session ended early. Only the recorded samples are available.".into());
    }
    if missing != 0 {
        warnings.push("Missing replies are excluded from statistics.".into());
    }
    if !unsupported.is_empty() {
        warnings.push("Some requested channels were unavailable.".into());
    }
    if clock_changed || summary.ended_at_unix_ms < wall_time {
        warnings.push("The system clock moved backwards. Use elapsed time for comparisons.".into());
    }
    if count == missing as usize {
        warnings.push("No usable measurements were recorded.".into());
    }
    warnings.push("Sequential samples do not establish simultaneous conditions, knock or measured wideband lambda.".into());
    Ok(Review {
        schema_version: 1,
        provenance: header.provenance.clone(),
        status: summary.status,
        complete: summary.complete,
        adapter_alert: summary.issue.as_ref().and_then(|issue| issue.adapter_alert),
        valid_observations: summary.observations - missing,
        missing_observations: missing,
        unsupported_pids: unsupported,
        channels,
        coverage: crate::coverage::summarize(log),
        warnings,
        identity_verified: false,
        tuning_validated: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::ReplayRequest;
    use serde_json::json;
    use std::sync::atomic::AtomicBool;

    fn replay(scenario: &str) -> ReplayRequest {
        serde_json::from_value(json!({"scenario":scenario})).unwrap()
    }

    #[test]
    fn scripted_and_corrupt_sessions_keep_quality_and_provenance() {
        for scenario in ["vpw", "vpw-missing", "vpw-corrupt", "can"] {
            let log = replay(scenario).collect(&AtomicBool::new(false)).unwrap();
            let wrapped =
                json!({"protocolVersion":1,"id":"round-trip","ok":true,"result":log}).to_string();
            let report = review(&parse(&wrapped).unwrap()).unwrap();
            assert_eq!(report.provenance, "scripted-replay");
            assert!(!report.tuning_validated && !report.identity_verified);
            assert_eq!(report.complete, scenario != "vpw-corrupt");
            assert_eq!(report.missing_observations > 0, scenario == "vpw-missing");
            assert_eq!(report.channels[0].minimum, Some(740.));
            if scenario == "vpw" {
                assert_eq!(report.channels[0].maximum, Some(1030.));
                assert_eq!(report.channels[0].valid, 12);
            }
        }
    }

    #[test]
    fn recordings_require_named_fields_and_explicit_nulls() {
        let log = replay("vpw-missing")
            .collect(&AtomicBool::new(false))
            .unwrap();
        let document = json!(log);
        let absent = log
            .observations
            .iter()
            .position(|o| o.value.is_none())
            .unwrap();
        for key in ["cycles", "pids", "intervalMs", "maxDurationMs"] {
            let mut changed = document.clone();
            changed["header"]["config"]
                .as_object_mut()
                .unwrap()
                .remove(key);
            assert!(
                parse(&changed.to_string()).is_err(),
                "accepted missing {key}"
            );
        }
        for key in ["value", "responseLatencyMs", "rawPayload", "issue"] {
            let mut changed = document.clone();
            changed["observations"][absent]
                .as_object_mut()
                .unwrap()
                .remove(key);
            assert!(
                parse(&changed.to_string()).is_err(),
                "accepted missing {key}"
            );
        }
        let mut changed = document.clone();
        changed["summary"].as_object_mut().unwrap().remove("issue");
        assert!(parse(&changed.to_string()).is_err());
        let mut changed = document.clone();
        let issue = &document["observations"][absent]["issue"];
        changed["observations"][absent]["issue"] = json!([issue["code"], issue["message"]]);
        assert!(parse(&changed.to_string()).is_err());
        let positional = json!([log.header, log.observations, log.summary]);
        assert!(parse(&positional.to_string()).is_err());
        let mut changed = document.clone();
        changed["header"]["config"] = json!([
            log.header.config.pids,
            log.header.config.cycles,
            log.header.config.interval_ms,
            log.header.config.max_duration_ms
        ]);
        assert!(parse(&changed.to_string()).is_err());
        let mut broken = log.clone();
        broken.header.connection.adapter_identity = "ELM\r327".into();
        assert!(review(&broken).is_err());
        let mut broken = log;
        broken.summary.status = LogStatus::Failed;
        broken.summary.complete = false;
        broken.summary.issue = Some(LogIssue {
            code: "adapter_timeout".into(),
            message: "timed out".into(),
            adapter_alert: None,
        });
        assert!(review(&broken).is_err());
    }

    #[test]
    fn a_reset_preserves_the_valid_prefix_and_only_the_typed_alert_in_review() {
        let log = replay("vpw-reset")
            .collect(&AtomicBool::new(false))
            .unwrap();
        assert_eq!(log.observations.len(), 4);
        assert_eq!(log.summary.status, LogStatus::Failed);
        let mut saved = serde_json::to_value(log).unwrap();
        let issue = &mut saved["summary"]["issue"];
        assert_eq!(issue["adapterAlert"], "low_voltage_reset");
        assert_eq!(issue["code"], "adapter_status");
        issue["message"] = json!("PRIVATE");
        let log = parse(&saved.to_string()).unwrap();
        let report = serde_json::to_value(review(&log).unwrap()).unwrap();
        assert_eq!(report["adapterAlert"], "low_voltage_reset");
        assert!(!report.to_string().contains("PRIVATE"));
        saved["summary"]["issue"]["code"] = json!("checksum_mismatch");
        assert!(review(&parse(&saved.to_string()).unwrap()).is_err());
        saved["summary"]["issue"]["adapterAlert"] = json!("PRIVATE");
        assert!(parse(&saved.to_string()).is_err());
    }

    #[test]
    fn rejects_changed_identity_payload_sequence_and_counts() {
        let log = replay("vpw-missing")
            .collect(&AtomicBool::new(false))
            .unwrap();
        let mut broken = log.clone();
        broken.observations[0].value = Some(999.0);
        assert!(review(&broken).is_err());
        broken = log.clone();
        broken.header.provenance = "vehicle-diagnostic".into();
        assert!(review(&broken).is_err());
        broken = log.clone();
        broken.observations[2].value = Some(0.);
        assert!(review(&broken).is_err());
        broken = log.clone();
        broken.observations[0].source = "18".into();
        assert!(review(&broken).is_err());
        broken = log.clone();
        broken.observations.swap(2, 3);
        assert!(review(&broken).is_err());
        broken = log;
        broken.summary.completed_cycles -= 1;
        assert!(review(&broken).is_err());
    }

    #[test]
    fn ndjson_requires_an_ordered_complete_envelope_even_for_failed_sessions() {
        let mut lines = vec![];
        replay("vpw-corrupt")
            .stream(&AtomicBool::new(false), |event| {
                lines.push(json!({"protocolVersion":1,"id":"same","event":event}).to_string());
                Ok(())
            })
            .unwrap();
        let text = lines.join("\r\n");
        assert!(validate_interrupted_stream(&text).is_err());
        assert!(validate_interrupted_stream(&lines[..lines.len() - 1].join("\n")).is_ok());
        assert!(validate_interrupted_stream(&lines[1..2].join("\n")).is_err());
        assert_eq!(
            review(&parse(&text).unwrap()).unwrap().status,
            LogStatus::Failed
        );
        assert!(parse(&lines[..lines.len() - 1].join("\n"))
            .unwrap_err()
            .0
            .contains("missing session_end"));
        assert!(parse(&format!("{text}\n{text}")).is_err());
        lines[1] = lines[1].replace("same", "different");
        assert!(validate_interrupted_stream(&lines[..lines.len() - 1].join("\n")).is_err());
        assert!(parse(&lines.join("\n")).is_err());
    }
}
