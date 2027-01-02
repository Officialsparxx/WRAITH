//! A deterministic virtual ELM for exercising discovery, decoding, and logging.
//! No serial fallback. All signals and timestamps are invented for testing.
use crate::{
    elm::{ConnectionConfig, ConnectionInfo, ElmSession, ObdError, PidSample, ProtocolPreference},
    logging::{self, DiagnosticSession, LogClock, LogConfig, LogError, SessionLog},
    protocol::j1850_crc,
    status::EmissionStatus,
    transport::Transport,
};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc,
};
use std::time::Duration;

#[derive(Debug, Default, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Scenario {
    #[default]
    Vpw,
    VpwKeyOn,
    VpwMissing,
    VpwCorrupt,
    VpwMultiple,
    AdapterSilent,
    VpwRejected,
    VpwNoEcu,
    VpwBusBusy,
    VpwReset,
    Can,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReplayRequest {
    #[serde(default)]
    pub scenario: Scenario,
    #[serde(default)]
    pub ecu_source: Option<String>,
    #[serde(default = "default_log", deserialize_with = "logging::named_fields")]
    pub config: LogConfig,
}

fn default_log() -> LogConfig {
    LogConfig {
        pids: vec![12, 5, 11, 17, 6, 66],
        cycles: 12,
        interval_ms: 1000,
        max_duration_ms: 30_000,
    }
}

#[derive(Clone, Default)]
pub struct VirtualClock(Arc<AtomicU64>);

impl VirtualClock {
    fn advance(&self, duration: Duration) {
        self.0
            .fetch_add(duration.as_millis() as u64, Ordering::Relaxed);
    }
}

impl LogClock for VirtualClock {
    fn elapsed(&self) -> Duration {
        Duration::from_millis(self.0.load(Ordering::Relaxed))
    }
    fn unix_ms(&self) -> u64 {
        // A fixed epoch keeps all exported fixtures reproducible.
        1_700_000_000_000 + self.0.load(Ordering::Relaxed)
    }
    fn sleep(&mut self, duration: Duration) {
        self.advance(duration);
    }
}

struct VirtualElm {
    clock: VirtualClock,
    scenario: Scenario,
    pending: VecDeque<u8>,
    reply_delay: Duration,
    reads: usize,
    counts: [usize; 256],
    status_demo: Option<StatusDemo>,
    id_demo: Option<IdDemo>,
}

fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn vpw(source: u8, pid: u8, data: &[u8], corrupt: bool) -> String {
    let mut bytes = vec![0x41, pid];
    bytes.extend_from_slice(data);
    vpw_payload(source, &bytes, corrupt)
}

fn vpw_payload(source: u8, data: &[u8], corrupt: bool) -> String {
    let mut bytes = vec![0x48, 0x6B, source];
    bytes.extend_from_slice(data);
    bytes.push(j1850_crc(&bytes) ^ u8::from(corrupt));
    hex(&bytes)
}

