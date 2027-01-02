//! Strict parsing of the ELM327's documented headers-on response format.
//!
//! H1, S1, L0 plus CAF1 and D0 for CAN. Standard Mode 01 emissions replies
//! over J1850 VPW and ISO 15765-4 CAN, plus VPW-only calibration IDs. The
//! parser never searches for an embedded `41 PID` inside an unknown frame.
//!
//! References:
//! - ELM327 data sheet, Headers On, OBD Message Formats, CAN Formatting:
//!   <https://www.elmelectronics.com/wp-content/uploads/2016/07/ELM327DS.pdf>
//! - NXP MC68HC705V8, section 15.5.2.3, J1850 CRC parameters:
//!   <https://www.nxp.com/docs/en/data-sheet/HC705V8GRS.pdf>

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::pid;

const MAX_RESPONSE_BYTES: usize = 65_536;
const MAX_LINE_BYTES: usize = 512;
const MAX_RESPONDENTS: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Protocol {
    J1850Vpw,
    Can11Bit500k,
    Can29Bit500k,
    Can11Bit250k,
    Can29Bit250k,
}

impl Protocol {
    /// Parse the complete AT DPN result, not a substring of an adapter banner.
    pub fn from_elm_number(input: &str) -> Result<Self, ParseError> {
        let normalized = input.trim().to_ascii_uppercase();
        let number = normalized.strip_prefix('A').unwrap_or(&normalized);
        match number {
            "2" => Ok(Self::J1850Vpw),
            "6" => Ok(Self::Can11Bit500k),
            "7" => Ok(Self::Can29Bit500k),
            "8" => Ok(Self::Can11Bit250k),
            "9" => Ok(Self::Can29Bit250k),
            _ => Err(ParseError::UnsupportedProtocol(normalized)),
        }
    }

