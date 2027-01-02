//! One exclusive, cancellable diagnostic operation per desktop process.
use crate::error::NativeError;
use crate::obd_trace::{Brief, Preview, Store, Transcript};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{ipc::Channel, State};
use wraith_obd::{
    elm::{AdapterCheck, ConnectionConfig, ConnectionInfo, ElmSession, Expected},
    logging::{self, LogConfig, LogEvent, LogSummary, SessionLog},
    replay::{ReplayError, ReplayRequest},
    review, transport,
};

#[derive(Default)]
pub struct ObdState {
    active: Arc<Mutex<Option<Arc<AtomicBool>>>>,
    trace: Store,
}

struct Operation {
    owner: Arc<Mutex<Option<Arc<AtomicBool>>>>,
    cancel: Arc<AtomicBool>,
    trace: Store,
}

impl ObdState {
    fn claim(&self) -> Result<Operation, NativeError> {
        let mut active = self
            .active
            .lock()
            .map_err(|_| NativeError::internal("Diagnostic worker lock failed"))?;
        if active.is_some() {
            return Err(NativeError::new(
                "operation_active",
                "A diagnostic operation is already active; cancel it and wait for it to finish",
            ));
        }
        let cancel = Arc::new(AtomicBool::new(false));
        *active = Some(Arc::clone(&cancel));
        Ok(Operation {
            owner: Arc::clone(&self.active),
            trace: self.trace.clone(),
            cancel,
        })
    }

    pub fn cancel(&self) -> bool {
        if let Ok(active) = self.active.lock() {
            if let Some(cancel) = active.as_ref() {
                cancel.store(true, Ordering::Release);
                return true;
            }
        }
        false
    }
}

#[tauri::command]
pub fn obd_last_trace(
    state: State<'_, ObdState>,
    id: Option<u64>,
) -> Result<Option<Transcript>, NativeError> {
    // Copy only between operations. Never block a running serial read with a large snapshot.
    let _operation = state.claim()?;
    Ok(state.trace.snapshot(id))
}

#[tauri::command]
pub fn obd_trace_preview(state: State<'_, ObdState>) -> Option<Preview> {
    // Never claim, start, cancel or communicate with a serial operation.
    // A concurrent update may skip a display refresh.
    state.trace.preview()
}

#[tauri::command]
pub fn obd_trace_list(state: State<'_, ObdState>) -> Result<Vec<Brief>, NativeError> {
    let _operation = state.claim()?;
    state
        .trace
        .list()
        .ok_or_else(|| NativeError::internal("Private history unavailable"))
}

#[tauri::command]
pub fn obd_trace_clear(state: State<'_, ObdState>) -> Result<(), NativeError> {
    let _operation = state.claim()?;
    if !state.trace.clear() {
        return Err(NativeError::internal("Could not clear the private history"));
    }
    Ok(())
}

impl Drop for Operation {
    fn drop(&mut self) {
        if let Ok(mut active) = self.owner.lock() {
            *active = None;
        }
    }
}

fn connect(
    config: ConnectionConfig,
    expected: Expected<'_>,
    operation: &Operation,
) -> Result<ElmSession, NativeError> {
    expected.validate(&config)?;
    let transport = open(&config, operation)?;
    Ok(ElmSession::connect_checked(
        transport,
        config,
        expected,
        &operation.cancel,
    )?)
}

fn open(
    config: &ConnectionConfig,
    operation: &Operation,
) -> Result<Box<dyn transport::Transport>, NativeError> {
    operation.trace.reset();
    Ok(operation
        .trace
        .observe(open_port(config, operation)?, config))
}

fn open_port(
    config: &ConnectionConfig,
    operation: &Operation,
) -> Result<Box<dyn transport::Transport>, NativeError> {
    if operation.cancel.load(Ordering::Acquire) {
        return Err(NativeError::new(
            "cancelled",
            "Cancelled before opening the adapter",
        ));
    }
    if config.expected_port_fingerprint.is_none() {
        return Err(NativeError::new(
            "port_changed",
            "Scan for adapters and select a current port before connecting.",
        ));
    }
    Ok(transport::open_serial(config)?)
}

