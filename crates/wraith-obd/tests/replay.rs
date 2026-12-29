//! End-to-end software replay: serial chunks -> ELM session -> PID decoder ->
//! logging -> NDJSON. This test never enumerates or opens an operating-system
//! serial port and is not hardware compatibility evidence.

use std::collections::VecDeque;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use wraith_obd::elm::{ConnectionConfig, ElmSession, ObdError, ProtocolPreference};
use wraith_obd::logging::{self, LogClock, LogConfig, LogStatus};
use wraith_obd::transport::Transport;

const EPOCH_MS: u64 = 1_700_000_000_000;
// Published ELM327 Mode 01 / PID 00 example, including its independent CRC FA.
const PUBLISHED_DISCOVERY: &str = "48 6B 10 41 00 BE 3E B8 11 FA\r>";

#[derive(Clone, Default)]
struct Clock(Arc<AtomicU64>);

impl Clock {
    fn advance(&self, milliseconds: u64) {
        self.0.fetch_add(milliseconds, Ordering::Relaxed);
    }

    fn millis(&self) -> u64 {
        self.0.load(Ordering::Relaxed)
    }
}

impl LogClock for Clock {
    fn elapsed(&self) -> Duration {
        Duration::from_millis(self.millis())
    }

    fn unix_ms(&self) -> u64 {
        EPOCH_MS + self.millis()
    }

    fn sleep(&mut self, duration: Duration) {
        self.advance(duration.as_millis() as u64);
    }
}

#[derive(Default)]
struct Trace {
    commands: Vec<(String, u64)>,
    input_clears: usize,
    closed: bool,
    remaining_exchanges: usize,
}

struct ReplayTransport {
    script: VecDeque<(String, String)>,
    pending: VecDeque<u8>,
    clock: Clock,
    trace: Arc<Mutex<Trace>>,
}

impl Transport for ReplayTransport {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        if self.pending.is_empty() {
            self.clock.advance(20);
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.clock.advance(1);
        // Deliberately split headers, payloads, CR/LF, and prompts across reads.
        let count = bytes.len().min(self.pending.len()).min(7);
        for byte in &mut bytes[..count] {
            *byte = self.pending.pop_front().unwrap();
        }
        Ok(count)
    }

    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        assert!(
            self.pending.is_empty(),
            "New command before prior response was consumed"
        );
        let wire = std::str::from_utf8(bytes).unwrap();
        let command = wire.strip_suffix('\r').expect("Commands must end in CR");
        let (expected, response) = self
            .script
            .pop_front()
            .expect("Unexpected extra wire command");
        assert_eq!(
            command, expected,
            "Command was outside the replay allowlist"
        );
        self.trace
            .lock()
            .unwrap()
            .commands
            .push((command.into(), self.clock.millis()));
        self.clock.advance(1);
        self.pending.extend(response.bytes());
        Ok(bytes.len())
    }

    fn pending_output(&mut self) -> io::Result<u32> {
        Ok(0)
    }

    fn clear_input(&mut self) -> io::Result<()> {
        self.trace.lock().unwrap().input_clears += 1;
        self.pending.clear();
        Ok(())
    }

    fn elapsed(&self) -> Duration {
        Duration::from_millis(self.clock.millis())
    }

    fn sleep(&mut self, duration: Duration) {
        self.clock.advance(duration.as_millis() as u64);
    }
}

impl Drop for ReplayTransport {
    fn drop(&mut self) {
        let mut trace = self.trace.lock().unwrap();
        trace.closed = true;
        trace.remaining_exchanges = self.script.len();
    }
}

/// Fixture construction only. Production CRC logic is independently checked
/// against the published discovery fixture and known-answer parser tests.
fn vpw(pid: u8, data: &[u8]) -> String {
    let mut frame = vec![0x48, 0x6B, 0x10, 0x41, pid];
    frame.extend_from_slice(data);
    let mut crc = 0xFF_u8;
    for byte in &frame {
        crc ^= byte;
        for _ in 0..8 {
            crc = if crc & 0x80 == 0 {
                crc << 1
            } else {
                (crc << 1) ^ 0x1D
            };
        }
    }
    frame.push(crc ^ 0xFF);
    format!(
        "{}\r>",
        frame
            .iter()
            .map(|byte| format!("{byte:02X}"))
            .collect::<Vec<_>>()
            .join(" ")
    )
}