    pub(crate) fn valid_source(self, s: &str) -> bool {
        if !s
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_lowercase())
        {
            return false;
        }
        match self {
            Self::J1850Vpw => s.len() == 2,
            Self::Can11Bit250k | Self::Can11Bit500k => s.len() == 3 && ("7E8"..="7EF").contains(&s),
            Self::Can29Bit250k | Self::Can29Bit500k => s.len() == 8 && s.starts_with("18DAF1"),
        }
    }

    pub const fn elm_number(self) -> u8 {
        match self {
            Self::J1850Vpw => 2,
            Self::Can11Bit500k => 6,
            Self::Can29Bit500k => 7,
            Self::Can11Bit250k => 8,
            Self::Can29Bit250k => 9,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EcuResponse {
    /// VPW source byte, 11-bit CAN ID, or complete 29-bit CAN ID; uppercase hex.
    pub source: String,
    /// Complete application payload: `41`, requested PID, then data bytes.
    pub payload: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum ParseError {
    #[error("The adapter reported NO DATA")]
    NoData,
    #[error("Unsupported ELM protocol: {0}")]
    UnsupportedProtocol(String),
    #[error("Mode 01 PID {0:02X} is not supported by this decoder")]
    UnsupportedPid(u8),
    #[error("Malformed OBD response: {0}")]
    Malformed(String),
    #[error("Adapter status: {0}")]
    AdapterStatus(AdapterAlert),
    #[error("Unsupported frame: {0}")]
    UnsupportedFrame(String),
    #[error("Expected service {expected:02X}, received {actual:02X}")]
    WrongService { expected: u8, actual: u8 },
    #[error("Expected PID {expected:02X}, received {actual:02X}")]
    WrongPid { expected: u8, actual: u8 },
    #[error("Expected {expected} payload bytes, received {actual}")]
    Length { expected: usize, actual: usize },
    #[error("ECU rejected service {service:02X} with response code {code:02X}")]
    NegativeResponse { service: u8, code: u8 },
    #[error("Duplicate response source: {0}")]
    DuplicateSource(String),
    #[error("J1850 CRC mismatch: expected {expected:02X}, received {actual:02X}")]
    BadChecksum { expected: u8, actual: u8 },
}

impl ParseError {
    pub const fn code(&self) -> &'static str {
        match self {
            Self::NoData => "no_data",
            Self::UnsupportedProtocol(_) => "unsupported_protocol",
            Self::UnsupportedPid(_) => "unsupported_pid",
            Self::Malformed(_) => "malformed_response",
            Self::AdapterStatus(_) => "adapter_status",
            Self::UnsupportedFrame(_) => "unsupported_frame",
            Self::WrongService { .. } => "wrong_service",
            Self::WrongPid { .. } => "wrong_pid",
            Self::Length { .. } => "payload_length",
            Self::NegativeResponse { .. } => "negative_response",
            Self::DuplicateSource(_) => "duplicate_source",
            Self::BadChecksum { .. } => "checksum_mismatch",
        }
    }

    /// A genuine NO DATA reply is absence of a reading, never a numeric zero.
    /// All other errors require the session to stop rather than trust alignment.
    pub const fn recoverable(&self) -> bool {
        matches!(self, Self::NoData)
    }
}

// PID 01 is a four-byte status word. It has its own one-shot reader and
// deliberately stays out of the catalog of numeric channels.
fn mode01_length(pid: u8) -> Result<usize, ParseError> {
    if pid == 1 {
        Ok(4)
    } else {
        pid::data_bytes(pid)
    }
}

/// Parse one complete response to one Mode 01 request. A terminal prompt is
/// optional because the transport normally removes it. A prompt anywhere else
/// is rejected, preventing accidental concatenation of two transactions.
pub fn parse_response(
    protocol: Protocol,
    text: &str,
    expected_pid: u8,
) -> Result<Vec<EcuResponse>, ParseError> {
    mode01_length(expected_pid)?;
    parse_lines(
        protocol,
        response_lines(text, &format!("01{expected_pid:02X}"))?,
        expected_pid,
    )
}

/// Discovery checks the full ELM envelope before issuing ATDPN. Only the
/// protocol-specific interpretation needs to wait for the protocol number.
pub(crate) fn parse_lines(
    protocol: Protocol,
    lines: Vec<String>,
    expected_pid: u8,
) -> Result<Vec<EcuResponse>, ParseError> {
    let mut responses = Vec::new();
    let mut sources = HashSet::new();
    for line in lines {
        let tokens: Vec<_> = line.split_ascii_whitespace().collect();
        let response = match protocol {
            Protocol::J1850Vpw => {
                let response = vpw_frame(&tokens)?;
                validate_payload(expected_pid, &response.payload)?;
                response
            }
            _ => parse_can(protocol, &tokens, expected_pid)?,
        };
        if !sources.insert(response.source.clone()) {
            return Err(ParseError::DuplicateSource(response.source));
        }
        responses.push(response);
    }
    Ok(responses)
}

/// Validate the entire adapter envelope before applying service-specific
/// rules. Mode 01 requires distinct sources, Mode 09 may have numbered
/// fragments from the same source.
pub(crate) fn response_lines(text: &str, expected_echo: &str) -> Result<Vec<String>, ParseError> {
    if text.len() > MAX_RESPONSE_BYTES || !text.is_ascii() {
        return Err(malformed("Response exceeds its size bound or is not ASCII"));
    }
    if text
        .bytes()
        .any(|byte| byte.is_ascii_control() && !matches!(byte, b'\r' | b'\n' | b'\t'))
    {
        return Err(malformed("Unexpected control character in a response"));
    }
    let text = text.trim_matches([' ', '\t', '\r', '\n']);
    let body = text.strip_suffix('>').unwrap_or(text);
    if body.contains('>') || body.contains('\0') {
        return Err(malformed("Unexpected prompt or NUL inside a response"));
    }

    let mut saw_echo = false;
    let mut saw_search = false;
    let mut no_data = false;
    let mut responses = Vec::new();
    for raw_line in body.split(['\r', '\n']) {
        if raw_line.len() > MAX_LINE_BYTES {
            return Err(malformed("Response line exceeds its size bound"));
        }
        let mut line = raw_line.trim_matches([' ', '\t']).to_ascii_uppercase();
        if line.is_empty() {
            continue;
        }
        let compact: String = line.chars().filter(|c| !matches!(c, ' ' | '\t')).collect();
        if compact == expected_echo {
            if saw_echo || saw_search || no_data || !responses.is_empty() {
                return Err(malformed("Unexpected or repeated request echo"));
            }
            saw_echo = true;
            continue;
        }
        let search_remainder = if line == "SEARCHING: OK" {
            Some("")
        } else {
            line.strip_prefix("SEARCHING...")
        };
        if let Some(remainder) = search_remainder {
            if saw_search || no_data || !responses.is_empty() {
                return Err(malformed("Unexpected or repeated search status"));
            }
            saw_search = true;
            line = remainder.trim_matches([' ', '\t']).to_owned();
            if line.is_empty() {
                continue;
            }
        }
        if line == "NO DATA" {
            if no_data || !responses.is_empty() {
                return Err(malformed("NO DATA was mixed with another response"));
            }
            no_data = true;
            continue;
        }
        if let Some(alert) = AdapterAlert::from_line(&line) {
            return Err(ParseError::AdapterStatus(alert));
        }
        if no_data {
            return Err(malformed("A data frame followed NO DATA"));
        }
        responses.push(line);
        if responses.len() > MAX_RESPONDENTS {
            return Err(malformed("Too many response frames"));
        }
    }
    if no_data {
        Err(ParseError::NoData)
    } else if responses.is_empty() {
        Err(malformed("Response contained no complete ECU frame"))
    } else {
        Ok(responses)
    }
}

/// Report a reply that contains no ECU frame at all: `NO DATA`, or an adapter
/// status such as `UNABLE TO CONNECT` after a failed automatic search. Returns
/// `None` when any other line is present; `parse_response` then validates the
/// whole reply, including mixtures of frames and statuses.
pub fn status_only_reply(text: &str, expected_pid: u8) -> Option<ParseError> {
    if text.len() > MAX_RESPONSE_BYTES || !text.is_ascii() {
        return None;
    }
    let text = text.trim_matches([' ', '\t', '\r', '\n']);
    let body = text.strip_suffix('>').unwrap_or(text);
    let expected_echo = format!("01{expected_pid:02X}");
    let mut status = None;
    let mut no_data = false;
    for raw_line in body.split(['\r', '\n']) {
        let upper = raw_line.trim_matches([' ', '\t']).to_ascii_uppercase();
        let line = if upper == "SEARCHING: OK" {
            ""
        } else {
            upper
                .strip_prefix("SEARCHING...")
                .unwrap_or(&upper)
                .trim_matches([' ', '\t'])
        };
        let compact: String = line.chars().filter(|c| !matches!(c, ' ' | '\t')).collect();
        if line.is_empty() || compact == expected_echo {
            continue;
        }
        if line == "NO DATA" {
            no_data = true;
        } else {
            status.get_or_insert(AdapterAlert::from_line(line)?);
        }
    }
    status
        .map(ParseError::AdapterStatus)
        .or_else(|| no_data.then_some(ParseError::NoData))
}

fn malformed(message: &str) -> ParseError {
    ParseError::Malformed(message.to_owned())
}

/// ELM327 v2.3 pp. 91–93. Only these categories may leave the parser.
/// In particular, an error marker can follow device-supplied bytes. Never
/// copy that prefix into an error message, log or shareable report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Error)]
#[serde(rename_all = "snake_case")]
pub enum AdapterAlert {
    #[error("unrecognized command (?)")]
    UnrecognizedCommand,
    #[error("STOPPED")]
    Stopped,
    #[error("UNABLE TO CONNECT")]
    UnableToConnect,
    #[error("BUS INIT: ERROR")]
    BusInitError,
    #[error("BUS BUSY")]
    BusBusy,
    #[error("BUS ERROR")]
    BusError,
    #[error("CAN ERROR")]
    CanError,
    #[error("DATA ERROR")]
    DataError,
    #[error("BUFFER FULL")]
    BufferFull,
    #[error("LV RESET")]
    LowVoltageReset,
    #[error("ACT ALERT")]
    ActivityAlert,
    #[error("LP ALERT")]
    LowPowerAlert,
    #[error("RX ERROR")]
    ReceiveError,
    #[error("FB ERROR")]
    FeedbackError,
    #[error("ERR94")]
    CanReset,
    #[error("adapter reported an internal error (ERRxx)")]
    InternalError,
}

impl AdapterAlert {
    pub(crate) fn from_line(line: &str) -> Option<Self> {
        Some(match line {
            "?" => Self::UnrecognizedCommand,
            "STOPPED" => Self::Stopped,
            "UNABLE TO CONNECT" => Self::UnableToConnect,
            "BUS INIT: ERROR" | "BUS INIT: ...ERROR" => Self::BusInitError,
            "BUS BUSY" => Self::BusBusy,
            "BUS ERROR" => Self::BusError,
            "CAN ERROR" => Self::CanError,
            "DATA ERROR" => Self::DataError,
            "BUFFER FULL" => Self::BufferFull,
            "LV RESET" => Self::LowVoltageReset,
            "ACT ALERT" | "!ACT ALERT" => Self::ActivityAlert,
            "LP ALERT" | "!LP ALERT" => Self::LowPowerAlert,
            "RX ERROR" => Self::ReceiveError,
            "FB ERROR" => Self::FeedbackError,
            "ERR94" => Self::CanReset,
            _ if line.ends_with("<DATA ERROR") => Self::DataError,
            _ if line.ends_with("<RX ERROR") => Self::ReceiveError,
            _ if line.strip_prefix("ERR").is_some_and(|number| {
                number.len() == 2 && number.bytes().all(|b| b.is_ascii_hexdigit())
            }) =>
            {
                Self::InternalError
            }
            _ => return None,
        })
    }
}

fn bytes(tokens: &[&str]) -> Result<Vec<u8>, ParseError> {
    tokens
        .iter()
        .map(|token| {
            if token.len() != 2 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(malformed("Expected space-separated, two-digit hex bytes"));
            }
            u8::from_str_radix(token, 16).map_err(|_| malformed("Invalid hexadecimal byte"))
        })
        .collect()
}

pub(crate) fn vpw_frame(tokens: &[&str]) -> Result<EcuResponse, ParseError> {
    let frame = bytes(tokens)?;
    if frame.len() < 7 || frame.len() > 11 {
        return Err(malformed(
            "VPW requires three header bytes, a payload, and a CRC",
        ));
    }
    // Narrow, explicit support for the standard emissions-response header.
    if frame[..2] != [0x48, 0x6B] {
        return Err(ParseError::UnsupportedFrame(
            "Expected VPW emissions header 48 6B".into(),
        ));
    }
    if frame[2] == 0xF1 {
        return Err(ParseError::UnsupportedFrame(
            "The tester address is not an ECU responder".into(),
        ));
    }
    let crc_index = frame.len() - 1;
    let expected = j1850_crc(&frame[..crc_index]);
    if frame[crc_index] != expected {
        return Err(ParseError::BadChecksum {
            expected,
            actual: frame[crc_index],
        });
    }
    let payload = &frame[3..crc_index];
    Ok(EcuResponse {
        source: format!("{:02X}", frame[2]),
        payload: payload.to_vec(),
    })
}

fn parse_can(
    protocol: Protocol,
    tokens: &[&str],
    expected_pid: u8,
) -> Result<EcuResponse, ParseError> {
    let is_29_bit = matches!(protocol, Protocol::Can29Bit500k | Protocol::Can29Bit250k);
    let first = tokens
        .first()
        .ok_or_else(|| malformed("Missing CAN header"))?;
    let (header, offset) = if is_29_bit && first.len() == 2 {
        if tokens.len() < 4 {
            return Err(malformed("Incomplete 29-bit CAN header"));
        }
        let header = bytes(&tokens[..4])?;
        (
            header
                .iter()
                .map(|byte| format!("{byte:02X}"))
                .collect::<String>(),
            4,
        )
    } else {
        let expected_width = if is_29_bit { 8 } else { 3 };
        if first.len() != expected_width || !first.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(malformed(
                "Missing or malformed CAN ID; headers must remain enabled",
            ));
        }
        ((*first).to_owned(), 1)
    };
    let id = u32::from_str_radix(&header, 16).map_err(|_| malformed("Invalid CAN ID"))?;
    if (is_29_bit && id & 0xFFFF_FF00 != 0x18DA_F100)
        || (!is_29_bit && !(0x7E8..=0x7EF).contains(&id))
    {
        return Err(ParseError::UnsupportedFrame(
            "CAN ID is outside standard OBD response addresses".into(),
        ));
    }
    let frame = bytes(&tokens[offset..])?;
    let pci = *frame
        .first()
        .ok_or_else(|| malformed("Missing ISO-TP PCI byte"))?;
    if pci & 0xF0 != 0 || pci == 0 {
        return Err(ParseError::UnsupportedFrame(
            "Only classic CAN ISO-TP single frames are supported".into(),
        ));
    }
    let payload_len = usize::from(pci);
    if payload_len > 7 {
        return Err(malformed("Single-frame payload exceeds seven bytes"));
    }
    // In headers-on mode ELM prints an eight-byte frame. An adapter may omit
    // all padding; accept that exact boundary, but never a partially truncated
    // frame. Padding values are not application data: PCI defines the boundary.
    if frame.len() != payload_len + 1 && frame.len() != 8 {
        return Err(malformed(
            "CAN frame is truncated, partially padded, or longer than eight bytes",
        ));
    }
    if frame.len() < payload_len + 1 {
        return Err(malformed("ISO-TP length exceeds received bytes"));
    }
    let payload = &frame[1..=payload_len];
    validate_payload(expected_pid, payload)?;
    Ok(EcuResponse {
        source: header,
        payload: payload.to_vec(),
    })
}