#[tauri::command]
pub async fn obd_adapter(
    connection: ConnectionConfig,
    state: State<'_, ObdState>,
) -> Result<AdapterCheck, NativeError> {
    connection.validate()?;
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let transport = open(&connection, &operation)?;
        Ok(ElmSession::check_adapter(
            transport,
            connection,
            &operation.cancel,
        )?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_link_monitor(
    connection: ConnectionConfig,
    expected_adapter_identity: String,
    seconds: u16,
    events: Channel<wraith_obd::elm::monitor::Chunk>,
    state: State<'_, ObdState>,
) -> Result<wraith_obd::elm::monitor::Capture, NativeError> {
    use wraith_obd::elm::monitor;
    monitor::validate(&connection, &expected_adapter_identity, seconds)?;
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        // RX has its own bounded stream capture, separate from transactional ELM evidence.
        let transport = open_port(&connection, &operation)?;
        Ok(monitor::receive(
            transport,
            connection,
            &expected_adapter_identity,
            seconds,
            &operation.cancel,
            |chunk| events.send(chunk).is_ok(),
        )?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_replay(
    request: ReplayRequest,
    state: State<'_, ObdState>,
) -> Result<SessionLog, NativeError> {
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        request
            .collect(&operation.cancel)
            .map_err(|error| match error {
                ReplayError::Obd(error) => NativeError::from(error),
                ReplayError::Log(error) => NativeError::from(error),
            })
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_replay_stream(
    request: ReplayRequest,
    events: Channel<LogEvent>,
    state: State<'_, ObdState>,
) -> Result<LogSummary, NativeError> {
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        request
            .stream(&operation.cancel, |event| {
                events.send(event).map_err(|error| error.to_string())
            })
            .map_err(|error| match error {
                ReplayError::Obd(error) => NativeError::from(error),
                ReplayError::Log(error) => NativeError::from(error),
            })
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_review(text: String) -> Result<(SessionLog, review::Review), NativeError> {
    tauri::async_runtime::spawn_blocking(move || {
        let invalid =
            |error: review::ReviewError| NativeError::new("invalid_log", error.to_string());
        let log = review::parse(&text).map_err(invalid)?;
        let report = review::review(&log).map_err(invalid)?;
        Ok((log, report))
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_review_discovery(
    text: String,
) -> Result<wraith_obd::discovery::Review, NativeError> {
    tauri::async_runtime::spawn_blocking(move || {
        wraith_obd::discovery::parse(&text).map_err(|e| NativeError::new("invalid_discovery", e))
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_review_status(
    text: String,
) -> Result<wraith_obd::status::EmissionStatus, NativeError> {
    tauri::async_runtime::spawn_blocking(move || {
        wraith_obd::status::parse(&text).map_err(|e| NativeError::new("invalid_status", e))
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_vpw_check(
    connection: ConnectionConfig,
    expected_adapter_identity: String,
    state: State<'_, ObdState>,
) -> Result<wraith_obd::elm::VpwCheck, NativeError> {
    wraith_obd::elm::validate_vpw_check(&connection, &expected_adapter_identity)?;
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let transport = open(&connection, &operation)?;
        Ok(ElmSession::vpw_check(
            transport,
            connection,
            &expected_adapter_identity,
            &operation.cancel,
        )?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_probe(
    connection: ConnectionConfig,
    expected_adapter_identity: String,
    state: State<'_, ObdState>,
) -> Result<ConnectionInfo, NativeError> {
    connection.validate()?;
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let session = connect(
            connection,
            Expected::Adapter(&expected_adapter_identity),
            &operation,
        )?;
        Ok(session.info().clone())
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_vpw_detail(
    connection: ConnectionConfig,
    expected_discovery: ConnectionInfo,
    request: wraith_obd::elm::detail::Request,
    state: State<'_, ObdState>,
) -> Result<wraith_obd::elm::detail::Report, NativeError> {
    use wraith_obd::elm::detail;
    detail::validate(&connection, &expected_discovery, request)?;
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let session = connect(
            connection,
            Expected::Discovery(&expected_discovery),
            &operation,
        )?;
        Ok(session.vpw_detail(request, &operation.cancel)?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_status(
    connection: ConnectionConfig,
    expected_discovery: ConnectionInfo,
    state: State<'_, ObdState>,
) -> Result<wraith_obd::status::EmissionStatus, NativeError> {
    if !expected_discovery.supported_pids.contains(&1) {
        return Err(wraith_obd::elm::ObdError::UnsupportedPid(1).into());
    }
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let session = connect(
            connection,
            Expected::Discovery(&expected_discovery),
            &operation,
        )?;
        Ok(session.emission_status(&operation.cancel)?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub fn obd_replay_status(
    scenario: wraith_obd::replay::StatusDemo,
) -> Result<wraith_obd::status::EmissionStatus, NativeError> {
    scenario.run(&AtomicBool::new(false)).map_err(|e| match e {
        ReplayError::Obd(error) => NativeError::from(error),
        ReplayError::Log(error) => NativeError::from(error),
    })
}

#[tauri::command]
pub fn obd_replay_ids(
    scenario: wraith_obd::replay::IdDemo,
) -> Result<wraith_obd::calibration::CalibrationInfo, NativeError> {
    scenario.run(&AtomicBool::new(false)).map_err(|e| match e {
        ReplayError::Obd(error) => NativeError::from(error),
        ReplayError::Log(error) => NativeError::from(error),
    })
}

#[tauri::command]
pub async fn obd_calibration_ids(
    connection: ConnectionConfig,
    expected_discovery: ConnectionInfo,
    state: State<'_, ObdState>,
) -> Result<wraith_obd::calibration::CalibrationInfo, NativeError> {
    wraith_obd::calibration::validate_target(&connection)?;
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let session = connect(
            connection,
            Expected::Discovery(&expected_discovery),
            &operation,
        )?;
        Ok(session.calibration_ids(&operation.cancel)?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_read(
    connection: ConnectionConfig,
    expected_discovery: ConnectionInfo,
    pids: Option<Vec<u8>>,
    state: State<'_, ObdState>,
) -> Result<SessionLog, NativeError> {
    let config = LogConfig {
        pids: pids.unwrap_or_else(|| LogConfig::default().pids),
        cycles: 1,
        ..LogConfig::default()
    };
    connection.validate()?;
    config.validate()?;
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = connect(
            connection,
            Expected::Discovery(&expected_discovery),
            &operation,
        )?;
        Ok(logging::collect(&mut session, config, &operation.cancel)?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn obd_log(
    connection: ConnectionConfig,
    expected_discovery: ConnectionInfo,
    config: LogConfig,
    events: Channel<LogEvent>,
    state: State<'_, ObdState>,
) -> Result<LogSummary, NativeError> {
    connection.validate()?;
    config.validate()?;
    let operation = state.claim()?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = connect(
            connection,
            Expected::Discovery(&expected_discovery),
            &operation,
        )?;
        Ok(logging::run(
            &mut session,
            config,
            &operation.cancel,
            &mut logging::SystemLogClock::new(),
            |event| events.send(event).map_err(|error| error.to_string()),
        )?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub fn obd_cancel(state: State<'_, ObdState>) -> bool {
    state.cancel()
}

#[tauri::command]
pub fn obd_catalog() -> Vec<wraith_obd::pid::PidDefinition> {
    wraith_obd::pid::catalog()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_remains_exclusive_until_cancelled_operation_drops() {
        let state = ObdState::default();
        assert!(!state.cancel());
        let first = state.claim().unwrap();
        assert_eq!(state.claim().err().unwrap().code, "operation_active");
        assert!(state.cancel());
        assert!(first.cancel.load(Ordering::Acquire));
        assert!(state.claim().is_err());
        drop(first);
        let second = state.claim().unwrap();
        assert!(!second.cancel.load(Ordering::Acquire));
    }

    #[test]
    fn missing_scan_fingerprint_is_rejected_before_port_access() {
        let config: ConnectionConfig = serde_json::from_str(r#"{"port":"never-opened"}"#).unwrap();
        let error = open(&config, &ObdState::default().claim().unwrap())
            .err()
            .unwrap();
        assert_eq!(error.code, "port_changed");
    }

    #[test]
    fn cancellation_before_opening_is_a_coded_rejection() {
        let config = ConnectionConfig {
            port: "never-opened".into(),
            expected_port_fingerprint: None,
            baud_rate: 38_400,
            protocol: Default::default(),
            ecu_source: None,
            command_timeout_ms: 1500,
        };
        let operation = ObdState::default().claim().unwrap();
        operation.cancel.store(true, Ordering::Release);
        let error = connect(config, Expected::Any, &operation).err().unwrap();
        assert_eq!(error.code, "cancelled");
    }
}
