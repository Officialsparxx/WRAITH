//! SAE J1979 (APR2002), section 5.9 and appendix G, tables G3–G4.
//! One-shot VPW query, bounded to the adapter's normal response window.
//! A missing or delayed reply is inconclusive. No VIN or proprietary request.
use crate::logging::{named_fields, required_nullable};
use crate::{
    elm::{ConnectionConfig, ConnectionInfo, ObdError, ProtocolPreference},
    protocol::{self, ParseError},
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Reported,
    NotAdvertised,
    NoReply,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CalibrationInfo {
    pub schema_version: u32,
    pub provenance: String,
    #[serde(deserialize_with = "named_fields")]
    pub connection: ConnectionInfo,
    pub status: Status,
    pub requests: Vec<String>,
    /// One group per Mode 09 request, with selected-source application bytes.
    /// An empty final group denotes NO DATA. Old exports did not store replies.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub raw_responses: Vec<Vec<Vec<u8>>>,
    #[serde(deserialize_with = "required_nullable")]
    pub supported_info_types: Option<Vec<u8>>,
    #[serde(deserialize_with = "required_nullable")]
    pub message_count: Option<u8>,
    pub calibration_ids: Vec<String>,
    pub controller_identified: bool,
    pub firmware_read_supported: bool,
    pub notes: Vec<String>,
}

/// Refuse ambiguous or auto-search configurations before opening any port.
pub fn validate_target(config: &ConnectionConfig) -> Result<(), ObdError> {
    config.validate()?;
    if config.protocol != ProtocolPreference::J1850Vpw
        || !config.ecu_source.as_ref().is_some_and(|s| s.len() == 2)
    {
        return Err(ObdError::InvalidConfig(
            "Calibration ID requires explicit j1850-vpw and a two-digit ECU source from discovery"
                .into(),
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Query {
    Supported,
    Count,
    Ids,
}

impl Query {
    pub(crate) fn text(self) -> &'static str {
        match self {
            Self::Supported => "0900",
            Self::Count => "0903",
            Self::Ids => "0904",
        }
    }
    fn info_type(self) -> u8 {
        match self {
            Self::Supported => 0,
            Self::Count => 3,
            Self::Ids => 4,
        }
    }
}

fn malformed(message: &str) -> ObdError {
    ParseError::Malformed(message.into()).into()
}

/// Validate framing, source and per-source numbering, including messages
/// from other responding modules. Never concatenate two controllers' data.
fn selected(text: &str, query: Query, info: &ConnectionInfo) -> Result<Vec<Vec<u8>>, ObdError> {
    let source = &info.ecu_source;
    let mut messages: HashMap<String, Vec<Vec<u8>>> = HashMap::new();
    for line in protocol::response_lines(text, query.text())? {
        let tokens: Vec<_> = line.split_ascii_whitespace().collect();
        let frame = protocol::vpw_frame(&tokens)?;
        if !info.responders.contains(&frame.source) {
            return Err(ObdError::DiscoveryChanged);
        }
        let list = messages.entry(frame.source).or_default();
        validate_fragment(query, &frame.payload, list.len())?;
        list.push(frame.payload);
    }
    messages
        .remove(source)
        .ok_or_else(|| ObdError::EcuNotFound(source.into()))
}

fn validate_fragment(query: Query, payload: &[u8], index: usize) -> Result<(), ObdError> {
    if let [0x7f, 0x09, code] = payload {
        return Err(ParseError::NegativeResponse {
            service: 9,
            code: *code,
        }
        .into());
    }
    let expected = if query == Query::Count { 3 } else { 7 };
    if payload.len() != expected {
        return Err(ParseError::Length {
            expected,
            actual: payload.len(),
        }
        .into());
    }
    if payload[0] != 0x49 {
        return Err(ParseError::WrongService {
            expected: 0x49,
            actual: payload[0],
        }
        .into());
    }
    if payload[1] != query.info_type() {
        return Err(ParseError::WrongPid {
            expected: query.info_type(),
            actual: payload[1],
        }
        .into());
    }
    if query != Query::Ids && index != 0 {
        return Err(malformed("Repeated calibration support or count reply"));
    }
    if query != Query::Count && usize::from(payload[2]) != index + 1 {
        return Err(malformed(
            "Mode 09 frames are missing, duplicated or out of order",
        ));
    }
    Ok(())
}

fn parse_ids(payloads: &[Vec<u8>], expected: u8) -> Result<Vec<String>, ObdError> {
    let (groups, remainder) = payloads.as_chunks::<4>();
    if payloads.len() != usize::from(expected) || !remainder.is_empty() {
        return Err(malformed(
            "The advertised and received calibration message counts differ",
        ));
    }
    let mut ids = Vec::new();
    for chunk in groups {
        let bytes: Vec<u8> = chunk.iter().flat_map(|p| p[3..].iter().copied()).collect();
        let len = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
        if bytes[len..].iter().any(|&b| b != 0)
            || !bytes[..len].iter().all(|&b| (0x20..=0x7e).contains(&b))
            || !bytes[..len].iter().any(u8::is_ascii_graphic)
        {
            return Err(malformed("Invalid calibration ID characters or padding"));
        }
        ids.push(bytes[..len].iter().copied().map(char::from).collect());
    }
    Ok(ids)
}

pub(crate) fn collect(
    info: ConnectionInfo,
    mut send: impl FnMut(Query) -> Result<String, ObdError>,
) -> Result<CalibrationInfo, ObdError> {
    derive(info, false, |query, info| {
        let text = send(query)?;
        match selected(&text, query, info) {
            Err(ObdError::Parse(ParseError::NoData)) => Ok(Vec::new()),
            other => other,
        }
    })
}

impl CalibrationInfo {
    pub(crate) fn mark_scripted(&mut self) {
        self.provenance = "scripted-replay".into();
        self.notes.insert(
            0,
            "Scripted example. No adapter or vehicle was contacted.".into(),
        );
    }

    /// Rebuild the result without constructing artificial headers or CRCs.
    pub(crate) fn matches_responses(&self, scripted: bool) -> bool {
        if self.raw_responses.is_empty() || self.raw_responses.len() > 3 {
            return false;
        }
        let mut saved = self.raw_responses.iter();
        let checked = derive(self.connection.clone(), scripted, |query, _| {
            let frames = saved
                .next()
                .ok_or_else(|| malformed("Missing Mode 09 reply group"))?;
            if frames.len() > 64 {
                return Err(malformed("Excessive Mode 09 fragments"));
            }
            for (index, payload) in frames.iter().enumerate() {
                validate_fragment(query, payload, index)?;
            }
            Ok(frames.clone())
        });
        checked.is_ok_and(|result| &result == self)
    }
}

fn derive(
    info: ConnectionInfo,
    scripted: bool,
    mut receive: impl FnMut(Query, &ConnectionInfo) -> Result<Vec<Vec<u8>>, ObdError>,
) -> Result<CalibrationInfo, ObdError> {
    let mut result = CalibrationInfo {
        schema_version: 1,
        provenance: "vehicle-diagnostic".into(),
        connection: info,
        status: Status::NoReply,
        requests: Vec::new(),
        raw_responses: Vec::new(),
        supported_info_types: None,
        message_count: None,
        calibration_ids: Vec::new(),
        controller_identified: false,
        firmware_read_supported: false,
        notes: vec![
            "An ECU-reported ID cannot establish the PCM service number, original software, memory layout or read support.".into(),
        ],
    };
    if scripted {
        result.mark_scripted();
    }
    for query in [Query::Supported, Query::Count, Query::Ids] {
        result.requests.push(query.text().into());
        let frames = receive(query, &result.connection).map_err(|e| e.at(query.text()))?;
        result.raw_responses.push(frames);
        let frames = result
            .raw_responses
            .last()
            .expect("current query was just recorded");
        if frames.is_empty() {
            result.notes.push("No reply within the adapter window. Older controllers may omit this service or reply late. No retry was sent.".into());
            return Ok(result);
        }
        match query {
            Query::Supported => {
                let bitmap = u32::from_be_bytes(
                    frames[0][3..7]
                        .try_into()
                        .expect("fixed four-byte support bitmap"),
                );
                let supported: Vec<u8> =
                    (1..=32).filter(|n| bitmap & (1 << (32 - n)) != 0).collect();
                let available = supported.contains(&3) && supported.contains(&4);
                result.supported_info_types = Some(supported);
                if !available {
                    result.status = Status::NotAdvertised;
                    result.notes.push("The selected source did not advertise both the calibration message count and the ID. Further queries were skipped.".into());
                    return Ok(result);
                }
            }
            Query::Count => {
                let count = frames[0][2];
                if !(4..=64).contains(&count) || !count.is_multiple_of(4) {
                    return Err(malformed(
                        "Expected 4 to 64 calibration fragments in groups of four",
                    )
                    .at(query.text()));
                }
                result.message_count = Some(count);
            }
            Query::Ids => {
                result.calibration_ids =
                    parse_ids(frames, result.message_count.expect("count step succeeded"))
                        .map_err(|error| error.at(query.text()))?;
                result.status = Status::Reported;
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{j1850_crc, Protocol};

    pub(super) fn frame(source: u8, payload: &[u8]) -> String {
        let mut bytes = vec![0x48, 0x6b, source];
        bytes.extend_from_slice(payload);
        bytes.push(j1850_crc(&bytes));
        bytes
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<Vec<_>>()
            .join(" ")
    }
    fn run(responses: Vec<String>) -> Result<CalibrationInfo, ObdError> {
        let info = ConnectionInfo {
            port: "scripted".into(),
            baud_rate: 38400,
            adapter_identity: "test".into(),
            protocol: Protocol::J1850Vpw,
            ecu_source: "10".into(),
            responders: vec!["10".into(), "18".into()],
            supported_pids: vec![],
            raw_support_payloads: vec![],
            hardware_verified: false,
        };
        let mut replies = responses.into_iter();
        collect(info, |_| Ok(replies.next().expect("no unexpected query")))
    }
    fn supported() -> String {
        frame(0x10, &[0x49, 0, 1, 0x30, 0, 0, 0])
    }
    fn count(n: u8) -> String {
        frame(0x10, &[0x49, 3, n])
    }
    fn fragments(id: &[u8]) -> Vec<String> {
        let (chunks, remainder) = id.as_chunks::<4>();
        assert!(remainder.is_empty());
        chunks
            .iter()
            .enumerate()
            .map(|(i, &[a, b, c, d])| frame(0x10, &[0x49, 4, i as u8 + 1, a, b, c, d]))
            .collect()
    }
    #[test]
    fn optional_support_and_timeouts_are_inconclusive() {
        for responses in [
            vec!["NO DATA".into()],
            vec![supported(), "NO DATA".into()],
            vec![supported(), count(4), "NO DATA".into()],
        ] {
            let length = responses.len();
            let info = run(responses).unwrap();
            assert!(info.matches_responses(false));
            assert_eq!(info.requests.len(), length);
            assert_eq!(info.status, Status::NoReply);
            assert!(info.calibration_ids.is_empty());
        }
        for mask in [0, 0x10, 0x20] {
            let info = run(vec![frame(0x10, &[0x49, 0, 1, mask, 0, 0, 0])]).unwrap();
            assert_eq!(info.requests, ["0900"]);
            assert_eq!(info.status, Status::NotAdvertised);
        }
    }
    #[test]
    fn numbered_fragments_never_mix_modules() {
        let mut data = fragments(b"WRAITH-001\0\0\0\0\0\0SECOND-ID-123456");
        data.insert(1, frame(0x18, &[0x49, 4, 1, 1, 2, 3, 4]));
        let out = run(vec![supported(), count(8), data.join("\r")]).unwrap();
        assert!(out.matches_responses(false));
        assert_eq!(out.calibration_ids, ["WRAITH-001", "SECOND-ID-123456"]);
        assert_eq!(out.status, Status::Reported);
        assert_eq!(out.requests, ["0900", "0903", "0904"]);
        assert!(!out.firmware_read_supported && !out.controller_identified);
    }
    #[test]
    fn new_module_cannot_join_an_id_transaction_after_discovery() {
        let reply = format!(
            "{}\r{}",
            supported(),
            frame(0x19, &[0x49, 0, 1, 0x30, 0, 0, 0])
        );
        let error = run(vec![reply]).unwrap_err();
        assert_eq!(error.code(), "discovery_changed");
        assert_eq!(error.adapter_command(), Some("0900"));
    }

    #[test]
    fn refuses_bad_counts_padding_order_and_frame_integrity() {
        for n in [0, 1, 3, 5, 65, 68, 255] {
            assert!(run(vec![supported(), count(n)]).is_err());
        }
        for data in [
            b"TEST\0EXTRA\0\0\0\0\0\0",
            b"0123456789a\x7fbcdE",
            b"                ",
        ] {
            assert!(run(vec![supported(), count(4), fragments(data).join("\r")]).is_err());
        }
        let mut parts = fragments(b"0123456789ABCDEF");
        assert!(run(vec![supported(), count(4), parts[..3].join("\r")]).is_err());
        parts.swap(0, 1);
        assert!(run(vec![supported(), count(4), parts.join("\r")]).is_err());
        assert!(run(vec![frame(0x11, &[0x49, 0, 1, 0x30, 0, 0, 0])]).is_err());
        assert!(run(vec![frame(0x10, &[0x7f, 9, 0x12])]).is_err());
        let mut corrupt = supported();
        corrupt.replace_range(0..2, "49");
        assert!(run(vec![corrupt]).is_err());
        let corrupt = supported().replace("30 00", "31 00");
        assert_eq!(run(vec![corrupt]).unwrap_err().code(), "checksum_mismatch");
    }
}