impl VirtualElm {
    fn measurement(&mut self, pid: u8) -> io::Result<String> {
        let index = self.counts[pid as usize];
        self.counts[pid as usize] += 1;
        let data = match pid {
            // Only the scalar PIDs below are advertised. VPW intentionally
            // omits module voltage so callers see an unsupported channel.
            0 => vec![0x9e, 0x3f, 0x80, u8::from(self.scenario == Scenario::Can)],
            1 if self.status_demo == Some(StatusDemo::VpwZero) => vec![0, 0x07, 0x65, 0x04],
            1 if self.status_demo.is_some() => vec![0x82, 0x07, 0x65, 0x04],
            0x20 if self.scenario == Scenario::Can => vec![0, 0, 0, 1],
            0x40 if self.scenario == Scenario::Can => vec![0x40, 0, 0, 0],
            // Key-on, engine-off example. Treat a valid zero as measured.
            4 | 6 | 7 | 16 if self.scenario == Scenario::VpwKeyOn => return Ok("NO DATA".into()),
            5 | 15 if self.scenario == Scenario::VpwKeyOn => vec![62],
            11 if self.scenario == Scenario::VpwKeyOn => vec![99],
            12 if self.scenario == Scenario::VpwKeyOn => vec![0, 0],
            14 if self.scenario == Scenario::VpwKeyOn => vec![128],
            17 if self.scenario == Scenario::VpwKeyOn => vec![22],
            4 => vec![67 + (index % 6) as u8],
            5 => vec![119 + (index / 3 % 5) as u8],
            6 | 7 => vec![125 + (index % 8) as u8],
            11 => vec![36 + [1, 3, 4, 8, 9, 5, 4, 3, 0, 2, 4, 1][index % 12]],
            12 => {
                let rpm: u16 =
                    [740, 754, 770, 880, 995, 1030, 980, 910, 860, 795, 760, 748][index % 12];
                (rpm * 4).to_be_bytes().to_vec()
            }
            13 => vec![0],
            14 => vec![148],
            15 => vec![66],
            16 => vec![1, 210],
            17 => vec![22 + (index % 6) as u8],
            66 if self.scenario == Scenario::Can => vec![0x35, 0xf0],
            _ => return Err(io::Error::other("Unexpected PID in rehearsal")),
        };
        if !matches!(pid, 0 | 0x20 | 0x40) {
            self.reads += 1;
            if self.scenario == Scenario::VpwReset && self.reads == 5 {
                return Ok("LV RESET".into());
            }
            if self.scenario == Scenario::VpwMissing && self.reads % 9 == 3 {
                return Ok("NO DATA".into());
            }
        }
        if self.scenario == Scenario::Can {
            let mut frame = vec![(data.len() + 2) as u8, 0x41, pid];
            frame.extend_from_slice(&data);
            frame.resize(8, 0);
            return Ok(format!("7E8 {}", hex(&frame)));
        }
        let corrupt = self.scenario == Scenario::VpwCorrupt && self.reads == 4;
        let mut reply = vpw(0x10, pid, &data, corrupt);
        if self.scenario == Scenario::VpwMultiple {
            let other = match pid {
                0 => Some(vec![0x08, 0x10, 0, 0]),
                5 => Some(vec![110]),
                12 => Some(vec![0x0e, 0x10]),
                _ => None,
            };
            if let Some(bytes) = other {
                reply.push('\r');
                reply.push_str(&vpw(0x18, pid, &bytes, false));
            }
        }
        Ok(reply)
    }

    fn reply(&mut self, command: &str) -> io::Result<String> {
        Ok(match command {
            "ATZ" => "ATZ\r\0ELM327 v1.5 (WRAITH replay)".into(),
            "ATI" => "ATI\rELM327 v1.5 (WRAITH replay)".into(),
            "ATM0" | "ATE0" | "ATL0" | "ATS1" | "ATH1" => "OK".into(),
            "ATCAF1" | "ATD0" | "ATTP0" if self.scenario == Scenario::Can => "OK".into(),
            "ATTP2" if self.scenario == Scenario::VpwRejected => "?".into(),
            "0100" if self.scenario == Scenario::VpwNoEcu => "NO DATA".into(),
            "0100" if self.scenario == Scenario::VpwBusBusy => "BUS BUSY".into(),
            "ATTP2" if self.scenario != Scenario::Can => "OK".into(),
            "ATDPN" if self.scenario == Scenario::Can => "A6".into(),
            "ATDPN" => "2".into(),
            "03" if self.status_demo == Some(StatusDemo::VpwCodes) => {
                vpw_payload(0x10, &[0x43, 0x01, 0x33, 0x04, 0x43, 0, 0], false)
            }
            "03" if self.status_demo == Some(StatusDemo::VpwMissing) => "NO DATA".into(),
            "0900" | "0903" | "0904" if self.id_demo.is_some() => {
                return self.id_demo.unwrap().reply(command);
            }
            s if s.starts_with("01") && s.len() == 4 => {
                self.measurement(u8::from_str_radix(&s[2..], 16).map_err(io::Error::other)?)?
            }
            _ => return Err(io::Error::other("Unexpected command in rehearsal")),
        })
    }
}