/// Validate a full `41 PID DATA...` payload before either framing or decoding.
pub(crate) fn validate_payload(expected_pid: u8, payload: &[u8]) -> Result<(), ParseError> {
    let expected_length = mode01_length(expected_pid)? + 2;
    let service = *payload.first().ok_or(ParseError::Length {
        expected: expected_length,
        actual: 0,
    })?;
    if service == 0x7F {
        if payload.len() != 3 {
            return Err(ParseError::Length {
                expected: 3,
                actual: payload.len(),
            });
        }
        if payload[1] != 0x01 {
            return Err(ParseError::WrongService {
                expected: 0x01,
                actual: payload[1],
            });
        }
        return Err(ParseError::NegativeResponse {
            service: payload[1],
            code: payload[2],
        });
    }
    if service != 0x41 {
        return Err(ParseError::WrongService {
            expected: 0x41,
            actual: service,
        });
    }
    let actual_pid = *payload.get(1).ok_or(ParseError::Length {
        expected: expected_length,
        actual: payload.len(),
    })?;
    if actual_pid != expected_pid {
        return Err(ParseError::WrongPid {
            expected: expected_pid,
            actual: actual_pid,
        });
    }
    if payload.len() != expected_length {
        return Err(ParseError::Length {
            expected: expected_length,
            actual: payload.len(),
        });
    }
    Ok(())
}

