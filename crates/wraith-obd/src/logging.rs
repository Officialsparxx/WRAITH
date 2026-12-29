//! Bounded sequential diagnostic logging, independent of the serial transport.
//!
//! A logging deadline is checked before every read. An already-running adapter
//! command may finish after it; its own transport deadline bounds that overrun.

use crate::elm::{ConnectionInfo, ElmSession, ObdError, PidSample};
use crate::pid::{self, PidDefinition};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use thiserror::Error;

pub const MAX_LOG_PIDS: usize = 12;
pub const MAX_LOG_CYCLES: u32 = 600;
const SLEEP_SLICE: Duration = Duration::from_millis(50);

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct LogConfig {
    pub pids: Vec<u8>,
    pub cycles: u32,
    /// Minimum interval between cycle starts; an overrun does not queue catch-up cycles.
    pub interval_ms: u64,
    /// Duration after logging starts, excluding connection/discovery setup.
    pub max_duration_ms: u64,
}

impl Default for LogConfig {
    fn default() -> Self {
        Self {
            pids: vec![12, 5, 11, 15, 17, 4],
            cycles: 60,
            interval_ms: 1_000,
            max_duration_ms: 120_000,
        }
    }
}

impl LogConfig {
    /// Call this before opening a port; `run` also validates defensively.
    pub fn validate(&self) -> Result<(), LogError> {
        if self.pids.is_empty() || self.pids.len() > MAX_LOG_PIDS {
            return Err(LogError::InvalidConfig(
                "pids must contain 1 to 12 measurements".into(),
            ));
        }
        let catalog = pid::catalog();
        let mut seen = BTreeSet::new();
        for &pid in &self.pids {
            if !seen.insert(pid) {
                return Err(LogError::InvalidConfig(format!(
                    "duplicate PID 0x{pid:02X}"
                )));
            }
            if matches!(pid, 0x00 | 0x20 | 0x40)
                || !catalog.iter().any(|definition| definition.pid == pid)
            {
                return Err(LogError::InvalidConfig(format!(
                    "PID 0x{pid:02X} has no scalar decoder"
                )));
            }
        }
        if !(1..=MAX_LOG_CYCLES).contains(&self.cycles) {
            return Err(LogError::InvalidConfig(
                "cycles must be between 1 and 600".into(),
            ));
        }
        if !(100..=60_000).contains(&self.interval_ms) {
            return Err(LogError::InvalidConfig(
                "intervalMs must be between 100 and 60000".into(),
            ));
        }
        if !(100..=3_600_000).contains(&self.max_duration_ms) {
            return Err(LogError::InvalidConfig(
                "maxDurationMs must be between 100 and 3600000".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Error)]
pub enum LogError {
    #[error("Invalid logging configuration: {0}")]
    InvalidConfig(String),
    #[error("None of the requested PIDs are supported by the selected ECU")]
    NoSupportedPids,
    #[error("Log output failed: {0}")]
    Output(String),
}

impl LogError {
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidConfig(_) => "invalid_log_config",
            Self::NoSupportedPids => "no_supported_pids",
            Self::Output(_) => "log_output_failed",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogIssue {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adapter_alert: Option<crate::protocol::AdapterAlert>,
}

impl From<&ObdError> for LogIssue {
    fn from(error: &ObdError) -> Self {
        Self {
            code: error.code().into(),
            message: error.to_string(),
            adapter_alert: error.adapter_alert(),
        }
    }
}

// Command defaults are useful when starting a session. Applying them to a
// recording could silently invent the missing part of an interrupted export.
fn recorded_config<'de, D: serde::Deserializer<'de>>(input: D) -> Result<LogConfig, D::Error> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Recorded {
        pids: Vec<u8>,
        cycles: u32,
        interval_ms: u64,
        max_duration_ms: u64,
    }
    let exact: Recorded = named_fields(input)?;
    Ok(LogConfig {
        pids: exact.pids,
        cycles: exact.cycles,
        interval_ms: exact.interval_ms,
        max_duration_ms: exact.max_duration_ms,
    })
}

// Serde normally permits structs as positional arrays. A schema-versioned
// recording needs the field names, including on nested objects.
pub(crate) fn named_fields<'de, D, T>(input: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct Fields<T>(std::marker::PhantomData<T>);
    impl<'de, T: Deserialize<'de>> serde::de::Visitor<'de> for Fields<T> {
        type Value = T;
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("an object with named fields")
        }
        fn visit_map<A: serde::de::MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
            T::deserialize(serde::de::value::MapAccessDeserializer::new(map))
        }
    }
    input.deserialize_map(Fields(std::marker::PhantomData))
}