impl Transport for VirtualElm {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        // Simulate adapter processing after the command has drained.
        // A fragmented reply incurs this delay only once.
        self.clock.advance(std::mem::take(&mut self.reply_delay));
        let n = bytes.len().min(self.pending.len()).min(7);
        for byte in bytes.iter_mut().take(n) {
            *byte = self.pending.pop_front().expect("count bounded by pending");
        }
        Ok(n)
    }

    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if !self.pending.is_empty() {
            return Err(io::Error::other("New request while a response is pending"));
        }
        let command = std::str::from_utf8(bytes)
            .map_err(io::Error::other)?
            .strip_suffix('\r')
            .ok_or_else(|| io::Error::other("Command has no CR"))?;
        if self.scenario == Scenario::AdapterSilent && command == "ATZ" {
            return Ok(bytes.len());
        }
        let reply = self.reply(command)?;
        self.reply_delay = Duration::from_millis(if command.starts_with("01") {
            28 + (self.reads % 7) as u64
        } else {
            4
        });
        self.pending
            .extend(reply.bytes().chain(b"\r>".iter().copied()));
        Ok(bytes.len())
    }
    fn pending_output(&mut self) -> io::Result<u32> {
        Ok(0)
    }
    fn clear_input(&mut self) -> io::Result<()> {
        self.pending.clear();
        self.reply_delay = Duration::ZERO;
        Ok(())
    }
    fn elapsed(&self) -> Duration {
        self.clock.elapsed()
    }
    fn sleep(&mut self, duration: Duration) {
        self.clock.advance(duration);
    }
}

/// This wrapper is intentionally private so the replay cannot accidentally
/// reach a caller as an ordinary connected ElmSession.
struct ReplaySession(ElmSession);

impl DiagnosticSession for ReplaySession {
    fn request_delay(&self) -> Duration {
        self.0.request_delay()
    }
    fn is_replay(&self) -> bool {
        true
    }
    fn info(&self) -> &ConnectionInfo {
        self.0.info()
    }
    fn read_pid(&mut self, pid: u8) -> Result<PidSample, ObdError> {
        self.0.read_pid(pid)
    }
    fn read_pid_with_cancel(
        &mut self,
        pid: u8,
        cancel: &AtomicBool,
    ) -> Result<PidSample, ObdError> {
        self.0.read_pid_with_cancel(pid, cancel)
    }
}

