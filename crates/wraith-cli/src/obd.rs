//! Hardware access is confined to explicit, validated diagnostic commands.
use crate::{args, output, ApiError, EmptyArgs};
use serde::{de::DeserializeOwned, Deserialize, Deserializer};
use serde_json::{value::RawValue, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use wraith_obd::{
    elm::{ConnectionConfig, ConnectionInfo, ElmSession, Expected},
    logging::{self, LogConfig},
    replay::{ReplayError, ReplayRequest},
    review, transport,
};

// serde also accepts positional arrays for structs. Hardware selections must
// use explicitly named fields. Preserve duplicate-key detection with RawValue.
fn named_object<'de, D: Deserializer<'de>, T: DeserializeOwned>(input: D) -> Result<T, D::Error> {
    let raw = <&RawValue>::deserialize(input)?;
    if !raw.get().starts_with('{') {
        return Err(serde::de::Error::custom(
            "expected a JSON object with named fields",
        ));
    }
    serde_json::from_str(raw.get()).map_err(serde::de::Error::custom)
}

fn discovery<'de, D: Deserializer<'de>>(input: D) -> Result<Option<ConnectionInfo>, D::Error> {
    named_object(input).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AdapterArgs {
    #[serde(deserialize_with = "named_object")]
    connection: ConnectionConfig,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProbeArgs {
    expected_adapter_identity: Option<String>,
    #[serde(deserialize_with = "named_object")]
    connection: ConnectionConfig,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VpwCheckArgs {
    expected_adapter_identity: String,
    #[serde(deserialize_with = "named_object")]
    connection: ConnectionConfig,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LinkMonitorArgs {
    #[serde(deserialize_with = "named_object")]
    connection: ConnectionConfig,
    expected_adapter_identity: String,
    seconds: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DetailArgs {
    #[serde(deserialize_with = "named_object")]
    connection: ConnectionConfig,
    #[serde(deserialize_with = "named_object")]
    expected_discovery: ConnectionInfo,
    #[serde(deserialize_with = "named_object")]
    request: wraith_obd::elm::detail::Request,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StatusDemoArgs {
    scenario: wraith_obd::replay::StatusDemo,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IdDemoArgs {
    scenario: wraith_obd::replay::IdDemo,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StatusArgs {
    #[serde(deserialize_with = "named_object")]
    connection: ConnectionConfig,
    #[serde(deserialize_with = "named_object")]
    expected_discovery: ConnectionInfo,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewArgs {
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SourceArgs {
    #[serde(deserialize_with = "named_object")]
    connection: ConnectionConfig,
    #[serde(default, deserialize_with = "discovery")]
    expected_discovery: Option<ConnectionInfo>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReadArgs {
    #[serde(default, deserialize_with = "discovery")]
    expected_discovery: Option<ConnectionInfo>,
    #[serde(deserialize_with = "named_object")]
    connection: ConnectionConfig,
    #[serde(default = "default_pids")]
    pids: Vec<u8>,
}

fn default_pids() -> Vec<u8> {
    LogConfig::default().pids
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LogArgs {
    #[serde(default, deserialize_with = "discovery")]
    expected_discovery: Option<ConnectionInfo>,
    #[serde(deserialize_with = "named_object")]
    pub connection: ConnectionConfig,
    #[serde(default, deserialize_with = "named_object")]
    pub config: LogConfig,
}

fn connect(
    config: ConnectionConfig,
    expected: Expected<'_>,
    cancel: &AtomicBool,
) -> Result<ElmSession, ApiError> {
    expected.validate(&config).map_err(obd_error)?;
    let transport = open(&config, cancel)?;
    ElmSession::connect_checked(transport, config, expected, cancel).map_err(obd_error)
}

fn expected(info: &Option<ConnectionInfo>) -> Expected<'_> {
    info.as_ref().map(Expected::Discovery).unwrap_or_default()
}

fn open(
    config: &ConnectionConfig,
    cancel: &AtomicBool,
) -> Result<Box<dyn transport::Transport>, ApiError> {
    config.validate().map_err(obd_error)?;
    if cancel.load(Ordering::Relaxed) {
        return Err(ApiError::new(
            "cancelled",
            "Cancelled before opening the adapter",
        ));
    }
    transport::open_serial(config).map_err(obd_error)
}

fn validate_log(input: &LogArgs) -> Result<(), ApiError> {
    input.connection.validate().map_err(obd_error)?;
    input.config.validate().map_err(log_error)
}

pub(super) fn log_error(error: logging::LogError) -> ApiError {
    ApiError::new(error.code(), error.to_string())
}

fn obd_error(error: wraith_obd::elm::ObdError) -> ApiError {
    let api_error = ApiError::new(error.code(), error.to_string());
    match error.details() {
        Some(details) => api_error.with_details(details),
        None => api_error,
    }
}

fn replay_error(error: ReplayError) -> ApiError {
    match error {
        ReplayError::Obd(error) => obd_error(error),
        ReplayError::Log(error) => log_error(error),
    }
}

pub(super) fn stream(
    command: &str,
    input: &RawValue,
    cancel: &AtomicBool,
    emit: impl FnMut(logging::LogEvent) -> Result<(), String>,
) -> Result<logging::LogSummary, ApiError> {
    match command {
        "obd.replay" => args::<ReplayRequest>(input)?
            .stream(cancel, emit)
            .map_err(replay_error),
        "obd.log" => {
            let input: LogArgs = args(input)?;
            validate_log(&input)?;
            let mut session = connect(
                input.connection,
                expected(&input.expected_discovery),
                cancel,
            )?;
            logging::run(
                &mut session,
                input.config,
                cancel,
                &mut logging::SystemLogClock::new(),
                emit,
            )
            .map_err(log_error)
        }
        _ => Err(ApiError::new(
            "invalid_stream_command",
            "wraith stream accepts only obd.log or obd.replay",
        )),
    }
}

pub(super) fn dispatch(
    command: &str,
    input: &RawValue,
    cancel: &AtomicBool,
) -> Result<Value, ApiError> {
    match command {
        "obd.catalog" => {
            let _: EmptyArgs = args(input)?;
            output(wraith_obd::pid::catalog())
        }
        "obd.adapter" => {
            let input: AdapterArgs = args(input)?;
            let transport = open(&input.connection, cancel)?;
            output(
                ElmSession::check_adapter(transport, input.connection, cancel)
                    .map_err(obd_error)?,
            )
        }
        "obd.replay" => output(
            args::<ReplayRequest>(input)?
                .collect(cancel)
                .map_err(replay_error)?,
        ),
        "obd.review" => {
            let input: ReviewArgs = args(input)?;
            let report = review::parse(&input.text)
                .and_then(|log| review::review(&log))
                .map_err(|e| ApiError::new("invalid_log", e.to_string()))?;
            output(report)
        }
        "obd.link_monitor" => {
            use wraith_obd::elm::monitor;
            let input: LinkMonitorArgs = args(input)?;
            let banner = &input.expected_adapter_identity;
            monitor::validate(&input.connection, banner, input.seconds).map_err(obd_error)?;
            let transport = open(&input.connection, cancel)?;
            output(
                monitor::receive(
                    transport,
                    input.connection,
                    banner,
                    input.seconds,
                    cancel,
                    |_| true,
                )
                .map_err(obd_error)?,
            )
        }
        "obd.vpw_detail" => {
            use wraith_obd::elm::detail;
            let input: DetailArgs = args(input)?;
            detail::validate(&input.connection, &input.expected_discovery, input.request)
                .map_err(obd_error)?;
            let session = connect(
                input.connection,
                Expected::Discovery(&input.expected_discovery),
                cancel,
            )?;
            output(
                session
                    .vpw_detail(input.request, cancel)
                    .map_err(obd_error)?,
            )
        }
        "obd.vpw_check" => {
            let input: VpwCheckArgs = args(input)?;
            let banner = &input.expected_adapter_identity;
            wraith_obd::elm::validate_vpw_check(&input.connection, banner).map_err(obd_error)?;
            let transport = open(&input.connection, cancel)?;
            output(
                ElmSession::vpw_check(transport, input.connection, banner, cancel)
                    .map_err(obd_error)?,
            )
        }
        "obd.probe" => {
            let input: ProbeArgs = args(input)?;
            let guard = input
                .expected_adapter_identity
                .as_deref()
                .map(Expected::Adapter)
                .unwrap_or_default();
            let session = connect(input.connection, guard, cancel)?;
            // Dropping the exclusively owned session releases the serial port.
            output(session.info())
        }
        "obd.review_discovery" => {
            let input: ReviewArgs = args(input)?;
            let result = wraith_obd::discovery::parse(&input.text)
                .map_err(|e| ApiError::new("invalid_discovery", e))?;
            Ok(result.summary)
        }
        "obd.review_status" => {
            let input: ReviewArgs = args(input)?;
            let status = wraith_obd::status::parse(&input.text)
                .map_err(|e| ApiError::new("invalid_status", e))?;
            Ok(wraith_obd::status::review(&status))
        }
        "obd.replay_status" => {
            let input: StatusDemoArgs = args(input)?;
            output(input.scenario.run(cancel).map_err(replay_error)?)
        }
        "obd.replay_ids" => {
            let input: IdDemoArgs = args(input)?;
            output(input.scenario.run(cancel).map_err(replay_error)?)
        }
        "obd.status" => {
            let input: StatusArgs = args(input)?;
            if !input.expected_discovery.supported_pids.contains(&1) {
                return Err(obd_error(wraith_obd::elm::ObdError::UnsupportedPid(1)));
            }
            let session = connect(
                input.connection,
                Expected::Discovery(&input.expected_discovery),
                cancel,
            )?;
            output(session.emission_status(cancel).map_err(obd_error)?)
        }
        "obd.calibration_ids" => {
            let input: SourceArgs = args(input)?;
            wraith_obd::calibration::validate_target(&input.connection).map_err(obd_error)?;
            output(
                connect(
                    input.connection,
                    expected(&input.expected_discovery),
                    cancel,
                )?
                .calibration_ids(cancel)
                .map_err(obd_error)?,
            )
        }
        "obd.read" => {
            let input: ReadArgs = args(input)?;
            collect(
                LogArgs {
                    connection: input.connection,
                    expected_discovery: input.expected_discovery,
                    config: LogConfig {
                        pids: input.pids,
                        cycles: 1,
                        ..LogConfig::default()
                    },
                },
                cancel,
            )
        }
        "obd.log" => collect(args(input)?, cancel),
        _ => unreachable!("only diagnostic commands are routed here"),
    }
}

fn collect(input: LogArgs, cancel: &AtomicBool) -> Result<Value, ApiError> {
    validate_log(&input)?;
    let mut session = connect(
        input.connection,
        expected(&input.expected_discovery),
        cancel,
    )?;
    output(logging::collect(&mut session, input.config, cancel).map_err(log_error)?)
}

#[cfg(test)]
mod tests {
    #[test]
    fn receiver_and_data_actions_reject_wrong_profiles_before_enumeration() {
        let call = |command: &str, args: serde_json::Value| {
            crate::handle_request(
                &serde_json::to_vec(
                    &serde_json::json!({"protocolVersion":1,"command":command,"args":args}),
                )
                .unwrap(),
            )
            .error
            .unwrap()
            .code
        };
        let mock = serde_json::json!({"port":"MOCK","expectedPortFingerprint":"1".repeat(64)});
        for (banner, seconds) in [
            ("ELM327-compatible WRAITH-Link SIM", 30),
            (wraith_obd::elm::monitor::RX, 0),
            (wraith_obd::elm::monitor::RX, 61),
        ] {
            assert_eq!(
                call(
                    "obd.link_monitor",
                    serde_json::json!({"connection":mock,"expectedAdapterIdentity":banner,"seconds":seconds})
                ),
                "invalid_connection_config"
            );
        }
        assert_eq!(
            call(
                "obd.link_monitor",
                serde_json::json!({"connection":mock,"seconds":30})
            ),
            "invalid_args"
        );
        assert_eq!(
            call(
                "obd.vpw_detail",
                serde_json::json!({"connection":mock,"request":{"kind":"pending"}})
            ),
            "invalid_args"
        );
        assert_eq!(
            call(
                "obd.vpw_detail",
                serde_json::json!({"connection":mock,"request":{"kind":"write","service":4}})
            ),
            "invalid_args"
        );
    }

    #[test]
    fn status_requires_known_discovery_and_never_opens_replay_as_hardware() {
        let run = |command: &str, args: serde_json::Value| {
            crate::handle_request(
                &serde_json::to_vec(
                    &serde_json::json!({"protocolVersion":1,"command":command,"args":args}),
                )
                .unwrap(),
            )
        };
        let demo = run(
            "obd.replay_status",
            serde_json::json!({"scenario":"vpw-codes"}),
        )
        .result
        .unwrap();
        let mut info = demo["connection"].clone();
        let connection = serde_json::json!({"port":"offline-replay","ecuSource":"10"});
        assert_eq!(
            run("obd.status", serde_json::json!({"connection":connection}))
                .error
                .unwrap()
                .code,
            "invalid_args"
        );
        assert_eq!(
            run(
                "obd.status",
                serde_json::json!({"connection":connection,"expectedDiscovery":info})
            )
            .error
            .unwrap()
            .code,
            "invalid_connection_config"
        );
        info["supportedPids"] = serde_json::json!([4]);
        assert_eq!(
            run(
                "obd.status",
                serde_json::json!({"connection":connection,"expectedDiscovery":info})
            )
            .error
            .unwrap()
            .code,
            "unsupported_pid"
        );
        assert_eq!(
            run(
                "obd.replay_status",
                serde_json::json!({"scenario":"vpw-codes","connection":connection})
            )
            .error
            .unwrap()
            .code,
            "invalid_args"
        );
    }

    use super::*;
    use crate::Response;
    use serde_json::json;
    use wraith_obd::elm::ObdError;

    #[test]
    fn inconsistent_selection_never_reaches_transport_open() {
        let config = ConnectionConfig {
            port: "never-open".into(),
            expected_port_fingerprint: None,
            baud_rate: 38400,
            ecu_source: Some("10".into()),
            protocol: Default::default(),
            command_timeout_ms: 1500,
        };
        let old = ConnectionInfo {
            port: "other-port".into(),
            baud_rate: 38400,
            ecu_source: "10".into(),
            responders: vec!["10".into()],
            adapter_identity: "ELM327".into(),
            supported_pids: vec![5, 12],
            raw_support_payloads: Vec::new(),
            protocol: wraith_obd::protocol::Protocol::J1850Vpw,
            hardware_verified: false,
        };
        for command in ["obd.log", "obd.read", "obd.calibration_ids"] {
            let args = serde_json::value::to_raw_value(
                &json!({"connection":config,"expectedDiscovery":old}),
            )
            .unwrap();
            let error = dispatch(command, &args, &AtomicBool::new(true)).unwrap_err();
            assert_eq!(error.code, "invalid_connection_config");
            for bad in [json!(null), json!([]), json!({})] {
                let args = serde_json::value::to_raw_value(
                    &json!({"connection":config,"expectedDiscovery":bad}),
                )
                .unwrap();
                let error = dispatch(command, &args, &AtomicBool::new(true)).unwrap_err();
                assert_eq!(error.code, "invalid_args");
            }
        }
    }

    #[test]
    fn ambiguous_ecu_errors_list_responders_without_message_parsing() {
        let error = obd_error(ObdError::MultipleEcus(vec!["10".into(), "18".into()]));
        let reply =
            serde_json::to_value(Response::from_error(Some("probe-1".into()), error)).unwrap();
        assert_eq!(reply["id"], "probe-1");
        assert_eq!(reply["error"]["code"], "ambiguous_ecu");
        assert_eq!(reply["error"]["details"]["responders"], json!(["10", "18"]));
        let timeout =
            serde_json::to_value(Response::from_error(None, obd_error(ObdError::Timeout))).unwrap();
        assert_eq!(timeout["error"]["code"], "adapter_timeout");
        assert!(timeout["error"].get("details").is_none());
    }
}