fn required_issue<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> Result<Option<LogIssue>, D::Error> {
    #[derive(Deserialize)]
    struct Issue(#[serde(deserialize_with = "named_fields")] LogIssue);
    Option::<Issue>::deserialize(input).map(|issue| issue.map(|entry| entry.0))
}

// Explicit null is meaningful. A missing key is a malformed recording.
pub(crate) fn required_nullable<'de, D, T>(input: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(input)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogHeader {
    pub schema_version: u32,
    pub provenance: String,
    pub started_at_unix_ms: u64,
    #[serde(deserialize_with = "named_fields")]
    pub connection: ConnectionInfo,
    #[serde(deserialize_with = "recorded_config")]
    pub config: LogConfig,
    pub active_pids: Vec<u8>,
    pub unsupported_pids: Vec<u8>,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ObservationStatus {
    Ok,
    NoData,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogObservation {
    /// One-based observation sequence and requested cycle number.
    pub seq: u32,
    pub cycle: u32,
    pub pid: u8,
    pub source: String,
    pub name: String,
    pub unit: String,
    #[serde(deserialize_with = "required_nullable")]
    pub value: Option<f64>,
    pub status: ObservationStatus,
    pub requested_at_unix_ms: u64,
    pub received_at_unix_ms: u64,
    /// Monotonic time since the start of logging, measured after the read.
    pub elapsed_ms: u64,
    /// Entire `read_pid` duration, including any transport pacing.
    pub poll_duration_ms: u64,
    /// Adapter transaction latency, available only for a valid sample.
    #[serde(deserialize_with = "required_nullable")]
    pub response_latency_ms: Option<u64>,
    #[serde(deserialize_with = "required_nullable")]
    pub raw_payload: Option<Vec<u8>>,
    #[serde(deserialize_with = "required_issue")]
    pub issue: Option<LogIssue>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LogStatus {
    Completed,
    Cancelled,
    DurationLimit,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogSummary {
    pub status: LogStatus,
    /// True only when all requested cycles finished within the session limit.
    pub complete: bool,
    pub completed_cycles: u32,
    pub observations: u32,
    pub missing_observations: u32,
    pub elapsed_ms: u64,
    pub ended_at_unix_ms: u64,
    #[serde(deserialize_with = "required_issue")]
    pub issue: Option<LogIssue>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "type",
    content = "data",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub enum LogEvent {
    SessionStart(#[serde(deserialize_with = "named_fields")] LogHeader),
    Observation(#[serde(deserialize_with = "named_fields")] LogObservation),
    SessionEnd(#[serde(deserialize_with = "named_fields")] LogSummary),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionLog {
    #[serde(deserialize_with = "named_fields")]
    pub header: LogHeader,
    #[serde(deserialize_with = "recorded_observations")]
    pub observations: Vec<LogObservation>,
    #[serde(deserialize_with = "named_fields")]
    pub summary: LogSummary,
}

fn recorded_observations<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Vec<LogObservation>, D::Error> {
    struct Samples;
    impl<'de> serde::de::Visitor<'de> for Samples {
        type Value = Vec<LogObservation>;
        fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.write_str("an array of at most 7200 observations")
        }
        fn visit_seq<A: serde::de::SeqAccess<'de>>(
            self,
            mut seq: A,
        ) -> Result<Self::Value, A::Error> {
            #[derive(Deserialize)]
            struct Sample(#[serde(deserialize_with = "named_fields")] LogObservation);
            let mut observations = Vec::new();
            while let Some(Sample(sample)) = seq.next_element()? {
                if observations.len() >= MAX_LOG_PIDS * MAX_LOG_CYCLES as usize {
                    return Err(serde::de::Error::custom("too many observations"));
                }
                observations.push(sample);
            }
            Ok(observations)
        }
    }
    d.deserialize_seq(Samples)
}

/// A connected session owns protocol pacing and command deadlines. Only a
/// completed NO DATA transaction is a recoverable read error.
pub trait DiagnosticSession {
    /// Remaining minimum wait before the next PID can be sent.
    fn request_delay(&self) -> Duration {
        Duration::ZERO
    }
    fn is_replay(&self) -> bool {
        false
    }
    fn info(&self) -> &ConnectionInfo;
    fn read_pid(&mut self, pid: u8) -> Result<PidSample, ObdError>;
    /// Transports with multiple I/O attempts should also check between reads.
    fn read_pid_with_cancel(
        &mut self,
        pid: u8,
        cancel: &AtomicBool,
    ) -> Result<PidSample, ObdError> {
        if cancel.load(Ordering::Acquire) {
            return Err(ObdError::Cancelled);
        }
        self.read_pid(pid)
    }
}

impl DiagnosticSession for ElmSession {
    fn request_delay(&self) -> Duration {
        ElmSession::request_delay(self)
    }
    fn info(&self) -> &ConnectionInfo {
        ElmSession::info(self)
    }
    fn read_pid(&mut self, pid: u8) -> Result<PidSample, ObdError> {
        ElmSession::read_pid(self, pid)
    }
    fn read_pid_with_cancel(
        &mut self,
        pid: u8,
        cancel: &AtomicBool,
    ) -> Result<PidSample, ObdError> {
        ElmSession::read_pid_with_cancel(self, pid, cancel)
    }
}

/// `elapsed` must be monotonic and `sleep` must advance it. Wall time is metadata
/// only; clock corrections must never extend a logging deadline.
pub trait LogClock {
    fn elapsed(&self) -> Duration;
    fn unix_ms(&self) -> u64;
    fn sleep(&mut self, duration: Duration);
}

pub struct SystemLogClock {
    started: Instant,
}

impl SystemLogClock {
    pub fn new() -> Self {
        Self {
            started: Instant::now(),
        }
    }
}

impl Default for SystemLogClock {
    fn default() -> Self {
        Self::new()
    }
}

impl LogClock for SystemLogClock {
    fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }
    fn unix_ms(&self) -> u64 {
        millis(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default(),
        )
    }
    fn sleep(&mut self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

fn millis(duration: Duration) -> u64 {
    duration.as_millis().min(u128::from(u64::MAX)) as u64
}

fn stop_reason(cancel: &AtomicBool, now: Duration, deadline: Duration) -> Option<LogStatus> {
    if cancel.load(Ordering::Acquire) {
        Some(LogStatus::Cancelled)
    } else if now >= deadline {
        Some(LogStatus::DurationLimit)
    } else {
        None
    }
}

/// Wait in short slices, checking the session deadline and cancellation even
/// when a pacing wait ends exactly at the deadline.
fn wait_until(
    clock: &mut impl LogClock,
    cancel: &AtomicBool,
    ready: Duration,
    deadline: Duration,
) -> Option<LogStatus> {
    loop {
        let now = clock.elapsed();
        if let Some(status) = stop_reason(cancel, now, deadline) {
            return Some(status);
        }
        if now >= ready {
            return None;
        }
        clock.sleep((ready - now).min(deadline - now).min(SLEEP_SLICE));
    }
}

/// Streams a bounded log. A fatal diagnostic error is represented by a Failed
/// session-end summary; configuration and output errors return `Err`. On an
/// output error no more reads or callbacks are attempted. Callers own closing
/// the session in all cases. Callbacks must return promptly.
pub fn run(
    session: &mut impl DiagnosticSession,
    config: LogConfig,
    cancel: &AtomicBool,
    clock: &mut impl LogClock,
    mut emit: impl FnMut(LogEvent) -> Result<(), String>,
) -> Result<LogSummary, LogError> {
    config.validate()?;
    let connection = session.info().clone();
    let catalog = pid::catalog();
    let mut active: Vec<PidDefinition> = Vec::new();
    let mut unsupported = Vec::new();
    for &requested in &config.pids {
        if connection.supported_pids.contains(&requested) {
            let definition = catalog
                .iter()
                .find(|definition| definition.pid == requested)
                .ok_or_else(|| {
                    LogError::InvalidConfig("requested decoder is unavailable".into())
                })?;
            active.push(definition.clone());
        } else {
            unsupported.push(requested);
        }
    }
    if active.is_empty() {
        return Err(LogError::NoSupportedPids);
    }

    let started = clock.elapsed();
    let deadline = started.saturating_add(Duration::from_millis(config.max_duration_ms));
    let header = LogHeader {
        schema_version: 1,
        provenance: if session.is_replay() { "scripted-replay" } else { "vehicle-diagnostic" }.into(),
        started_at_unix_ms: clock.unix_ms(),
        connection: connection.clone(),
        config: config.clone(),
        active_pids: active.iter().map(|definition| definition.pid).collect(),
        unsupported_pids: unsupported,
        notes: vec![
            "PIDs are polled sequentially; observations in a cycle are not simultaneous.".into(),
            "Missing observations have null values. Diagnostic access does not establish tuning compatibility.".into(),
        ],
    };
    emit(LogEvent::SessionStart(header)).map_err(LogError::Output)?;

    let mut observations = 0;
    let mut missing = 0;
    let mut completed_cycles = 0;
    let mut issue = None;
    let status = 'cycles: loop {
        if let Some(status) = stop_reason(cancel, clock.elapsed(), deadline) {
            break status;
        }
        let cycle_started = clock.elapsed();
        for definition in &active {
            if let Some(status) = stop_reason(cancel, clock.elapsed(), deadline) {
                break 'cycles status;
            }
            let requested_at_unix_ms = clock.unix_ms();
            let poll_started = clock.elapsed();
            let ready = poll_started.saturating_add(session.request_delay());
            if let Some(status) = wait_until(clock, cancel, ready, deadline) {
                break 'cycles status;
            }
            let result = session.read_pid_with_cancel(definition.pid, cancel);
            let poll_ended = clock.elapsed();
            let received_at_unix_ms = clock.unix_ms();
            let (value, observation_status, response_latency_ms, raw_payload, observation_issue) =
                match result {
                    Ok(sample) => {
                        if sample.pid != definition.pid
                            || sample.reading.pid != definition.pid
                            || sample.source != connection.ecu_source
                            || !sample.reading.value.is_finite()
                        {
                            issue = Some(LogIssue {
                                code: "invalid_diagnostic_sample".into(),
                                message: "Sample PID, source or value failed validation".into(),
                                adapter_alert: None,
                            });
                            break 'cycles LogStatus::Failed;
                        }
                        (
                            Some(sample.reading.value),
                            ObservationStatus::Ok,
                            Some(sample.latency_ms),
                            Some(sample.raw_payload),
                            None,
                        )
                    }
                    Err(ObdError::Cancelled) => break 'cycles LogStatus::Cancelled,
                    Err(error) if error.is_recoverable() => (
                        None,
                        ObservationStatus::NoData,
                        None,
                        None,
                        Some(LogIssue::from(&error)),
                    ),
                    Err(error) => {
                        issue = Some(LogIssue::from(&error));
                        break 'cycles LogStatus::Failed;
                    }
                };
            let observation = LogObservation {
                seq: observations + 1,
                cycle: completed_cycles + 1,
                pid: definition.pid,
                source: connection.ecu_source.clone(),
                name: definition.name.clone(),
                unit: definition.unit.clone(),
                value,
                status: observation_status,
                requested_at_unix_ms,
                received_at_unix_ms,
                elapsed_ms: millis(poll_ended.saturating_sub(started)),
                poll_duration_ms: millis(poll_ended.saturating_sub(poll_started)),
                response_latency_ms,
                raw_payload,
                issue: observation_issue,
            };
            emit(LogEvent::Observation(observation)).map_err(LogError::Output)?;
            observations += 1;
            if observation_status == ObservationStatus::NoData {
                missing += 1;
            }
        }
        completed_cycles += 1;
        if let Some(status) = stop_reason(cancel, clock.elapsed(), deadline) {
            break status;
        }
        if completed_cycles == config.cycles {
            break LogStatus::Completed;
        }
        let next_cycle = cycle_started.saturating_add(Duration::from_millis(config.interval_ms));
        if let Some(status) = wait_until(clock, cancel, next_cycle, deadline) {
            break status;
        }
    };
    let ended = clock.elapsed();
    // Classify and serialize against the same timestamp even if this thread
    // was descheduled when the final observation was emitted.
    let status = if status == LogStatus::Completed && ended >= deadline {
        LogStatus::DurationLimit
    } else {
        status
    };
    let summary = LogSummary {
        status,
        complete: status == LogStatus::Completed,
        completed_cycles,
        observations,
        missing_observations: missing,
        elapsed_ms: millis(ended.saturating_sub(started)),
        ended_at_unix_ms: clock.unix_ms(),
        issue,
    };
    emit(LogEvent::SessionEnd(summary.clone())).map_err(LogError::Output)?;
    Ok(summary)
}

/// Collect at most 7,200 observations in memory. Use `run` for streaming output.
pub fn collect(
    session: &mut impl DiagnosticSession,
    config: LogConfig,
    cancel: &AtomicBool,
) -> Result<SessionLog, LogError> {
    collect_with_clock(session, config, cancel, &mut SystemLogClock::new())
}

pub(crate) fn collect_with_clock(
    session: &mut impl DiagnosticSession,
    config: LogConfig,
    cancel: &AtomicBool,
    clock: &mut impl LogClock,
) -> Result<SessionLog, LogError> {
    let mut header = None;
    let mut observations = Vec::new();
    let summary = run(session, config, cancel, clock, |event| {
        match event {
            LogEvent::SessionStart(value) => header = Some(value),
            LogEvent::Observation(value) => observations.push(value),
            LogEvent::SessionEnd(_) => {}
        }
        Ok(())
    })?;
    let header =
        header.ok_or_else(|| LogError::Output("session header was not produced".into()))?;
    Ok(SessionLog {
        header,
        observations,
        summary,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{ParseError, Protocol};
    use std::cell::Cell;
    use std::collections::VecDeque;
    use std::rc::Rc;
    use std::sync::Arc;

    struct FakeClock {
        time: Rc<Cell<Duration>>,
        sleeps: Vec<Duration>,
        cancel_at: Option<(Duration, Arc<AtomicBool>)>,
    }

    impl LogClock for FakeClock {
        fn elapsed(&self) -> Duration {
            self.time.get()
        }
        fn unix_ms(&self) -> u64 {
            1_700_000_000_000 + millis(self.time.get())
        }
        fn sleep(&mut self, duration: Duration) {
            self.sleeps.push(duration);
            self.time.set(self.time.get() + duration);
            if let Some((at, cancel)) = &self.cancel_at {
                if self.time.get() >= *at {
                    cancel.store(true, Ordering::Release);
                }
            }
        }
    }

    enum Step {
        Good,
        NoData,
        Fatal,
        WrongSource,
        Nonfinite,
    }

    struct MockSession {
        info: ConnectionInfo,
        reads: Vec<u8>,
        steps: VecDeque<Step>,
        time: Rc<Cell<Duration>>,
        read_duration: Duration,
        request_delay: Duration,
    }

    impl DiagnosticSession for MockSession {
        fn request_delay(&self) -> Duration {
            self.request_delay
        }
        fn info(&self) -> &ConnectionInfo {
            &self.info
        }
        fn read_pid(&mut self, pid: u8) -> Result<PidSample, ObdError> {
            self.reads.push(pid);
            self.time.set(self.time.get() + self.read_duration);
            let step = self.steps.pop_front().unwrap_or(Step::Good);
            if matches!(step, Step::NoData) {
                return Err(ParseError::NoData.into());
            }
            if matches!(step, Step::Fatal) {
                return Err(ObdError::Timeout);
            }
            let mut payload = vec![0x41, pid];
            payload.extend(vec![64; pid::data_bytes(pid).unwrap()]);
            let mut reading = pid::decode(pid, &payload).unwrap();
            if matches!(step, Step::Nonfinite) {
                reading.value = f64::NAN;
            }
            Ok(PidSample {
                pid,
                source: if matches!(step, Step::WrongSource) {
                    "18".into()
                } else {
                    "10".into()
                },
                reading,
                raw_payload: payload,
                latency_ms: 3,
            })
        }
    }

    fn fixtures(pids: Vec<u8>, steps: Vec<Step>) -> (MockSession, FakeClock) {
        let time = Rc::new(Cell::new(Duration::ZERO));
        let session = MockSession {
            info: ConnectionInfo {
                port: "fixture".into(),
                baud_rate: 38_400,
                adapter_identity: "scripted fixture".into(),
                protocol: Protocol::J1850Vpw,
                ecu_source: "10".into(),
                responders: vec!["10".into(), "18".into()],
                supported_pids: pids,
                raw_support_payloads: Vec::new(),
                hardware_verified: false,
            },
            reads: Vec::new(),
            steps: steps.into(),
            time: time.clone(),
            read_duration: Duration::from_millis(10),
            request_delay: Duration::ZERO,
        };
        (
            session,
            FakeClock {
                time,
                sleeps: Vec::new(),
                cancel_at: None,
            },
        )
    }

    fn config(pids: Vec<u8>, cycles: u32) -> LogConfig {
        LogConfig {
            pids,
            cycles,
            interval_ms: 100,
            max_duration_ms: 10_000,
        }
    }

    fn capture(
        session: &mut MockSession,
        config: LogConfig,
        cancel: &AtomicBool,
        clock: &mut FakeClock,
    ) -> (LogSummary, Vec<LogEvent>) {
        let mut events = Vec::new();
        let summary = run(session, config, cancel, clock, |event| {
            events.push(event);
            Ok(())
        })
        .unwrap();
        (summary, events)
    }

    #[test]
    fn no_data_is_null_and_a_later_cycle_can_succeed() {
        let (mut session, mut clock) = fixtures(vec![12], vec![Step::NoData, Step::Good]);
        let (summary, events) = capture(
            &mut session,
            config(vec![12], 2),
            &AtomicBool::new(false),
            &mut clock,
        );
        assert_eq!(summary.status, LogStatus::Completed);
        assert_eq!(
            (
                summary.observations,
                summary.missing_observations,
                summary.completed_cycles
            ),
            (2, 1, 2)
        );
        let LogEvent::Observation(missing) = &events[1] else {
            panic!("missing observation");
        };
        assert_eq!(missing.status, ObservationStatus::NoData);
        assert_eq!(missing.value, None);
        assert_eq!(missing.response_latency_ms, None);
        assert_eq!(missing.raw_payload, None);
        assert_eq!(missing.issue.as_ref().unwrap().code, "no_data");
        let json = serde_json::to_value(&events[1]).unwrap();
        assert_eq!(json["type"], "observation");
        assert!(json["data"]["value"].is_null());
        let LogEvent::Observation(valid) = &events[2] else {
            panic!("valid observation");
        };
        assert_eq!(
            (
                valid.seq,
                valid.cycle,
                valid.elapsed_ms,
                valid.poll_duration_ms
            ),
            (2, 2, 110, 10)
        );
        assert_eq!(valid.response_latency_ms, Some(3));
        assert!(valid.value.unwrap() > 0.0);
        assert_eq!(valid.received_at_unix_ms - valid.requested_at_unix_ms, 10);
    }

    #[test]
    fn unsupported_measurements_are_listed_and_never_requested() {
        let (mut session, mut clock) = fixtures(vec![5], vec![]);
        let (summary, events) = capture(
            &mut session,
            config(vec![12, 5], 1),
            &AtomicBool::new(false),
            &mut clock,
        );
        assert!(summary.complete);
        assert_eq!(session.reads, vec![5]);
        let LogEvent::SessionStart(header) = &events[0] else {
            panic!("header");
        };
        assert_eq!(header.active_pids, vec![5]);
        assert_eq!(header.unsupported_pids, vec![12]);
        assert_eq!(header.provenance, "vehicle-diagnostic");
        assert!(!header.connection.hardware_verified);

        let mut callbacks = 0;
        let result = run(
            &mut session,
            config(vec![12], 1),
            &AtomicBool::new(false),
            &mut clock,
            |_| {
                callbacks += 1;
                Ok(())
            },
        );
        assert!(matches!(result, Err(LogError::NoSupportedPids)));
        assert_eq!(callbacks, 0);
        assert_eq!(session.reads, vec![5]);
    }

    #[test]
    fn fatal_error_finishes_failed_log_without_further_reads() {
        let (mut session, mut clock) =
            fixtures(vec![12, 5], vec![Step::Good, Step::Fatal, Step::Good]);
        let (summary, events) = capture(
            &mut session,
            config(vec![12, 5], 3),
            &AtomicBool::new(false),
            &mut clock,
        );
        assert_eq!(summary.status, LogStatus::Failed);
        assert!(!summary.complete);
        assert_eq!(summary.completed_cycles, 0);
        assert_eq!(summary.observations, 1);
        assert_eq!(summary.issue.as_ref().unwrap().code, "adapter_timeout");
        assert_eq!(session.reads, vec![12, 5]);
        assert!(matches!(events.last(), Some(LogEvent::SessionEnd(_))));
    }

    #[test]
    fn inconsistent_or_nonfinite_samples_fail_before_serialization() {
        for step in [Step::WrongSource, Step::Nonfinite] {
            let (mut session, mut clock) = fixtures(vec![12], vec![step]);
            let (summary, events) = capture(
                &mut session,
                config(vec![12], 2),
                &AtomicBool::new(false),
                &mut clock,
            );
            assert_eq!(summary.status, LogStatus::Failed);
            assert_eq!(summary.observations, 0);
            assert_eq!(summary.issue.unwrap().code, "invalid_diagnostic_sample");
            assert_eq!(events.len(), 2);
            assert_eq!(session.reads.len(), 1);
        }
    }

    #[test]
    fn cycles_are_bounded_and_intervals_do_not_accumulate_catch_up_work() {
        let (mut session, mut clock) = fixtures(vec![12], vec![]);
        session.read_duration = Duration::from_millis(150);
        let (summary, _) = capture(
            &mut session,
            config(vec![12], 3),
            &AtomicBool::new(false),
            &mut clock,
        );
        assert_eq!((summary.completed_cycles, summary.elapsed_ms), (3, 450));
        assert_eq!(session.reads.len(), 3);
        assert!(clock.sleeps.is_empty());
    }

    #[test]
    fn cancellation_before_start_reads_nothing_and_during_sleep_is_prompt() {
        let (mut session, mut clock) = fixtures(vec![12], vec![]);
        let (summary, events) = capture(
            &mut session,
            config(vec![12], 3),
            &AtomicBool::new(true),
            &mut clock,
        );
        assert_eq!(summary.status, LogStatus::Cancelled);
        assert!(session.reads.is_empty());
        assert_eq!(events.len(), 2);

        let cancel = Arc::new(AtomicBool::new(false));
        clock.cancel_at = Some((Duration::from_millis(60), cancel.clone()));
        let (summary, _) = capture(&mut session, config(vec![12], 3), &cancel, &mut clock);
        assert_eq!(summary.status, LogStatus::Cancelled);
        assert_eq!(summary.elapsed_ms, 60);
        assert_eq!(summary.completed_cycles, 1);
        assert_eq!(session.reads, vec![12]);
        assert!(clock.sleeps.iter().all(|duration| *duration <= SLEEP_SLICE));
    }

    #[test]
    fn cancellation_and_deadline_during_pacing_prevent_transmission() {
        for stop in [false, true] {
            let (mut session, mut clock) = fixtures(vec![12], vec![]);
            session.request_delay = Duration::from_millis(100);
            let cancel = Arc::new(AtomicBool::new(false));
            if stop {
                clock.cancel_at = Some((Duration::from_millis(50), cancel.clone()));
            }
            let mut config = config(vec![12], 1);
            config.max_duration_ms = 100;
            let (summary, events) = capture(&mut session, config, &cancel, &mut clock);
            assert_eq!(
                summary.status,
                if stop {
                    LogStatus::Cancelled
                } else {
                    LogStatus::DurationLimit
                }
            );
            assert_eq!(summary.elapsed_ms, if stop { 50 } else { 100 });
            assert!(session.reads.is_empty());
            assert_eq!(events.len(), 2);
        }
    }

    #[test]
    fn deadline_stops_before_next_command_and_excludes_prior_clock_time() {
        let (mut session, mut clock) = fixtures(vec![12, 5], vec![]);
        clock.time.set(Duration::from_secs(20));
        session.read_duration = Duration::from_millis(150);
        let mut config = config(vec![12, 5], 3);
        config.max_duration_ms = 100;
        let (summary, _) = capture(&mut session, config, &AtomicBool::new(false), &mut clock);
        assert_eq!(summary.status, LogStatus::DurationLimit);
        assert_eq!(
            (
                summary.completed_cycles,
                summary.observations,
                summary.elapsed_ms
            ),
            (0, 1, 150)
        );
        assert_eq!(session.reads, vec![12]);

        let (mut session, mut clock) = fixtures(vec![12], vec![]);
        let mut config = super::LogConfig {
            pids: vec![12],
            cycles: 5,
            interval_ms: 1_000,
            max_duration_ms: 100,
        };
        let (summary, _) = capture(
            &mut session,
            config.clone(),
            &AtomicBool::new(false),
            &mut clock,
        );
        assert_eq!(summary.status, LogStatus::DurationLimit);
        assert_eq!(summary.elapsed_ms, 100);
        assert_eq!(session.reads.len(), 1);
        config.cycles = 1;
        let (summary, _) = capture(&mut session, config, &AtomicBool::new(false), &mut clock);
        assert!(summary.complete);
    }

    #[test]
    fn output_failure_stops_reads_and_never_attempts_another_callback() {
        for fail_at in 1..=3 {
            let (mut session, mut clock) = fixtures(vec![12, 5], vec![]);
            let mut callbacks = 0;
            let error = run(
                &mut session,
                config(vec![12, 5], 2),
                &AtomicBool::new(false),
                &mut clock,
                |_| {
                    callbacks += 1;
                    if callbacks == fail_at {
                        Err("output closed".into())
                    } else {
                        Ok(())
                    }
                },
            )
            .unwrap_err();
            assert_eq!(error.code(), "log_output_failed");
            assert_eq!(callbacks, fail_at);
            assert_eq!(session.reads.len(), fail_at - 1);
        }
        let (mut session, mut clock) = fixtures(vec![12], vec![]);
        let error = run(
            &mut session,
            config(vec![12], 1),
            &AtomicBool::new(false),
            &mut clock,
            |event| {
                if matches!(event, LogEvent::SessionEnd(_)) {
                    Err("final write failed".into())
                } else {
                    Ok(())
                }
            },
        )
        .unwrap_err();
        assert_eq!(error.code(), "log_output_failed");
        assert_eq!(session.reads.len(), 1);
    }

    #[test]
    fn configuration_defaults_bounds_and_unknown_fields_are_strict() {
        assert_eq!(
            serde_json::from_str::<LogConfig>("{}").unwrap(),
            LogConfig::default()
        );
        assert!(serde_json::from_str::<LogConfig>(r#"{"interval_ms":100}"#).is_err());
        assert!(serde_json::from_str::<LogConfig>(r#"{"cycles":-1}"#).is_err());
        for invalid in [
            LogConfig {
                pids: vec![],
                ..LogConfig::default()
            },
            LogConfig {
                pids: vec![12, 12],
                ..LogConfig::default()
            },
            LogConfig {
                pids: vec![0],
                ..LogConfig::default()
            },
            LogConfig {
                pids: vec![0x20],
                ..LogConfig::default()
            },
            LogConfig {
                pids: vec![0xFF],
                ..LogConfig::default()
            },
            LogConfig {
                pids: vec![12; 13],
                ..LogConfig::default()
            },
            LogConfig {
                cycles: 0,
                ..LogConfig::default()
            },
            LogConfig {
                cycles: 601,
                ..LogConfig::default()
            },
            LogConfig {
                interval_ms: 99,
                ..LogConfig::default()
            },
            LogConfig {
                interval_ms: 60_001,
                ..LogConfig::default()
            },
            LogConfig {
                max_duration_ms: 99,
                ..LogConfig::default()
            },
            LogConfig {
                max_duration_ms: 3_600_001,
                ..LogConfig::default()
            },
        ] {
            let (mut session, mut clock) = fixtures(vec![12], vec![]);
            let result = run(
                &mut session,
                invalid,
                &AtomicBool::new(false),
                &mut clock,
                |_| panic!("invalid config emitted output"),
            );
            assert!(matches!(result, Err(LogError::InvalidConfig(_))));
            assert!(session.reads.is_empty());
        }
        LogConfig {
            pids: vec![12],
            cycles: 600,
            interval_ms: 60_000,
            max_duration_ms: 3_600_000,
        }
        .validate()
        .unwrap();
    }
}