#[derive(Debug, thiserror::Error)]
pub enum ReplayError {
    #[error(transparent)]
    Obd(#[from] ObdError),
    #[error(transparent)]
    Log(#[from] LogError),
}

impl ReplayRequest {
    fn open(
        self,
        cancel: &AtomicBool,
    ) -> Result<(ReplaySession, VirtualClock, LogConfig), ReplayError> {
        self.open_example(cancel, None, None)
    }

    fn open_example(
        self,
        cancel: &AtomicBool,
        status_demo: Option<StatusDemo>,
        id_demo: Option<IdDemo>,
    ) -> Result<(ReplaySession, VirtualClock, LogConfig), ReplayError> {
        self.config.validate()?;
        let clock = VirtualClock::default();
        let transport = VirtualElm {
            scenario: self.scenario,
            clock: clock.clone(),
            pending: VecDeque::new(),
            reply_delay: Duration::ZERO,
            reads: 0,
            counts: [0; 256],
            status_demo,
            id_demo,
        };
        let connection = ConnectionConfig {
            port: "offline-replay".into(),
            expected_port_fingerprint: None,
            baud_rate: 38_400,
            command_timeout_ms: 1500,
            protocol: if self.scenario == Scenario::Can {
                ProtocolPreference::Auto
            } else {
                ProtocolPreference::J1850Vpw
            },
            ecu_source: self.ecu_source,
        };
        let session = ElmSession::connect_with_cancel(Box::new(transport), connection, cancel)?;
        Ok((ReplaySession(session), clock, self.config))
    }

    pub fn collect(self, cancel: &AtomicBool) -> Result<SessionLog, ReplayError> {
        let (mut session, mut clock, config) = self.open(cancel)?;
        Ok(logging::collect_with_clock(
            &mut session,
            config,
            cancel,
            &mut clock,
        )?)
    }

    pub fn stream(
        self,
        cancel: &AtomicBool,
        emit: impl FnMut(logging::LogEvent) -> Result<(), String>,
    ) -> Result<logging::LogSummary, ReplayError> {
        let (mut session, mut clock, config) = self.open(cancel)?;
        Ok(logging::run(
            &mut session,
            config,
            cancel,
            &mut clock,
            emit,
        )?)
    }
}

/// Offline-only examples. There is no port field or fallback to a real adapter.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum StatusDemo {
    VpwCodes,
    VpwZero,
    VpwMissing,
    Can,
}

impl StatusDemo {
    pub fn run(self, cancel: &AtomicBool) -> Result<EmissionStatus, ReplayError> {
        let request = ReplayRequest {
            scenario: if self == Self::Can {
                Scenario::Can
            } else {
                Scenario::Vpw
            },
            ecu_source: None,
            config: default_log(),
        };
        let (session, clock, _) = request.open_example(cancel, Some(self), None)?;
        Ok(session.0.status_with_clock(cancel, clock.unix_ms(), true)?)
    }
}

/// Run Mode 09 through the ordinary ELM and VPW parsers on a virtual port.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum IdDemo {
    VpwId,
    VpwUnadvertised,
    VpwSilent,
    VpwTruncated,
}

impl IdDemo {
    fn reply(self, command: &str) -> io::Result<String> {
        let frame = |payload: &[u8]| vpw_payload(0x10, payload, false);
        match (self, command) {
            (Self::VpwSilent, "0900") => Ok("NO DATA".into()),
            (Self::VpwUnadvertised, "0900") => Ok(frame(&[0x49, 0, 1, 0x40, 0, 0, 0])),
            (_, "0900") => Ok(frame(&[0x49, 0, 1, 0x30, 0, 0, 0])),
            (Self::VpwId | Self::VpwTruncated, "0903") => Ok(frame(&[0x49, 3, 4])),
            (Self::VpwId | Self::VpwTruncated, "0904") => {
                let mut reply = Vec::new();
                for (index, chunk) in b"WRAITH-DEMO-0001".as_chunks::<4>().0.iter().enumerate() {
                    if self == Self::VpwTruncated && index == 3 {
                        break;
                    }
                    let mut bytes = vec![0x49, 4, index as u8 + 1];
                    bytes.extend_from_slice(chunk);
                    reply.push(frame(&bytes));
                }
                Ok(reply.join("\r"))
            }
            _ => Err(io::Error::other(
                "Unexpected calibration query in rehearsal",
            )),
        }
    }

