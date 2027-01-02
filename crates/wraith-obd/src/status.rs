//! One-shot emissions evidence for the selected module. The status word is
//! not a scalar measurement. SAE J1979 APR2002 §5.3 and tables B2/B3, with
//! the compression-ignition monitor layout in SAE J1979 MAY2007 appendix B.
//! See docs/obd-references.md. Never infer a clean bill of health, the state
//! of the physical lamp, all-vehicle readiness, or a repair from this reply.
use crate::logging::{named_fields, required_nullable};
use crate::{
    elm::{ConnectionInfo, ObdError},
    protocol::{self, ParseError, Protocol},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Monitor {
    pub name: String,
    pub complete: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CodeStatus {
    ZeroReported,
    CountOnly,
    Complete,
    NoReply,
    CountMismatch,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EmissionStatus {
    pub schema_version: u8,
    pub artifact_type: String,
    pub provenance: String,
    pub started_at_unix_ms: u64,
    #[serde(deserialize_with = "named_fields")]
    pub connection: ConnectionInfo,
    pub requests: Vec<String>,
    pub raw_status_payload: Vec<u8>,
    /// Selected-source service 03 application payloads, without adapter
    /// framing. An absent list can be distinguished via requests/codeStatus.
    pub raw_code_payloads: Vec<Vec<u8>>,
    pub mil_commanded_on: bool,
    pub confirmed_count: u8,
    pub code_status: CodeStatus,
    /// Absent for CAN, inconsistent counts and missing replies. The empty
    /// array is reserved for an explicit zero count from the selected ECU.
    #[serde(deserialize_with = "required_nullable")]
    pub confirmed_codes: Option<Vec<String>>,
    pub monitor_layout: String,
    #[serde(deserialize_with = "monitor_list")]
    pub supported_monitors: Vec<Monitor>,
    pub notes: Vec<String>,
    pub codes_cleared: bool,
    pub identity_verified: bool,
}

#[derive(Debug, Clone, Copy)]
pub(crate) enum Query {
    Monitors,
    Confirmed,
}

const CONTINUOUS: [&str; 3] = ["Misfire", "Fuel system", "Comprehensive components"];
const SPARK: [&str; 8] = [
    "Catalyst",
    "Heated catalyst",
    "Evaporative system",
    "Secondary air",
    "A/C refrigerant (legacy)",
    "Oxygen sensor",
    "Oxygen sensor heater",
    "EGR / VVT",
];
const COMPRESSION: [&str; 8] = [
    "NMHC catalyst",
    "NOx aftertreatment",
    "",
    "Boost pressure",
    "",
    "Exhaust gas sensor",
    "Particulate filter",
    "EGR / VVT",
];

fn monitors(b: u8, c: u8, d: u8) -> Vec<Monitor> {
    let mut result = Vec::new();
    let mut add = |names: &[&'static str], supported: u8, incomplete: u8| {
        for (i, &name) in names.iter().enumerate() {
            if !name.is_empty() && supported & (1 << i) != 0 {
                result.push(Monitor {
                    name: name.into(),
                    complete: incomplete & (1 << i) == 0,
                });
            }
        }
    };
    add(&CONTINUOUS, b, b >> 4);
    add(if b & 8 == 0 { &SPARK } else { &COMPRESSION }, c, d);
    result
}

fn malformed(reason: &str) -> ObdError {
    ParseError::Malformed(reason.to_owned()).into()
}

fn code(raw: u16) -> String {
    let family = ['P', 'C', 'B', 'U'][usize::from(raw >> 14)];
    format!("{family}{:04X}", raw & 0x3fff)
}

#[derive(Default)]
pub(crate) struct Codes {
    payloads: Vec<Vec<u8>>,
    reported: Vec<String>,
    seen: BTreeSet<u16>,
    padded: bool,
}

impl Codes {
    fn append(&mut self, payload: &[u8]) -> Result<(), ObdError> {
        self.append_codes(payload, 3)
    }

    pub(crate) fn append_pending(&mut self, payload: &[u8]) -> Result<(), ObdError> {
        self.append_codes(payload, 7)
    }

    fn append_codes(&mut self, payload: &[u8], service: u8) -> Result<(), ObdError> {
        if let [0x7F, request, reason] = payload {
            if *request != service {
                return Err(malformed("Negative response to a different service"));
            }
            return Err(ParseError::NegativeResponse {
                service,
                code: *reason,
            }
            .into());
        }
        if payload.first() != Some(&(0x40 + service)) || payload.len() != 7 {
            return Err(malformed(
                "Expected a matching VPW response with three code slots",
            ));
        }
        if self.padded {
            return Err(malformed(
                "Additional VPW frame after the final padded code slot",
            ));
        }
        if self.payloads.len() >= 43 {
            return Err(malformed("Too many VPW code frames"));
        }
        self.payloads.push(payload.to_vec());
        for &pair in payload[1..].as_chunks::<2>().0 {
            let raw = u16::from_be_bytes(pair);
            if raw == 0 {
                self.padded = true;
            } else if self.padded || !self.seen.insert(raw) || self.reported.len() >= 127 {
                return Err(malformed("Repeated, misplaced or excess diagnostic code"));
            } else {
                self.reported.push(code(raw));
            }
        }
        Ok(())
    }
}

/// VPW is broadcast. Validate every line but keep each module's sequence
/// independent. A missing response from the chosen ECU is never a zero count.
fn vpw_codes(text: &str, info: &ConnectionInfo) -> Result<Codes, ObdError> {
    let mut replies: BTreeMap<String, Codes> = BTreeMap::new();
    let lines = match protocol::response_lines(text, "03") {
        Err(ParseError::NoData) => return Ok(Codes::default()),
        other => other?,
    };
    for line in lines {
        let tokens: Vec<_> = line.split_ascii_whitespace().collect();
        let frame = protocol::vpw_frame(&tokens)?;
        if !info.responders.contains(&frame.source) {
            return Err(ObdError::DiscoveryChanged);
        }
        replies
            .entry(frame.source)
            .or_default()
            .append(&frame.payload)?;
    }
    Ok(replies.remove(&info.ecu_source).unwrap_or_default())
}

pub(crate) fn collect(
    info: ConnectionInfo,
    started_at_unix_ms: u64,
    replay: bool,
    mut request: impl FnMut(Query) -> Result<String, ObdError>,
) -> Result<EmissionStatus, ObdError> {
    if !info.supported_pids.contains(&1) {
        return Err(ObdError::UnsupportedPid(1));
    }
    let raw = request(Query::Monitors)?;
    let mut replies = protocol::parse_response(info.protocol, &raw, 1)
        .map_err(|e| ObdError::from(e).at("0101"))?;
    if replies.iter().any(|r| !info.responders.contains(&r.source)) {
        return Err(ObdError::DiscoveryChanged.at("0101"));
    }
    let payload = replies
        .drain(..)
        .find(|r| r.source == info.ecu_source)
        .ok_or_else(|| ObdError::EcuNotFound(info.ecu_source.clone()).at("0101"))?
        .payload;
    derive_status(info, started_at_unix_ms, replay, payload, |connection| {
        let response = request(Query::Confirmed)?;
        vpw_codes(&response, connection).map_err(|e| e.at("03"))
    })
}

fn derive_status(
    info: ConnectionInfo,
    started_at_unix_ms: u64,
    replay: bool,
    payload: Vec<u8>,
    load_codes: impl FnOnce(&ConnectionInfo) -> Result<Codes, ObdError>,
) -> Result<EmissionStatus, ObdError> {
    let [0x41, 0x01, a, b, c, d] = payload[..] else {
        return Err(malformed("Expected a four-byte monitor status word").at("0101"));
    };
    let count = a & 0x7f;
    let mut result=EmissionStatus{
        schema_version:1,artifact_type:"wraith-emission-status".into(),
        provenance:if replay {"scripted-replay".into()} else {"vehicle-diagnostic".into()},
        started_at_unix_ms,connection:info,requests:vec!["0101".into()],
        raw_status_payload:payload,raw_code_payloads:vec![],mil_commanded_on:a & 0x80!=0,confirmed_count:count,
        code_status:CodeStatus::CountOnly, confirmed_codes:None,
        monitor_layout:if b & 8==0 {"spark".into()} else {"compression".into()},
        supported_monitors:monitors(b,c,d),
        notes:vec![
            "These are the selected module’s emission-related results only. Pending and permanent codes are outside this check.".into(),
            "The physical lamp may light during the key-on bulb test even when the ECU reports it off.".into(),
            "Monitor completion since codes were last cleared does not establish inspection eligibility, mechanical health or tuning safety.".into(),
        ],
        codes_cleared:false,identity_verified:false,
    };
    if replay {
        result
            .notes
            .insert(0, "Scripted rehearsal only. No vehicle was queried.".into());
    }
    if b & 0x80 != 0 || (b & 8 != 0 && (c | d) & 0x14 != 0) {
        result.notes.push("Unrecognized monitor bits were excluded. Check the applicable standard for this controller.".into());
    }
    if b & 8 == 0 && c & 0x10 != 0 {
        result.notes.push("The legacy A/C bit is reserved in later standards. Confirm the applicable edition before using that entry.".into());
    }
    if count == 0 {
        result.code_status = CodeStatus::ZeroReported;
        result.confirmed_codes = Some(vec![]);
    } else if result.connection.protocol != Protocol::J1850Vpw {
        result.notes.push("Reading the list of confirmed codes is supported only on J1850 VPW. This ECU supplied a count.".into());
    } else {
        result.requests.push("03".into());
        let codes = load_codes(&result.connection)?;
        result.raw_code_payloads = codes.payloads;
        match codes.reported {
            _ if result.raw_code_payloads.is_empty() => {
                result.code_status = CodeStatus::NoReply;
                result.notes.push("The selected ECU did not return the code list. Keep the reported count and check again.".into());
            }
            codes if codes.len() != usize::from(count) => {
                result.code_status = CodeStatus::CountMismatch;
                result.notes.push("The number of received codes differs from the preceding count. The list was withheld. Save this result and repeat discovery.".into());
            }
            codes => {
                result.code_status = CodeStatus::Complete;
                result.confirmed_codes = Some(codes);
            }
        }
    }
    Ok(result)
}

pub const MAX_STATUS_BYTES: usize = 64 * 1024;
const INVALID: &str =
    "Invalid WRAITH emissions status. Check the file, payloads, count and source.";

fn monitor_list<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Vec<Monitor>, D::Error> {
    #[derive(Deserialize)]
    struct Item(#[serde(deserialize_with = "named_fields")] Monitor);
    Vec::<Item>::deserialize(input).map(|list| list.into_iter().map(|entry| entry.0).collect())
}

#[derive(Deserialize)]
struct Saved(#[serde(deserialize_with = "named_fields")] EmissionStatus);
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reply {
    protocol_version: u32,
    #[serde(deserialize_with = "required_nullable")]
    id: Option<String>,
    ok: bool,
    result: Saved,
}

/// Recompute every derived field from the saved application payloads.
/// The saved source, port and time are unauthenticated user assertions.
pub fn parse(text: &str) -> Result<EmissionStatus, &'static str> {
    if text.len() > MAX_STATUS_BYTES {
        return Err("Emissions status exceeds 64 KiB");
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text).trim_start();
    if !text.starts_with('{') {
        return Err(INVALID);
    }
    let Saved(saved) = match serde_json::from_str::<Saved>(text) {
        Ok(value) => value,
        Err(_) => {
            let r: Reply = serde_json::from_str(text).map_err(|_| INVALID)?;
            if r.protocol_version != 1 || !r.ok || r.id.is_some_and(|id| id.len() > 1024) {
                return Err(INVALID);
            }
            r.result
        }
    };
    validate(saved)
}

pub(crate) fn validate(saved: EmissionStatus) -> Result<EmissionStatus, &'static str> {
    let info = &saved.connection;
    let scripted = saved.provenance == "scripted-replay";
    if !info.consistent()
        || !info.supported_pids.contains(&1)
        || scripted != (info.port == "offline-replay")
        || saved.started_at_unix_ms > 9_007_199_254_740_991
        || saved.raw_code_payloads.len() > 43
    {
        return Err(INVALID);
    }
    let recalculated = derive_status(
        info.clone(),
        saved.started_at_unix_ms,
        scripted,
        saved.raw_status_payload.clone(),
        |_| {
            let mut list = Codes::default();
            for payload in &saved.raw_code_payloads {
                list.append(payload)?;
            }
            Ok(list)
        },
    )
    .map_err(|_| INVALID)?;
    if recalculated != saved {
        return Err(INVALID);
    }
    Ok(recalculated)
}

/// The sharing contract intentionally excludes identifiers, absolute times
/// and raw payloads. No original strings from the selected file are echoed.
pub fn review(status: &EmissionStatus) -> serde_json::Value {
    serde_json::json!({
        "schemaVersion":1,"provenance":status.provenance,"protocol":status.connection.protocol,
        "milCommandedOn":status.mil_commanded_on,"confirmedCount":status.confirmed_count,
        "codeStatus":status.code_status,"confirmedCodes":status.confirmed_codes,
        "supportedMonitors":status.supported_monitors,"monitorLayout":status.monitor_layout,
        "notes":status.notes,"codesCleared":false,"identityVerified":false,"tuningValidated":false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::StatusDemo;
    use std::sync::atomic::AtomicBool;

    fn info() -> ConnectionInfo {
        ConnectionInfo {
            port: "offline-replay".into(),
            baud_rate: 38400,
            protocol: Protocol::J1850Vpw,
            adapter_identity: "Test adapter".into(),
            ecu_source: "10".into(),
            responders: vec!["10".into(), "18".into()],
            supported_pids: vec![1],
            raw_support_payloads: Vec::new(),
            hardware_verified: false,
        }
    }

    fn frame(source: u8, data: &[u8]) -> String {
        let mut bytes = vec![0x48, 0x6b, source];
        bytes.extend_from_slice(data);
        bytes.push(protocol::j1850_crc(&bytes));
        bytes
            .iter()
            .map(|x| format!("{x:02X}"))
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn fixture(status: u8, confirmed: &str) -> Result<EmissionStatus, ObdError> {
        collect(info(), 123, true, |query| {
            Ok(match query {
                Query::Monitors => frame(0x10, &[0x41, 1, status, 7, 0x65, 4]),
                Query::Confirmed => confirmed.into(),
            })
        })
    }

    #[test]
    fn scripted_results_exercise_real_discovery_and_separate_count_from_codes() {
        let cancel = AtomicBool::new(false);
        for (scenario, expected) in [
            (StatusDemo::VpwZero, CodeStatus::ZeroReported),
            (StatusDemo::VpwCodes, CodeStatus::Complete),
            (StatusDemo::VpwMissing, CodeStatus::NoReply),
            (StatusDemo::Can, CodeStatus::CountOnly),
        ] {
            let result = scenario.run(&cancel).unwrap();
            assert_eq!(result.code_status, expected);
            assert_eq!(result.provenance, "scripted-replay");
            assert!(!result.codes_cleared && !result.identity_verified);
            assert_eq!(
                result.confirmed_count,
                if scenario == StatusDemo::VpwZero {
                    0
                } else {
                    2
                }
            );
            assert_eq!(result.mil_commanded_on, scenario != StatusDemo::VpwZero);
            assert_eq!(
                result.requests,
                if matches!(scenario, StatusDemo::VpwCodes | StatusDemo::VpwMissing) {
                    vec!["0101", "03"]
                } else {
                    vec!["0101"]
                }
            );
            match scenario {
                StatusDemo::VpwZero => assert!(result.confirmed_codes.unwrap().is_empty()),
                StatusDemo::VpwCodes => {
                    assert_eq!(result.confirmed_codes.unwrap(), ["P0133", "P0443"])
                }
                _ => assert!(result.confirmed_codes.is_none()),
            }
            assert_eq!(result.supported_monitors.len(), 7);
            let incomplete: Vec<_> = result
                .supported_monitors
                .iter()
                .filter(|m| !m.complete)
                .map(|m| m.name.as_str())
                .collect();
            assert_eq!(incomplete, ["Evaporative system"]);
        }
    }

    #[test]
    fn rechecks_saved_payloads_before_sharing_a_bounded_review() {
        for scenario in [
            StatusDemo::Can,
            StatusDemo::VpwZero,
            StatusDemo::VpwMissing,
            StatusDemo::VpwCodes,
        ] {
            let original = scenario.run(&AtomicBool::new(false)).unwrap();
            let doc = serde_json::to_value(&original).unwrap();
            assert_eq!(parse(&doc.to_string()).unwrap(), original);
            let reply =
                serde_json::json!({"protocolVersion":1,"id":"example","ok":true,"result":doc});
            assert_eq!(parse(&reply.to_string()).unwrap(), original);
            let compact = review(&original);
            assert!(compact.get("connection").is_none());
            assert!(compact.get("rawCodePayloads").is_none());
            for key in [
                "confirmedCodes",
                "rawStatusPayload",
                "codeStatus",
                "notes",
                "identityVerified",
            ] {
                let mut malformed = doc.clone();
                malformed.as_object_mut().unwrap().remove(key);
                assert!(parse(&malformed.to_string()).is_err());
            }
            let mut malformed = doc.clone();
            malformed["rawStatusPayload"][2] = serde_json::json!(7);
            assert!(parse(&malformed.to_string()).is_err());
            if scenario == StatusDemo::VpwCodes {
                let mut forged = doc;
                forged["rawCodePayloads"][0][2] = serde_json::json!(4);
                assert!(parse(&forged.to_string()).is_err());
            }
        }
    }

    #[test]
    fn vpw_interleaved_sources_and_all_four_code_families() {
        let raw = [
            frame(0x10, &[0x43, 0x01, 0x43, 0x40, 0x02, 0xab, 0xcd]),
            frame(0x18, &[0x43, 0x04, 0x43, 0, 0, 0, 0]),
            frame(0x10, &[0x43, 0xc1, 0x22, 0, 0, 0, 0]),
        ]
        .join("\r");
        let result = fixture(4, &raw).unwrap();
        assert_eq!(result.code_status, CodeStatus::Complete);
        assert_eq!(
            result.confirmed_codes.unwrap(),
            ["P0143", "C0002", "B2BCD", "U0122"]
        );
        assert!(!result.mil_commanded_on);
        for count in [3, 5] {
            let other = fixture(count, &raw).unwrap();
            assert_eq!(other.code_status, CodeStatus::CountMismatch);
            assert!(other.confirmed_codes.is_none());
        }
        let other = fixture(1, &frame(0x18, &[0x43, 0x04, 0x43, 0, 0, 0, 0])).unwrap();
        assert_eq!(other.code_status, CodeStatus::NoReply);
        assert!(other.confirmed_codes.is_none());
    }

    #[test]
    fn invalid_frames_are_never_presented_as_a_valid_diagnosis() {
        let normal = frame(0x10, &[0x43, 1, 2, 0, 0, 0, 0]);
        let mut corrupt = normal.clone();
        corrupt.pop();
        corrupt.push(if normal.ends_with('0') { '1' } else { '0' });
        for raw in [
            corrupt,
            format!("{normal}\r{normal}"),
            frame(0x10, &[0x43, 1, 2, 1, 2, 0, 0]),
            frame(0x10, &[0x43, 0, 0, 1, 2, 0, 0]),
            frame(0x10, &[0x43, 1, 2]),
            frame(0x10, &[0x7f, 3, 0x11]),
            frame(0x10, &[0x47, 1, 2, 0, 0, 0, 0]),
            frame(0x19, &[0x43, 1, 2, 0, 0, 0, 0]),
            format!("{normal}\rBUFFER FULL"),
        ] {
            let error = fixture(1, &raw).unwrap_err();
            assert_eq!(error.adapter_command(), Some("03"));
        }
        let mut unsupported = info();
        unsupported.supported_pids.clear();
        let err = collect(unsupported, 12, true, |_| panic!("No queries expected")).unwrap_err();
        assert_eq!(err.code(), "unsupported_pid");
        for raw in [
            "NO DATA".to_owned(),
            frame(0x18, &[0x41, 1, 0, 0, 0, 0]),
            frame(0x10, &[0x41, 1, 0, 0, 0]),
        ] {
            let err = collect(info(), 0, true, |_| Ok(raw.clone())).unwrap_err();
            assert_eq!(err.adapter_command(), Some("0101"));
        }
    }

    #[test]
    fn selected_module_only_and_compression_layout() {
        let raw = [
            frame(0x18, &[0x41, 1, 0x81, 7, 0, 0]),
            frame(0x10, &[0x41, 1, 0, 0x29, 0x4c, 0x08]),
        ]
        .join("\r");
        let result = collect(info(), 1, false, |query| {
            assert!(matches!(query, Query::Monitors));
            Ok(raw.clone())
        })
        .unwrap();
        assert_eq!(result.code_status, CodeStatus::ZeroReported);
        let states: Vec<_> = result
            .supported_monitors
            .iter()
            .map(|m| (m.name.as_str(), m.complete))
            .collect();
        assert_eq!(
            states,
            [
                ("Misfire", true),
                ("Boost pressure", false),
                ("Particulate filter", true)
            ]
        );
        assert_eq!(result.monitor_layout, "compression");
        assert_eq!(result.requests, ["0101"]);
    }
}