fn setup(reads: Vec<(&str, String)>) -> (ElmSession, Clock, Arc<Mutex<Trace>>, Vec<String>) {
    let mut script: Vec<(String, String)> = vec![
        ("ATZ".into(), "ATZ\r\0ELM327 v2.3\r>".into()),
        ("ATI".into(), "ATI\rELM327 v2.3\r>".into()),
    ];
    for command in ["ATM0", "ATE0", "ATL0", "ATS1", "ATH1", "ATTP2"] {
        script.push((command.into(), "OK\r>".into()));
    }
    script.push(("0100".into(), PUBLISHED_DISCOVERY.into()));
    script.push(("ATDPN".into(), "2\r>".into()));
    // The published bitmap advertises the 20 continuation page; it is empty.
    script.push(("0120".into(), vpw(0x20, &[0, 0, 0, 0])));
    script.extend(
        reads
            .into_iter()
            .map(|(command, response)| (command.into(), response)),
    );
    let expected = script.iter().map(|(command, _)| command.clone()).collect();
    let trace = Arc::new(Mutex::new(Trace::default()));
    let clock = Clock::default();
    let transport = ReplayTransport {
        script: script.into(),
        pending: VecDeque::new(),
        clock: clock.clone(),
        trace: trace.clone(),
    };
    let session = ElmSession::connect(
        Box::new(transport),
        ConnectionConfig {
            port: "fixture-only-never-opened".into(),
            expected_port_fingerprint: None,
            baud_rate: 38_400,
            protocol: ProtocolPreference::J1850Vpw,
            ecu_source: Some("10".into()),
            command_timeout_ms: 1500,
        },
    )
    .unwrap();
    (session, clock, trace, expected)
}