    pub fn run(
        self,
        cancel: &AtomicBool,
    ) -> Result<crate::calibration::CalibrationInfo, ReplayError> {
        let request = ReplayRequest {
            scenario: Scenario::Vpw,
            ecu_source: Some("10".into()),
            config: default_log(),
        };
        let (session, _, _) = request.open_example(cancel, None, Some(self))?;
        let mut info = session.0.calibration_ids(cancel)?;
        info.mark_scripted();
        Ok(info)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logging::{LogStatus, ObservationStatus};

    fn request(scenario: Scenario) -> ReplayRequest {
        ReplayRequest {
            scenario,
            config: default_log(),
            ecu_source: None,
        }
    }

    #[test]
    fn virtual_calibration_ids_stop_on_missing_support_or_truncated_data() {
        use crate::calibration::Status;
        let flag = AtomicBool::new(false);
        let ok = IdDemo::VpwId.run(&flag).unwrap();
        assert_eq!(ok.provenance, "scripted-replay");
        assert_eq!(ok.status, Status::Reported);
        assert_eq!(ok.requests, ["0900", "0903", "0904"]);
        assert_eq!(ok.calibration_ids, ["WRAITH-DEMO-0001"]);
        assert!(!ok.controller_identified && !ok.firmware_read_supported);
        for (scenario, status) in [
            (IdDemo::VpwSilent, Status::NoReply),
            (IdDemo::VpwUnadvertised, Status::NotAdvertised),
        ] {
            let result = scenario.run(&flag).unwrap();
            assert_eq!(result.status, status);
            assert!(result.calibration_ids.is_empty());
            assert_eq!(result.requests, ["0900"]);
        }
        assert!(IdDemo::VpwTruncated.run(&flag).is_err());
    }

    #[test]
    fn replay_configuration_requires_named_fields() {
        let value = r#"{"config":[[12],1,1000,30000]}"#;
        assert!(serde_json::from_str::<ReplayRequest>(value).is_err());
    }

    #[test]
    fn replay_filters_unadvertised_channels_and_validates_real_frames() {
        let cancel = AtomicBool::new(false);
        let log = request(Scenario::VpwMissing).collect(&cancel).unwrap();
        assert_eq!(log.header.provenance, "scripted-replay");
        assert!(!log.header.connection.hardware_verified);
        assert_eq!(log.header.unsupported_pids, [66]);
        assert_eq!(log.observations[2].status, ObservationStatus::NoData);
        assert_eq!(log.observations[2].value, None);
        assert_eq!(log.observations[0].value, Some(740.0));
        assert!(log.summary.complete);
        let failed = request(Scenario::VpwCorrupt).collect(&cancel).unwrap();
        assert_eq!(failed.summary.status, LogStatus::Failed);
        assert_eq!(failed.summary.observations, 3);
        assert_eq!(failed.summary.issue.unwrap().code, "checksum_mismatch");
        let can = request(Scenario::Can).collect(&cancel).unwrap();
        assert_eq!(can.header.connection.ecu_source, "7E8");
        assert!(can.header.unsupported_pids.is_empty());
        assert_eq!(can.observations[5].value, Some(13.808));
    }

    #[test]
    fn distinguishes_adapter_reset_protocol_and_vehicle_failures() {
        for (scenario, command, code) in [
            (Scenario::AdapterSilent, "ATZ", "adapter_timeout"),
            (Scenario::VpwRejected, "ATTP2", "adapter_error"),
            (Scenario::VpwNoEcu, "0100", "no_data"),
            (Scenario::VpwBusBusy, "0100", "adapter_status"),
        ] {
            let mut emitted = false;
            let err = request(scenario)
                .stream(&AtomicBool::new(false), |_| {
                    emitted = true;
                    Ok(())
                })
                .unwrap_err();
            assert!(!emitted);
            let ReplayError::Obd(error) = err else {
                panic!("expected connection failure")
            };
            assert_eq!(error.code(), code);
            assert_eq!(error.adapter_command(), Some(command));
            assert_eq!(error.details().unwrap()["adapterCommand"], command);
        }
    }

    #[test]
    fn replay_requires_an_explicit_responder_and_never_combines_values() {
        let cancel = AtomicBool::new(false);
        let error = request(Scenario::VpwMultiple).collect(&cancel).unwrap_err();
        assert!(matches!(error, ReplayError::Obd(ObdError::MultipleEcus(_))));
        let mut input = request(Scenario::VpwMultiple);
        input.ecu_source = Some("18".into());
        let log = input.collect(&cancel).unwrap();
        assert_eq!(log.header.active_pids, [12, 5]);
        assert_eq!(log.observations[0].source, "18");
        assert_eq!(log.observations[0].value, Some(900.0));
    }
}