pub(crate) fn j1850_crc(message: &[u8]) -> u8 {
    let mut crc = 0xFF_u8;
    for byte in message {
        crc ^= byte;
        for _ in 0..8 {
            crc = if crc & 0x80 != 0 {
                (crc << 1) ^ 0x1D
            } else {
                crc << 1
            };
        }
    }
    crc ^ 0xFF
}

#[cfg(test)]
mod tests {
    use super::*;

    const CAN: Protocol = Protocol::Can11Bit500k;

    #[test]
    fn supported_protocols_are_exact_and_auto_prefix_is_explicit() {
        for number in [2, 6, 7, 8, 9] {
            let protocol = Protocol::from_elm_number(&format!("A{number}")).unwrap();
            assert_eq!(protocol.elm_number(), number);
        }
        for invalid in ["0", "1", "3", "4", "5", "A", "AA2", "02", "ATDPN\rA2", "2>"] {
            assert!(matches!(
                Protocol::from_elm_number(invalid),
                Err(ParseError::UnsupportedProtocol(_))
            ));
        }
    }

    #[test]
    fn known_elm_vpw_fixture_verifies_crc_and_preserves_each_ecu() {
        let parsed = parse_response(
            Protocol::J1850Vpw,
            "01 00\rSEARCHING...\r48 6B 10 41 00 BE 3E B8 11 FA\r48 6B 18 41 00 80 10 80 00 C0\r>",
            0,
        )
        .unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].source, "10");
        assert_eq!(parsed[1].source, "18");
        assert_eq!(parsed[0].payload, [0x41, 0, 0xBE, 0x3E, 0xB8, 0x11]);
        assert_eq!(j1850_crc(b"123456789"), 0x4B);
    }

    #[test]
    fn vpw_bad_crc_missing_crc_and_headerless_frames_fail() {
        assert!(matches!(
            parse_response(Protocol::J1850Vpw, "48 6B 10 41 00 BE 3E B8 11 FB", 0),
            Err(ParseError::BadChecksum { .. })
        ));
        for frame in [
            "48 6B 10 41 00 BE 3E B8 11",
            "41 00 BE 3E B8 11",
            "486B104100BE3EB811FA",
        ] {
            assert!(parse_response(Protocol::J1850Vpw, frame, 0).is_err());
        }
    }

    #[test]
    fn can_padding_is_only_outside_declared_payload() {
        let frame = parse_response(CAN, "010C\r7E8 04 41 0C 1A F8 AA AA AA\r>", 0x0C).unwrap();
        assert_eq!(frame[0].source, "7E8");
        assert_eq!(frame[0].payload, [0x41, 0x0C, 0x1A, 0xF8]);
        assert!(parse_response(CAN, "7E8 04 41 0C 1A F8", 0x0C).is_ok());
        assert!(parse_response(CAN, "SEARCHING...7E8 04 41 0C 1A F8", 0x0C).is_ok());
        for invalid in [
            "7E8 04 41 0C 1A",
            "7E8 04 41 0C 1A F8 00",
            "7E8 04 41 0C 1A F8 00 00",
            "7E8 04 41 0C 1A F8 00 00 00 00",
            "7E8 03 41 0C 1A F8 00 00 00",
        ] {
            assert!(
                parse_response(CAN, invalid, 0x0C).is_err(),
                "accepted {invalid}"
            );
        }
    }

    #[test]
    fn can_29_bit_headers_support_documented_spaces_and_canonical_ids() {
        for header in ["18 DA F1 10", "18DAF110"] {
            let result = parse_response(
                Protocol::Can29Bit500k,
                &format!("{header} 03 41 05 64 00 00 00 00"),
                5,
            )
            .unwrap();
            assert_eq!(result[0].source, "18DAF110");
        }
        assert!(parse_response(Protocol::Can29Bit250k, "18 DB F1 10 03 41 05 64", 5).is_err());
        assert!(parse_response(CAN, "7DF 03 41 05 64", 5).is_err());
    }

    #[test]
    fn distinct_can_respondents_keep_their_own_payloads() {
        let replies = parse_response(CAN, "7E8 03 41 05 64\r7E9 03 41 05 65", 5).unwrap();
        assert_eq!(replies.len(), 2);
        assert_eq!(replies[0].source, "7E8");
        assert_eq!(replies[0].payload, [0x41, 5, 0x64]);
        assert_eq!(replies[1].source, "7E9");
        assert_eq!(replies[1].payload, [0x41, 5, 0x65]);
    }

    #[test]
    fn malformed_length_values_and_ascii_controls_never_panic() {
        for pci in 0_u8..=255 {
            let frame = format!("7E8 {pci:02X} 41 05 64 00 00 00 00");
            let result = parse_response(CAN, &frame, 5);
            assert_eq!(result.is_ok(), pci == 3);
        }
        for invalid in [
            "\u{1B}7E8 03 41 05 64",
            "7E8 03 41 05 64\u{7F}",
            "7E8 03 41 05 64é",
        ] {
            assert!(parse_response(CAN, invalid, 5).is_err());
        }
        assert!(parse_response(CAN, &" ".repeat(MAX_RESPONSE_BYTES + 1), 5).is_err());
        assert!(parse_response(
            CAN,
            &format!("0105\r{}7E8 03 41 05 64", " ".repeat(MAX_LINE_BYTES)),
            5
        )
        .is_err());
    }

    #[test]
    fn mixed_stale_pid_duplicate_sources_and_negative_responses_fail_atomically() {
        assert!(matches!(
            parse_response(CAN, "7E8 03 41 05 64\r7E9 03 41 0D 12", 5),
            Err(ParseError::WrongPid { .. })
        ));
        assert!(matches!(
            parse_response(CAN, "7E8 03 41 05 64\r7E8 03 41 05 65", 5),
            Err(ParseError::DuplicateSource(_))
        ));
        assert!(matches!(
            parse_response(CAN, "7E8 03 7F 01 12 00 00 00 00", 5),
            Err(ParseError::NegativeResponse { code: 0x12, .. })
        ));
        assert!(matches!(
            parse_response(CAN, "7E8 03 42 05 64", 5),
            Err(ParseError::WrongService { .. })
        ));
    }

    #[test]
    fn statuses_and_multiframe_are_never_interpreted_as_data() {
        assert_eq!(
            parse_response(CAN, "01 05\rSEARCHING...\rNO DATA\r>", 5),
            Err(ParseError::NoData)
        );
        assert!(ParseError::NoData.recoverable());
        for status in [
            "STOPPED",
            "CAN ERROR",
            "BUS ERROR",
            "UNABLE TO CONNECT",
            "ERR94",
            "?",
        ] {
            assert!(matches!(
                parse_response(CAN, status, 5),
                Err(ParseError::AdapterStatus(_))
            ));
        }
        for invalid in [
            "7E8 10 14 41 05 64 00 00 00",
            "7E8 21 41 05 64 00 00 00 00",
            "41 05 64",
            "7E8 03 41 05 64\rNO DATA",
            "NO DATA\r7E8 03 41 05 64",
            "garbage 7E8 03 41 05 64",
            "7E8 03 41 05 64>7E9 03 41 05 65>",
            "",
            "SEARCHING...",
            "7E8 03 41 05 64\0",
            "0105\r0105\r7E8 03 41 05 64",
        ] {
            assert!(
                parse_response(CAN, invalid, 5).is_err(),
                "accepted {invalid:?}"
            );
        }
    }

    #[test]
    fn flagged_frames_discard_prefix_bytes_and_preserve_the_alert() {
        for (line, expected) in [
            ("PRIVATE <RX ERROR", AdapterAlert::ReceiveError),
            ("PRIVATE <DATA ERROR", AdapterAlert::DataError),
            ("ERR94", AdapterAlert::CanReset),
            ("ERR12", AdapterAlert::InternalError),
            ("FB ERROR", AdapterAlert::FeedbackError),
            ("!ACT ALERT", AdapterAlert::ActivityAlert),
            ("buffer full", AdapterAlert::BufferFull),
        ] {
            let err = parse_response(CAN, line, 5).unwrap_err();
            assert_eq!(err, ParseError::AdapterStatus(expected));
            assert!(!err.to_string().contains("PRIVATE"));
            assert!(!err.recoverable());
        }
    }

    #[test]
    fn data_sheet_alerts_and_flagged_lines_are_adapter_statuses() {
        for status in [
            "BUS BUSY",
            "BUS INIT: ...ERROR",
            "LP ALERT",
            "!ACT ALERT",
            "<RX ERROR",
            "7E8 03 41 05 64 00 00 00 00 <RX ERROR",
            "7E8 03 41 05 64 00 00 00 00 <DATA ERROR",
        ] {
            assert!(
                matches!(
                    parse_response(CAN, status, 5),
                    Err(ParseError::AdapterStatus(_))
                ),
                "{status}"
            );
        }
        assert!(matches!(
            parse_response(
                Protocol::J1850Vpw,
                "48 6B 10 41 00 BE 3E B8 11 FB <DATA ERROR",
                0
            ),
            Err(ParseError::AdapterStatus(_))
        ));
    }

    #[test]
    fn frameless_replies_report_their_status_and_anything_else_defers_to_the_parser() {
        let unable = Some(ParseError::AdapterStatus(AdapterAlert::UnableToConnect));
        assert_eq!(
            status_only_reply("01 00\rSEARCHING...\rUNABLE TO CONNECT\r>", 0),
            unable
        );
        assert_eq!(
            status_only_reply("SEARCHING...UNABLE TO CONNECT", 0),
            unable
        );
        assert_eq!(
            status_only_reply("0100\rNO DATA\r", 0),
            Some(ParseError::NoData)
        );
        assert_eq!(
            status_only_reply("NO DATA\rCAN ERROR", 0),
            Some(ParseError::AdapterStatus(AdapterAlert::CanError))
        );
        for reply in [
            "48 6B 10 41 00 BE 3E B8 11 FA",
            "SEARCHING...\r7E8 06 41 00 BE 3F A8 13 00",
            "NO DATA\r48 6B 10 41 00 BE 3E B8 11 FA",
            "UNABLE TO CONNECT\r7E8 06 41 00 BE 3F A8 13 00",
            "",
            "SEARCHING...",
            "garbage",
            "0105\rNO DATA",
        ] {
            assert_eq!(status_only_reply(reply, 0), None, "{reply:?}");
        }
    }
}