fn collect_ndjson(
    session: &mut ElmSession,
    clock: &mut Clock,
) -> (logging::LogSummary, Vec<Value>) {
    let mut bytes = Vec::new();
    let summary = logging::run(
        session,
        LogConfig {
            pids: vec![12, 5],
            cycles: 2,
            interval_ms: 500,
            max_duration_ms: 5000,
        },
        &AtomicBool::new(false),
        clock,
        |event| {
            serde_json::to_writer(
                &mut bytes,
                &json!({"protocolVersion": 1, "id": "replay-1", "event": event}),
            )
            .map_err(|error| error.to_string())?;
            bytes.push(b'\n');
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(bytes.last(), Some(&b'\n'));
    let events = std::str::from_utf8(&bytes)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    (summary, events)
}

#[test]
fn replay_preserves_missing_data_and_identity_through_serialized_log_events() {
    let (mut session, mut clock, trace, expected) = setup(vec![
        ("010C", vpw(0x0C, &[0x0F, 0xA0])), // OBD Solutions example: 1000 rpm.
        ("0105", "NO DATA\r>".into()),
        ("010C", vpw(0x0C, &[0x1F, 0x40])), // 2000 rpm.
        ("0105", vpw(0x05, &[0x64])),       // 100 - 40 = 60 °C.
    ]);
    let started = EPOCH_MS + clock.millis();
    let (summary, events) = collect_ndjson(&mut session, &mut clock);
    assert_eq!(summary.status, LogStatus::Completed);
    assert!(summary.complete);
    assert_eq!(summary.completed_cycles, 2);
    assert_eq!(summary.observations, 4);
    assert_eq!(summary.missing_observations, 1);
    assert_eq!(events.len(), 6);
    assert!(events
        .iter()
        .all(|event| event["protocolVersion"] == 1 && event["id"] == "replay-1"));
    let header = &events[0]["event"];
    assert_eq!(header["type"], "session_start");
    assert_eq!(header["data"]["provenance"], "vehicle-diagnostic");
    assert_eq!(header["data"]["startedAtUnixMs"], started);
    assert_eq!(header["data"]["connection"]["ecuSource"], "10");
    assert_eq!(header["data"]["connection"]["hardwareVerified"], false);
    assert_eq!(header["data"]["activePids"], json!([12, 5]));
    assert_eq!(header["data"]["unsupportedPids"], json!([]));
    for (index, expected_value) in [json!(1000.0), Value::Null, json!(2000.0), json!(60.0)]
        .into_iter()
        .enumerate()
    {
        let event = &events[index + 1]["event"];
        let data = &event["data"];
        assert_eq!(event["type"], "observation");
        assert_eq!(data["source"], "10");
        assert_eq!(data["value"], expected_value);
        assert_eq!(data["seq"], index + 1);
        assert_eq!(data["cycle"], index / 2 + 1);
        let requested = data["requestedAtUnixMs"].as_u64().unwrap();
        let received = data["receivedAtUnixMs"].as_u64().unwrap();
        assert!(requested >= started && received > requested);
        assert_eq!(data["pollDurationMs"], received - requested);
        assert_eq!(data["elapsedMs"], received - started);
    }
    let missing = &events[2]["event"]["data"];
    assert_eq!(missing["status"], "no_data");
    assert!(missing["rawPayload"].is_null());
    assert!(missing["responseLatencyMs"].is_null());
    assert_eq!(missing["issue"]["code"], "no_data");
    assert_eq!(
        events[1]["event"]["data"]["rawPayload"],
        json!([0x41, 0x0C, 0x0F, 0xA0])
    );
    assert_eq!(events[5]["event"]["type"], "session_end");
    assert_eq!(events[5]["event"]["data"]["complete"], true);
    assert_eq!(
        events[5]["event"]["data"]["endedAtUnixMs"],
        EPOCH_MS + clock.millis()
    );
    drop(session);
    let trace = trace.lock().unwrap();
    assert!(trace.closed);
    assert_eq!(trace.input_clears, 1);
    assert_eq!(trace.remaining_exchanges, 0);
    assert_eq!(
        trace
            .commands
            .iter()
            .map(|entry| entry.0.clone())
            .collect::<Vec<_>>(),
        expected
    );
    let starts: Vec<_> = trace
        .commands
        .iter()
        .filter(|(command, _)| command.starts_with("01"))
        .map(|(_, at)| at)
        .collect();
    assert!(starts.windows(2).all(|pair| pair[1] - pair[0] >= 120));
}

#[test]
fn a_truncated_transaction_retains_prior_observation_and_ends_failed() {
    let (mut session, mut clock, trace, expected) = setup(vec![
        ("010C", vpw(0x0C, &[0x0F, 0xA0])),
        ("0105", "48 6B 10 41 05".into()), // No CRC or prompt: time out and poison the session.
    ]);
    let (summary, events) = collect_ndjson(&mut session, &mut clock);
    assert_eq!(summary.status, LogStatus::Failed);
    assert!(!summary.complete);
    assert_eq!(summary.observations, 1);
    assert_eq!(summary.completed_cycles, 0);
    assert_eq!(summary.missing_observations, 0); // A fatal truncation is not NO DATA.
    assert_eq!(events.len(), 3);
    assert_eq!(events[0]["event"]["type"], "session_start");
    assert_eq!(events[1]["event"]["data"]["value"], 1000.0);
    assert_eq!(events[2]["event"]["type"], "session_end");
    assert_eq!(events[2]["event"]["data"]["status"], "failed");
    assert_eq!(
        events[2]["event"]["data"]["issue"]["code"],
        "adapter_timeout"
    );
    assert!(matches!(session.read_pid(12), Err(ObdError::Closed)));
    let trace = trace.lock().unwrap();
    assert!(trace.closed);
    assert_eq!(trace.remaining_exchanges, 0);
    assert_eq!(
        trace
            .commands
            .iter()
            .map(|entry| entry.0.clone())
            .collect::<Vec<_>>(),
        expected
    );
}
