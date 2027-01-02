//! Explicit single-source VPW data requests beyond plotted scalars.
//! SAE J1979 APR2002 §§5.1, 5.2 and 5.7. See docs/obd-references.md.
//! No raw service, frame number, ECU address or command parameter.
use super::{
    Command, ConnectionConfig, ConnectionInfo, ElmSession, Expected, ObdError, ProtocolPreference,
};
use crate::{
    pid,
    protocol::{self, ParseError, Protocol},
    status::Codes,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::{atomic::AtomicBool, LazyLock},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    pid: u8,
    width: usize,
    #[serde(rename = "name")]
    _name: String,
}
static FIELDS: LazyLock<Vec<Field>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../vpw-fields.json")).expect("built-in VPW fields")
});

fn width(pid: u8) -> Result<usize, ObdError> {
    if !(1..=0x5f).contains(&pid) || pid.is_multiple_of(32) {
        return Err(ObdError::UnsupportedPid(pid));
    }
    pid::data_bytes(pid)
        .ok()
        .or_else(|| {
            FIELDS
                .iter()
                .find(|item| item.pid == pid)
                .map(|item| item.width)
        })
        .ok_or(ObdError::UnsupportedPid(pid))
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Request {
    Current { pid: u8 },
    Pending {},
    FreezeIndex {},
    FreezeValue { pid: u8, trigger: u16 },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub request: Request,
    pub source: String,
    /// Complete selected VPW frames including header and received checksum.
    pub frames: Vec<String>,
    pub hardware_verified: bool,
}

pub fn validate(
    config: &ConnectionConfig,
    info: &ConnectionInfo,
    request: Request,
) -> Result<(), ObdError> {
    Expected::Discovery(info).validate(config)?;
    if config.protocol != ProtocolPreference::J1850Vpw
        || info.protocol != Protocol::J1850Vpw
        || config.expected_port_fingerprint.is_none()
        || info.raw_support_payloads.is_empty()
    {
        return Err(ObdError::InvalidConfig(
            "Select a freshly discovered VPW source on a scanned port.".into(),
        ));
    }
    match request {
        Request::Current { pid } => {
            width(pid)?;
            if !info.supported_pids.contains(&pid) {
                return Err(ObdError::UnsupportedPid(pid));
            }
        }
        Request::FreezeValue { pid, trigger } => {
            width(pid)?;
            if trigger == 0 || pid == 2 {
                return Err(ObdError::InvalidConfig(
                    "Read the freeze-frame index and select a data field.".into(),
                ));
            }
        }
        Request::Pending {} | Request::FreezeIndex {} => {}
    }
    Ok(())
}

fn malformed(message: &str) -> ObdError {
    ObdError::MalformedResponse(message.into())
}

// Keep source streams separate. Any contradictory, malformed or negative
// line invalidates the transaction, even if it follows the desired source.
fn value(
    text: &str,
    info: &ConnectionInfo,
    pid: u8,
    freeze: bool,
) -> Result<(String, Vec<u8>), ObdError> {
    let command = if freeze {
        Command::Freeze(pid)
    } else {
        Command::Mode01(pid)
    };
    let data_len = if freeze && matches!(pid, 0 | 0x20 | 0x40) {
        4
    } else {
        width(pid)?
    };
    let service = if freeze { 2 } else { 1 };
    let skip = if freeze { 3 } else { 2 };
    let mut sources = BTreeMap::new();
    for line in protocol::response_lines(text, &command.text())? {
        let tokens: Vec<_> = line.split_ascii_whitespace().collect();
        let frame = protocol::vpw_frame(&tokens)?;
        if !info.responders.contains(&frame.source) {
            return Err(ObdError::DiscoveryChanged);
        }
        if let [0x7f, query, reason] = frame.payload[..] {
            if query != service {
                return Err(malformed("Negative response to another service"));
            }
            return Err(ParseError::NegativeResponse {
                service,
                code: reason,
            }
            .into());
        }
        let p = frame.payload;
        if p.len() != skip + data_len
            || p[0] != 0x40 + service
            || p[1] != pid
            || (freeze && p[2] != 0)
        {
            return Err(malformed(
                "Unexpected VPW service, field, frame number or data length",
            ));
        }
        if sources
            .insert(frame.source, (tokens.join(" "), p[skip..].to_vec()))
            .is_some()
        {
            return Err(malformed("Duplicate VPW source for a single field"));
        }
    }
    sources
        .remove(&info.ecu_source)
        .ok_or_else(|| ObdError::EcuNotFound(info.ecu_source.clone()))
}

fn pending(text: &str, info: &ConnectionInfo) -> Result<Vec<String>, ObdError> {
    let mut responders: BTreeMap<String, Codes> = BTreeMap::new();
    let mut frames = Vec::new();
    for line in protocol::response_lines(text, "07")? {
        let tokens: Vec<_> = line.split_ascii_whitespace().collect();
        let frame = protocol::vpw_frame(&tokens)?;
        if !info.responders.contains(&frame.source) {
            return Err(ObdError::DiscoveryChanged);
        }
        if frame.source == info.ecu_source {
            frames.push(tokens.join(" "));
        }
        responders
            .entry(frame.source)
            .or_default()
            .append_pending(&frame.payload)?;
    }
    if frames.is_empty() {
        return Err(ObdError::EcuNotFound(info.ecu_source.clone()));
    }
    Ok(frames)
}

fn collect(
    info: &ConnectionInfo,
    request: Request,
    mut send: impl FnMut(Command) -> Result<String, ObdError>,
) -> Result<Report, ObdError> {
    let mut frames = Vec::new();
    match request {
        Request::Current { pid } => {
            width(pid)?;
            if !info.supported_pids.contains(&pid) {
                return Err(ObdError::UnsupportedPid(pid));
            }
            let text = send(Command::Mode01(pid))?;
            frames.push(
                value(&text, info, pid, false)
                    .map_err(|e| e.at(&Command::Mode01(pid).text()))?
                    .0,
            );
        }
        Request::Pending {} => {
            frames = pending(&send(Command::PendingCodes)?, info).map_err(|e| e.at("07"))?;
        }
        Request::FreezeIndex {} | Request::FreezeValue { .. } => {
            // Freeze support and current support are independent. Do not read
            // any values if the trigger is absent. Repeat discovery and the
            // trigger comparison before each requested field.
            let mut read = |pid: u8| -> Result<Vec<u8>, ObdError> {
                let text = send(Command::Freeze(pid))?;
                let (line, data) = value(&text, info, pid, true)
                    .map_err(|e| e.at(&Command::Freeze(pid).text()))?;
                frames.push(line);
                Ok(data)
            };
            let page = |base: u8, data: &[u8]| -> Vec<u8> {
                (0_u8..32)
                    .filter(|i| data[(*i / 8) as usize] & (0x80 >> (*i % 8)) != 0)
                    .map(|i| base + i + 1)
                    .collect()
            };
            let mut supported = page(0, &read(0)?);
            if !supported.contains(&2) {
                return Err(ObdError::UnsupportedPid(2));
            }
            let code = read(2)?;
            let found = u16::from_be_bytes([code[0], code[1]]);
            if let Request::FreezeValue { trigger, .. } = request {
                if found == 0 || found != trigger {
                    return Err(ObdError::DiscoveryChanged);
                }
            }
            if found != 0 {
                for base in [0x20, 0x40] {
                    if !supported.contains(&base) {
                        break;
                    }
                    supported.extend(page(base, &read(base)?));
                }
                if let Request::FreezeValue { pid, .. } = request {
                    width(pid)?;
                    if !supported.contains(&pid) || pid == 2 {
                        return Err(ObdError::UnsupportedPid(pid));
                    }
                    read(pid)?;
                }
            }
        }
    }
    Ok(Report {
        request,
        source: info.ecu_source.clone(),
        frames,
        hardware_verified: false,
    })
}

impl ElmSession {
    /// Consume the session so no late fragment can be reused by another poll.
    pub fn vpw_detail(mut self, request: Request, cancel: &AtomicBool) -> Result<Report, ObdError> {
        validate(&self.config, &self.info, request)?;
        collect(&self.info.clone(), request, |command| {
            self.initialization_exchange(command, cancel).map(|r| r.0)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn info() -> ConnectionInfo {
        ConnectionInfo {
            port: "mock".into(),
            baud_rate: 38400,
            adapter_identity: "mock".into(),
            protocol: Protocol::J1850Vpw,
            ecu_source: "10".into(),
            responders: vec!["10".into(), "18".into()],
            supported_pids: vec![1, 2, 3, 12],
            raw_support_payloads: vec![vec![0x41, 0, 0xe0, 0x10, 0, 0]],
            hardware_verified: false,
        }
    }
    fn frame(source: u8, payload: &[u8]) -> String {
        let mut bytes = vec![0x48, 0x6b, source];
        bytes.extend(payload);
        bytes.push(protocol::j1850_crc(&bytes));
        bytes
            .iter()
            .map(|v| format!("{v:02X}"))
            .collect::<Vec<_>>()
            .join(" ")
    }
    fn freeze(data: &[u8]) -> String {
        frame(16, data)
    }
    #[test]
    fn all_93_fields_have_bounded_distinct_sizes_and_no_raw_command_can_be_requested() {
        assert_eq!((0..=255u8).filter(|&p| width(p).is_ok()).count(), 93);
        for pid in 0..=255u8 {
            let expected = (1..=95).contains(&pid) && pid % 32 != 0;
            assert_eq!(width(pid).is_ok(), expected);
            if let Ok(n) = width(pid) {
                assert!((1..=4).contains(&n));
                let mut p = vec![0x41, pid];
                for actual in 0..=5 {
                    assert_eq!(
                        value(&frame(16, &p), &info(), pid, false).is_ok(),
                        actual == n
                    );
                    p.push(0);
                }
            }
        }
        for raw in [
            r#"{"kind":"pending","service":4}"#,
            r#"{"kind":"write","pid":1}"#,
            r#"{"kind":"freeze-value","pid":12,"trigger":1,"frame":4}"#,
            r#"{"kind":"current","pid":256}"#,
        ] {
            assert!(serde_json::from_str::<Request>(raw).is_err());
        }
    }
    #[test]
    fn non_numeric_fields_match_discovery_and_check_all_responders() {
        let first = frame(16, &[0x41, 3, 2, 0]);
        let other = frame(24, &[0x41, 3, 4, 1]);
        let wanted = Request::Current { pid: 3 };
        let report = collect(&info(), wanted, |cmd| {
            assert_eq!(cmd.text(), "0103");
            Ok(format!("0103\r{other}\r{first}\r>"))
        })
        .unwrap();
        assert_eq!(report.frames.as_slice(), std::slice::from_ref(&first));
        for data in [
            other,
            format!("{first}\r{first}"),
            format!("{first}\r{}", frame(24, &[0x7f, 1, 0x12])),
            format!("{first}\r{}", frame(19, &[0x41, 3, 0, 0])),
            format!("{first}\rBUFFER FULL"),
            frame(16, &[0x41, 3, 1]),
            frame(16, &[0x42, 3, 0, 1, 0]),
            frame(16, &[0x41, 2, 1, 0]),
        ] {
            assert!(collect(&info(), wanted, |_| Ok(data.clone())).is_err());
        }
        assert!(collect(&info(), Request::Current { pid: 5 }, |_| panic!(
            "unadvertised field"
        ))
        .is_err());
    }
    #[test]
    fn pending_codes_are_independent_and_silence_is_not_a_zero_count() {
        let none = frame(16, &[0x47, 0, 0, 0, 0, 0, 0]);
        let first = frame(16, &[0x47, 3, 0, 4, 1, 5, 2]);
        let other = frame(24, &[0x47, 3, 0, 0, 0, 0, 0]);
        let last = frame(16, &[0x47, 7, 3, 0, 0, 0, 0]);
        assert_eq!(
            pending(&format!("{first}\r{other}\r{last}"), &info()).unwrap(),
            [first.clone(), last.clone()]
        );
        assert_eq!(pending(&none, &info()).unwrap().len(), 1);
        for data in [
            other,
            "NO DATA".into(),
            format!("{none}\r{first}"),
            format!("{first}\r{first}"),
            format!("{last}\r{first}"),
            frame(16, &[0x43, 1, 0, 0, 0, 0, 0]),
            frame(16, &[0x47, 0, 0, 3, 1, 0, 0]),
            frame(16, &[0x7f, 7, 0x12]),
            frame(16, &[0x47, 1, 2, 3, 4, 5]),
        ] {
            assert!(pending(&data, &info()).is_err());
        }
    }
    #[test]
    fn frame_zero_has_separate_support_and_trigger_before_any_value() {
        let wanted = Request::FreezeValue {
            pid: 0x42,
            trigger: 0x0300,
        };
        let rows = [
            ("020000", freeze(&[0x42, 0, 0, 0x40, 0, 0, 1])),
            ("020200", freeze(&[0x42, 2, 0, 3, 0])),
            ("022000", freeze(&[0x42, 0x20, 0, 0, 0, 0, 1])),
            ("024000", freeze(&[0x42, 0x40, 0, 0x40, 0, 0, 0])),
            ("024200", freeze(&[0x42, 0x42, 0, 0x30, 0xd4])),
        ];
        let mut script = rows.iter();
        let report = collect(&info(), wanted, |cmd| {
            let (text, line) = script.next().unwrap();
            assert_eq!(text, &cmd.text());
            Ok(line.clone())
        })
        .unwrap();
        assert_eq!(report.frames.len(), 5);
        assert!(script.next().is_none());
        for (at, bad) in [
            (0, vec![0x42, 0, 0, 0, 0, 0, 1]),
            (1, vec![0x42, 2, 0, 0, 0]),
            (1, vec![0x42, 2, 0, 3, 1]),
            (1, vec![0x42, 2, 1, 3, 0]),
            (2, vec![0x42, 0x20, 0, 0, 0, 0, 0]),
            (3, vec![0x42, 0x40, 0, 1, 0, 0, 0]),
            (4, vec![0x42, 0x42, 1, 1, 2]),
            (4, vec![0x42, 0x42, 0, 1]),
        ] {
            let mut i = 0;
            let result = collect(&info(), wanted, |_| {
                assert!(i <= at);
                i += 1;
                Ok(if i - 1 == at {
                    freeze(&bad)
                } else {
                    rows[i - 1].1.clone()
                })
            });
            assert!(result.is_err());
        }
        let empty = collect(&info(), Request::FreezeIndex {}, |cmd| match cmd {
            Command::Freeze(0) => Ok(rows[0].1.clone()),
            Command::Freeze(2) => Ok(freeze(&[0x42, 2, 0, 0, 0])),
            _ => panic!("no stored data"),
        })
        .unwrap();
        assert_eq!(empty.frames.len(), 2);
    }
}
