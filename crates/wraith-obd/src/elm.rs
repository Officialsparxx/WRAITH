//! Serialized, read-only ELM327 sessions. Only the private command enum can
//! produce wire bytes; there is no public raw-command interface.

use crate::pid::{self, Reading};
use crate::protocol::{self, AdapterAlert, EcuResponse, ParseError, Protocol};
use crate::transport::Transport;
use crate::{calibration, status};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use thiserror::Error;

pub mod detail;
pub mod monitor;

pub const MAX_RESPONSE_BYTES: usize = 8192;
/// Older J1850 ECUs may need at least 100 ms between request starts. Use margin.
pub const MIN_REQUEST_SPACING: Duration = Duration::from_millis(120);
/// Deadline for the first request after `ATTP0`, when the adapter searches for
/// a protocol before replying. Per the ELM327 data sheet ("Bus Initiation"),
/// ISO 9141-2 and ISO 14230-4 slow initiation each take 2 to 3 seconds and
/// show no status during a search, so the search can pass several seconds
/// before CAN is tried. A larger `commandTimeoutMs` still applies.
pub const AUTO_SEARCH_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ProtocolPreference {
    #[default]
    J1850Vpw,
    Auto,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectionConfig {
    pub port: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_port_fingerprint: Option<String>,
    #[serde(default = "default_baud")]
    pub baud_rate: u32,
    #[serde(default)]
    pub protocol: ProtocolPreference,
    #[serde(default)]
    pub ecu_source: Option<String>,
    #[serde(default = "default_timeout")]
    pub command_timeout_ms: u64,
}

fn default_baud() -> u32 {
    38_400
}
fn default_timeout() -> u64 {
    1500
}

impl ConnectionConfig {
    pub fn validate(&self) -> Result<(), ObdError> {
        if self
            .expected_port_fingerprint
            .as_ref()
            .is_some_and(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err(ObdError::InvalidConfig(
                "expectedPortFingerprint must be the 64 hex digits from adapters.list".into(),
            ));
        }
        if self.port.trim().is_empty()
            || self.port.len() > 256
            || self.port.chars().any(char::is_control)
        {
            return Err(ObdError::InvalidConfig(
                "port must be an explicit nonempty serial-port name of at most 256 bytes".into(),
            ));
        }
        if !(1200..=2_000_000).contains(&self.baud_rate) {
            return Err(ObdError::InvalidConfig(
                "baudRate must be between 1200 and 2000000; automatic probing is not performed"
                    .into(),
            ));
        }
        if !(100..=10_000).contains(&self.command_timeout_ms) {
            return Err(ObdError::InvalidConfig(
                "commandTimeoutMs must be between 100 and 10000".into(),
            ));
        }
        if let Some(source) = &self.ecu_source {
            if !matches!(source.len(), 2 | 3 | 8)
                || !source.bytes().all(|byte| byte.is_ascii_hexdigit())
            {
                return Err(ObdError::InvalidConfig("ecuSource must be the exact 2-, 3-, or 8-digit hexadecimal source reported by discovery".into()));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdapterCheck {
    pub port: String,
    pub baud_rate: u32,
    pub reset_banner: String,
    pub adapter_identity: String,
    pub vehicle_queries_sent: u32,
    pub hardware_verified: bool,
    pub notes: Vec<String>,
}

impl AdapterCheck {
    pub fn consistent(&self) -> bool {
        !self.hardware_verified
            && self.vehicle_queries_sent == 0
            && !self.port.trim().is_empty()
            && self.port.len() <= 256
            && !self.port.chars().any(char::is_control)
            && (1200..=2_000_000).contains(&self.baud_rate)
            && valid_banner(&self.reset_banner)
            && valid_banner(&self.adapter_identity)
            && identity(&self.reset_banner, "ATZ").is_ok_and(|s| s == self.reset_banner)
            && identity(&self.adapter_identity, "ATI").is_ok_and(|s| s == self.adapter_identity)
            && self.notes.len() <= 8
            && self.notes.iter().all(|s| s.len() <= 1024)
    }
}

fn support_pages<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Vec<Vec<u8>>, D::Error> {
    let pages = Vec::<Vec<u8>>::deserialize(input)?;
    if !(1..=3).contains(&pages.len()) || pages.iter().any(|p| p.len() != 6) {
        return Err(serde::de::Error::custom(
            "Expected 1 to 3 six-byte PID support pages",
        ));
    }
    Ok(pages)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectionInfo {
    pub port: String,
    pub baud_rate: u32,
    pub adapter_identity: String,
    pub protocol: Protocol,
    pub ecu_source: String,
    pub responders: Vec<String>,
    pub supported_pids: Vec<u8>,
    /// Selected-source Mode 01 application payloads, in query order.
    /// Older protocol v1 files have only the resulting PID list.
    #[serde(
        default,
        deserialize_with = "support_pages",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub raw_support_payloads: Vec<Vec<u8>>,
    pub hardware_verified: bool,
}

pub(crate) fn valid_banner(banner: &str) -> bool {
    !banner.trim().is_empty()
        && banner.len() <= 256
        && banner.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
}

impl ConnectionInfo {
    fn bitmaps_match(&self) -> bool {
        if self.raw_support_payloads.is_empty() {
            return true; // Legacy v1. The report explicitly labels this as list-only.
        }
        let mut pages = self.raw_support_payloads.iter();
        let mut derived = Vec::new();
        for base in [0, 0x20, 0x40] {
            if base != 0 && !derived.contains(&base) {
                break;
            }
            let Some(payload) = pages.next() else {
                return false;
            };
            let Ok(pids) = pid::supported_pids(base, payload) else {
                return false;
            };
            derived.extend(pids);
        }
        pages.next().is_none() && derived == self.supported_pids
    }

    /// Matching for prior v1 discovery objects without stored application bytes.
    /// Every field supplied by the caller still has to match.
    fn agrees_with(&self, current: &Self) -> bool {
        if !self.raw_support_payloads.is_empty() {
            return self == current;
        }
        let mut previous = self.clone();
        previous
            .raw_support_payloads
            .clone_from(&current.raw_support_payloads);
        previous == *current
    }

    /// Consistency only. Matching metadata is not a unique device or ECU ID.
    pub(crate) fn consistent(&self) -> bool {
        !self.hardware_verified
            && !self.port.trim().is_empty()
            && self.port.len() <= 256
            && !self.port.chars().any(char::is_control)
            && valid_banner(&self.adapter_identity)
            && (1200..=2_000_000).contains(&self.baud_rate)
            && self.responders.contains(&self.ecu_source)
            && self.responders.len() <= 64
            && self.responders.windows(2).all(|w| w[0] < w[1])
            && self
                .responders
                .iter()
                .all(|s| self.protocol.valid_source(s))
            && self.bitmaps_match()
            && self.supported_pids.windows(2).all(|w| w[0] < w[1])
            && self.supported_pids.iter().all(|&pid| {
                (1..=96).contains(&pid)
                    && (pid <= 32 || self.supported_pids.contains(&32))
                    && (pid <= 64 || self.supported_pids.contains(&64))
            })
    }
}

/// A previous adapter check can guard discovery. A previous discovery also
/// guards the selected module, respondent list and PID set before sampling.
#[derive(Clone, Copy, Default)]
pub enum Expected<'a> {
    #[default]
    Any,
    Adapter(&'a str),
    Discovery(&'a ConnectionInfo),
}

impl<'a> Expected<'a> {
    fn banner(self) -> Option<&'a str> {
        match self {
            Self::Any => None,
            Self::Adapter(s) => Some(s),
            Self::Discovery(info) => Some(&info.adapter_identity),
        }
    }

    /// Also called by hardware entry points before opening an OS port.
    pub fn validate(self, config: &ConnectionConfig) -> Result<(), ObdError> {
        config.validate()?;
        if self.banner().is_some_and(|s| !valid_banner(s)) {
            return Err(ObdError::InvalidConfig(
                "Invalid expected adapter identity".into(),
            ));
        }
        if self.banner().is_some_and(monitor::reserved) {
            return Err(monitor::unsupported());
        }
        if let Self::Discovery(info) = self {
            if !info.consistent()
                || info.port == "offline-replay"
                || info.port != config.port
                || info.baud_rate != config.baud_rate
                || (config.protocol == ProtocolPreference::J1850Vpw
                    && info.protocol != Protocol::J1850Vpw)
                || !config
                    .ecu_source
                    .as_ref()
                    .is_some_and(|source| source.eq_ignore_ascii_case(&info.ecu_source))
            {
                return Err(ObdError::InvalidConfig("expectedDiscovery must match the selected port, baud rate, protocol and explicit ECU source".into()));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PidSample {
    pub pid: u8,
    pub source: String,
    pub reading: Reading,
    pub raw_payload: Vec<u8>,
    pub latency_ms: u64,
}

/// Deliberately not a ConnectionInfo. One bitmap cannot authorize logging,
/// identify a controller, or stand in for discovery of subsequent pages.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VpwCheck {
    pub port: String,
    pub baud_rate: u32,
    pub adapter_identity: String,
    pub latency_ms: u64,
    pub replies: Vec<VpwReply>,
    pub hardware_verified: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VpwReply {
    pub source: String,
    /// Complete validated line including J1850 header and CRC.
    pub frame: String,
    pub supported_pids: Vec<u8>,
}

struct FirstPage {
    responses: Vec<EcuResponse>,
    lines: Vec<String>,
    latency_ms: u64,
}

pub fn validate_vpw_check(config: &ConnectionConfig, banner: &str) -> Result<(), ObdError> {
    Expected::Adapter(banner).validate(config)?;
    if config.expected_port_fingerprint.is_none()
        || config.protocol != ProtocolPreference::J1850Vpw
        || config.ecu_source.is_some()
        || !identity(banner, "ATI").is_ok_and(|value| value == banner)
    {
        return Err(ObdError::InvalidConfig(
            "The one-request check requires a scanned port fingerprint, checked adapter identity, J1850 VPW and no preselected ECU".into(),
        ));
    }
    Ok(())
}

#[derive(Debug, Error)]
pub enum ObdError {
    #[error("Invalid connection configuration: {0}")]
    InvalidConfig(String),
    #[error("Serial I/O failed: {0}")]
    Transport(String),
    #[error("Adapter command exceeded its deadline; the session is closed")]
    Timeout,
    #[error("Received WRAITH-Link passive listener output. This mode has no ELM command channel. No vehicle query was sent.")]
    PassiveListener,
    #[error("Adapter response exceeded 8192 bytes; the session is closed")]
    ResponseTooLarge,
    #[error("Malformed adapter response: {0}")]
    MalformedResponse(String),
    #[error("Adapter rejected initialization: {0}")]
    Adapter(String),
    #[error("Adapter rejected initialization: {0}")]
    SetupAlert(AdapterAlert),
    #[error("Multiple ECUs responded ({0:?}); specify ecuSource explicitly")]
    MultipleEcus(Vec<String>),
    #[error("The selected ECU source {0} did not respond")]
    EcuNotFound(String),
    #[error("PID 0x{0:02X} is not supported by the selected ECU or implemented decoder")]
    UnsupportedPid(u8),
    #[error("The adapter selected a protocol inconsistent with the requested protocol")]
    ProtocolMismatch,
    #[error("The adapter banner changed. Check the selected port and repeat the adapter check.")]
    AdapterChanged,
    #[error("The selected port disappeared or its device metadata changed. Scan and select the adapter again.")]
    PortChanged,
    #[error("Discovery changed. Review the active protocol, responding ECUs and available PIDs before retrying.")]
    DiscoveryChanged,
    #[error("The session is closed; explicitly reconnect before further reads")]
    Closed,
    #[error("Diagnostic operation was cancelled; the port is closed")]
    Cancelled,
    #[error("{0}")]
    Parse(#[from] ParseError),
    #[error("{command} · {source}")]
    AtCommand {
        command: String,
        #[source]
        source: Box<ObdError>,
    },
}

impl ObdError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidConfig(_) => "invalid_connection_config",
            Self::Transport(_) => "adapter_io",
            Self::Timeout => "adapter_timeout",
            Self::PassiveListener => "passive_listener",
            Self::ResponseTooLarge => "adapter_response_too_large",
            Self::MalformedResponse(_) => "malformed_response",
            Self::Adapter(_) | Self::SetupAlert(_) => "adapter_error",
            Self::MultipleEcus(_) => "ambiguous_ecu",
            Self::EcuNotFound(_) => "ecu_not_found",
            Self::UnsupportedPid(_) => "unsupported_pid",
            Self::ProtocolMismatch => "protocol_mismatch",
            Self::AdapterChanged => "adapter_changed",
            Self::PortChanged => "port_changed",
            Self::DiscoveryChanged => "discovery_changed",
            Self::Closed => "session_closed",
            Self::Cancelled => "cancelled",
            Self::Parse(error) => error.code(),
            Self::AtCommand { source, .. } => source.code(),
        }
    }

    /// Only an explicitly completed NO DATA response can preserve framing.
    pub fn is_recoverable(&self) -> bool {
        match self {
            Self::Parse(error) => error.recoverable(),
            Self::AtCommand { source, .. } => source.is_recoverable(),
            _ => false,
        }
    }

    /// Only attach commands issued by the private, typed command set.
    /// Never echo arbitrary response bytes into a diagnostic trace.
    pub(crate) fn at(self, command: &str) -> Self {
        match self {
            Self::AtCommand { .. } | Self::Cancelled => self,
            _ => Self::AtCommand {
                command: command.to_owned(),
                source: Box::new(self),
            },
        }
    }

    pub fn adapter_command(&self) -> Option<&str> {
        match self {
            Self::AtCommand { command, .. } => Some(command),
            _ => None,
        }
    }

    pub fn adapter_alert(&self) -> Option<AdapterAlert> {
        match self {
            Self::SetupAlert(alert) | Self::Parse(ParseError::AdapterStatus(alert)) => Some(*alert),
            Self::AtCommand { source, .. } => source.adapter_alert(),
            _ => None,
        }
    }

    pub fn details(&self) -> Option<serde_json::Value> {
        if let Some(responders) = self.responders() {
            Some(serde_json::json!({"responders":responders}))
        } else {
            let mut fields = serde_json::Map::new();
            if let Some(command) = self.adapter_command() {
                fields.insert("adapterCommand".into(), command.into());
            }
            if let Some(alert) = self.adapter_alert() {
                fields.insert("adapterAlert".into(), serde_json::json!(alert));
            }
            (!fields.is_empty()).then_some(fields.into())
        }
    }

    /// Discovered source addresses when `ecuSource` must be chosen explicitly,
    /// so a caller can offer them without parsing the error message.
    pub fn responders(&self) -> Option<&[String]> {
        match self {
            Self::MultipleEcus(responders) => Some(responders),
            Self::AtCommand { source, .. } => source.responders(),
            _ => None,
        }
    }
}

enum Command {
    Reset,
    Identify,
    MemoryOff,
    EchoOff,
    LinefeedsOff,
    SpacesOn,
    HeadersOn,
    CanAutoFormat,
    CanDlcOff,
    TryProtocol(ProtocolPreference),
    DetectedProtocol,
    ProtocolClose,
    MonitorAll,
    StopLinkRx,
    Mode01(u8),
    Calibration(calibration::Query),
    ConfirmedCodes,
    PendingCodes,
    Freeze(u8),
}

impl Command {
    fn is_vehicle_query(&self) -> bool {
        matches!(
            self,
            Self::Mode01(_)
                | Self::Calibration(_)
                | Self::ConfirmedCodes
                | Self::PendingCodes
                | Self::Freeze(_)
        )
    }
    fn text(&self) -> String {
        match self {
            Self::Reset => "ATZ".into(),
            Self::Identify => "ATI".into(),
            Self::MemoryOff => "ATM0".into(),
            Self::EchoOff => "ATE0".into(),
            Self::LinefeedsOff => "ATL0".into(),
            Self::SpacesOn => "ATS1".into(),
            Self::HeadersOn => "ATH1".into(),
            Self::CanAutoFormat => "ATCAF1".into(),
            Self::CanDlcOff => "ATD0".into(),
            Self::TryProtocol(ProtocolPreference::J1850Vpw) => "ATTP2".into(),
            Self::TryProtocol(ProtocolPreference::Auto) => "ATTP0".into(),
            Self::DetectedProtocol => "ATDPN".into(),
            Self::ProtocolClose => "ATPC".into(),
            Self::MonitorAll => "ATMA".into(),
            // Only the exact, identified Link RX monitor uses a single CR to stop.
            Self::StopLinkRx => String::new(),
            Self::Mode01(pid) => format!("01{pid:02X}"),
            Self::Calibration(query) => query.text().into(),
            Self::ConfirmedCodes => "03".into(),
            Self::PendingCodes => "07".into(),
            Self::Freeze(pid) => format!("02{pid:02X}00"),
        }
    }
}

pub struct ElmSession {
    transport: Option<Box<dyn Transport>>,
    config: ConnectionConfig,
    info: ConnectionInfo,
    last_request_drained: Option<Duration>,
}

impl ElmSession {
    /// Reset and identify the selected adapter, then drop its port. Never send
    /// an OBD request, start a protocol search, or infer vehicle compatibility.
    pub fn check_adapter(
        transport: Box<dyn Transport>,
        config: ConnectionConfig,
        cancel: &AtomicBool,
    ) -> Result<AdapterCheck, ObdError> {
        let (session, reset_banner) = Self::identify(transport, config, cancel)?;
        let mut notes = vec![
            "An identity string is self-reported. Vehicle protocol and programming support remain unverified.",
        ];
        if session
            .info
            .adapter_identity
            .to_ascii_uppercase()
            .contains("V1.5")
        {
            notes.push(
                "ELM327 v1.5 is unofficial labeling. Verify actual command and bus behavior.",
            );
        }
        if !reset_banner.eq_ignore_ascii_case(&session.info.adapter_identity) {
            notes.push("Reset and identification banners differ. Record both when diagnosing this adapter.");
        }
        if reset_banner == monitor::RX {
            notes.push("WRAITH-Link receiver only. Use the input monitor. OBD requests are unavailable on this mode.");
        }
        Ok(AdapterCheck {
            port: session.info.port,
            baud_rate: session.info.baud_rate,
            reset_banner,
            adapter_identity: session.info.adapter_identity,
            vehicle_queries_sent: 0,
            hardware_verified: false,
            notes: notes.into_iter().map(str::to_owned).collect(),
        })
    }

    pub fn connect(
        transport: Box<dyn Transport>,
        config: ConnectionConfig,
    ) -> Result<Self, ObdError> {
        Self::connect_with_cancel(transport, config, &AtomicBool::new(false))
    }

    /// Cancellation is observed between transactions and serial reads.
    /// The supplied flag is not retained by the connected session.
    pub fn connect_with_cancel(
        transport: Box<dyn Transport>,
        config: ConnectionConfig,
        cancel: &AtomicBool,
    ) -> Result<Self, ObdError> {
        Self::connect_checked(transport, config, Expected::Any, cancel)
    }

    pub fn connect_checked(
        transport: Box<dyn Transport>,
        config: ConnectionConfig,
        expected: Expected<'_>,
        cancel: &AtomicBool,
    ) -> Result<Self, ObdError> {
        expected.validate(&config)?;
        let (mut session, _) = Self::identify(transport, config, cancel)?;
        if expected
            .banner()
            .is_some_and(|s| s != session.info.adapter_identity)
        {
            return Err(ObdError::AdapterChanged.at("ATI"));
        }
        if monitor::reserved(&session.info.adapter_identity) {
            return Err(monitor::unsupported());
        }
        session.discover(cancel)?;
        if let Expected::Discovery(info) = expected {
            if !info.agrees_with(session.info()) {
                return Err(ObdError::DiscoveryChanged);
            }
        }
        Ok(session)
    }

    fn identify(
        transport: Box<dyn Transport>,
        config: ConnectionConfig,
        cancel: &AtomicBool,
    ) -> Result<(Self, String), ObdError> {
        config.validate()?;
        check_cancel(cancel)?;
        let mut session = Self {
            transport: Some(transport),
            info: ConnectionInfo {
                port: config.port.clone(),
                baud_rate: config.baud_rate,
                adapter_identity: String::new(),
                protocol: Protocol::J1850Vpw,
                ecu_source: String::new(),
                responders: Vec::new(),
                supported_pids: Vec::new(),
                raw_support_payloads: Vec::new(),
                hardware_verified: false,
            },
            config,
            last_request_drained: None,
        };
        session
            .transport
            .as_mut()
            .ok_or(ObdError::Closed)?
            .clear_input()
            .map_err(|error| ObdError::Transport(error.to_string()))?;
        // Never send a bare CR: ELM interprets it as repeat-last-command.
        let (reset, _) = session.initialization_exchange(Command::Reset, cancel)?;
        let reset_banner = identity(&reset, "ATZ").map_err(|e| e.at("ATZ"))?;
        let (identity_response, _) = session.initialization_exchange(Command::Identify, cancel)?;
        session.info.adapter_identity =
            identity(&identity_response, "ATI").map_err(|e| e.at("ATI"))?;
        if (monitor::reserved(&reset_banner) || monitor::reserved(&session.info.adapter_identity))
            && (reset_banner != monitor::RX || session.info.adapter_identity != monitor::RX)
        {
            return Err(monitor::unsupported().at("ATI"));
        }
        Ok((session, reset_banner))
    }

    /// Issue just one functional 01 00. No automatic protocol search,
    /// additional PID pages, responder selection, or retry on failure.
    pub fn vpw_check(
        transport: Box<dyn Transport>,
        config: ConnectionConfig,
        expected_adapter_identity: &str,
        cancel: &AtomicBool,
    ) -> Result<VpwCheck, ObdError> {
        validate_vpw_check(&config, expected_adapter_identity)?;
        let (mut session, _) = Self::identify(transport, config, cancel)?;
        if session.info.adapter_identity != expected_adapter_identity {
            return Err(ObdError::AdapterChanged.at("ATI"));
        }
        let first = session.first_page(cancel)?;
        let mut replies = Vec::with_capacity(first.responses.len());
        for (reply, line) in first.responses.into_iter().zip(first.lines) {
            replies.push(VpwReply {
                source: reply.source,
                frame: line.split_ascii_whitespace().collect::<Vec<_>>().join(" "),
                supported_pids: pid::supported_pids(0, &reply.payload)?,
            });
        }
        check_cancel(cancel)?;
        Ok(VpwCheck {
            port: session.info.port,
            baud_rate: session.info.baud_rate,
            adapter_identity: session.info.adapter_identity,
            latency_ms: first.latency_ms,
            replies,
            hardware_verified: false,
        })
    }

    fn configure_format(&mut self, cancel: &AtomicBool) -> Result<(), ObdError> {
        // ATM0 prevents memory-on protocol retention. ATTP (not ATSP) avoids
        // the immediate EEPROM save performed by nonzero ATSP commands.
        let base_commands = [
            Command::MemoryOff,
            Command::EchoOff,
            Command::LinefeedsOff,
            Command::SpacesOn,
            Command::HeadersOn,
        ];
        // CAN-only formatting options are unnecessary for an explicit VPW
        // session. A VPW adapter may lack these options.
        let can_options = (self.config.protocol == ProtocolPreference::Auto)
            .then_some([Command::CanAutoFormat, Command::CanDlcOff]);
        for command in base_commands
            .into_iter()
            .chain(can_options.into_iter().flatten())
            .chain([Command::TryProtocol(self.config.protocol)])
        {
            let text = command.text();
            let (response, _) = self.initialization_exchange(command, cancel)?;
            expect_ok(&response, &text).map_err(|e| e.at(&text))?;
        }
        Ok(())
    }
    fn first_page(&mut self, cancel: &AtomicBool) -> Result<FirstPage, ObdError> {
        self.configure_format(cancel)?;
        // ATDPN is meaningful after protocol discovery, so retain the complete
        // 0100 response until the actual protocol number is known. With ATTP0
        // this request also runs the adapter's protocol search.
        let discovery_timeout = match self.config.protocol {
            ProtocolPreference::Auto => AUTO_SEARCH_TIMEOUT.max(self.command_timeout()),
            ProtocolPreference::J1850Vpw => self.command_timeout(),
        };
        let (initial, latency_ms) =
            self.initialization_exchange_within(Command::Mode01(0x00), discovery_timeout, cancel)?;
        // Reject a status even when it follows apparent frames. A reset or
        // buffer overflow invalidates the exchange before any further command.
        let initial =
            protocol::response_lines(&initial, "0100").map_err(|e| ObdError::from(e).at("0100"))?;
        let (protocol_response, _) =
            self.initialization_exchange(Command::DetectedProtocol, cancel)?;
        let lines = response_lines(&protocol_response, "ATDPN").map_err(|e| e.at("ATDPN"))?;
        if lines.len() != 1 {
            return Err(
                ObdError::MalformedResponse("Expected one protocol number".into()).at("ATDPN"),
            );
        }
        let protocol =
            Protocol::from_elm_number(&lines[0]).map_err(|e| ObdError::from(e).at("ATDPN"))?;
        if self.config.protocol == ProtocolPreference::J1850Vpw && protocol != Protocol::J1850Vpw {
            return Err(ObdError::ProtocolMismatch.at("ATDPN"));
        }
        self.info.protocol = protocol;
        let responses = protocol::parse_lines(protocol, initial.clone(), 0x00)
            .map_err(|e| ObdError::from(e).at("0100"))?;
        Ok(FirstPage {
            responses,
            lines: initial,
            latency_ms,
        })
    }

    fn discover(&mut self, cancel: &AtomicBool) -> Result<(), ObdError> {
        let FirstPage { responses, .. } = self.first_page(cancel)?;
        let protocol = self.info.protocol;
        self.info.responders = responses
            .iter()
            .map(|response| response.source.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        self.info.ecu_source = if let Some(source) = &self.config.ecu_source {
            let source = source.to_ascii_uppercase();
            if !self.info.responders.contains(&source) {
                return Err(ObdError::EcuNotFound(source));
            }
            source
        } else if self.info.responders.len() == 1 {
            self.info.responders[0].clone()
        } else {
            return Err(ObdError::MultipleEcus(self.info.responders.clone()));
        };
        let selected = select_response(responses, &self.info)?;
        let mut supported: BTreeSet<u8> = pid::supported_pids(0, &selected.payload)?
            .into_iter()
            .collect();
        self.info.raw_support_payloads.push(selected.payload);
        // Request a continuation bitmap only if this ECU advertises it. Stop
        // after 0x40 (PID range through 0x60) in this deliberately bounded build.
        for base in [0x20, 0x40] {
            if !supported.contains(&base) {
                break;
            }
            let (response, _) = self.initialization_exchange(Command::Mode01(base), cancel)?;
            let command = Command::Mode01(base).text();
            let responses = protocol::parse_response(protocol, &response, base)
                .map_err(|e| ObdError::from(e).at(&command))?;
            let selected = select_response(responses, &self.info).map_err(|e| e.at(&command))?;
            supported.extend(pid::supported_pids(base, &selected.payload)?);
            self.info.raw_support_payloads.push(selected.payload);
        }
        self.info.supported_pids = supported.into_iter().collect();
        check_cancel(cancel)?;
        Ok(())
    }

    pub fn info(&self) -> &ConnectionInfo {
        &self.info
    }

    /// Consume this session so any delayed information reply cannot be
    /// mistaken for a response in a later log.
    pub fn calibration_ids(
        mut self,
        cancel: &AtomicBool,
    ) -> Result<calibration::CalibrationInfo, ObdError> {
        calibration::validate_target(&self.config)?;
        if self.info.protocol != Protocol::J1850Vpw {
            return Err(ObdError::ProtocolMismatch);
        }
        calibration::collect(self.info.clone(), |query| {
            self.initialization_exchange(Command::Calibration(query), cancel)
                .map(|r| r.0)
        })
    }

    /// Read the selected ECU's advertised readiness PID and, only on VPW
    /// with a nonzero reported count, its confirmed emission-related codes.
    /// Consume the session so no late fragments can be used by a later poll.
    pub fn emission_status(self, cancel: &AtomicBool) -> Result<status::EmissionStatus, ObdError> {
        use crate::logging::{LogClock, SystemLogClock};
        self.status_with_clock(cancel, SystemLogClock::new().unix_ms(), false)
    }

    pub(crate) fn status_with_clock(
        mut self,
        cancel: &AtomicBool,
        unix_ms: u64,
        replay: bool,
    ) -> Result<status::EmissionStatus, ObdError> {
        status::collect(self.info.clone(), unix_ms, replay, |query| {
            let command = match query {
                status::Query::Monitors => Command::Mode01(1),
                status::Query::Confirmed => Command::ConfirmedCodes,
            };
            self.initialization_exchange(command, cancel)
                .map(|(s, _)| s)
        })
    }

    /// Expose pacing to the logger so it can observe cancellation and
    /// duration limits *before* the next request is placed on the wire.
    pub(crate) fn request_delay(&self) -> Duration {
        match (self.transport.as_ref(), self.last_request_drained) {
            (Some(transport), Some(last)) => last
                .saturating_add(MIN_REQUEST_SPACING)
                .saturating_sub(transport.elapsed()),
            _ => Duration::ZERO,
        }
    }

    pub fn read_pid(&mut self, pid: u8) -> Result<PidSample, ObdError> {
        self.read_pid_with_cancel(pid, &AtomicBool::new(false))
    }

    pub(crate) fn read_pid_with_cancel(
        &mut self,
        pid: u8,
        cancel: &AtomicBool,
    ) -> Result<PidSample, ObdError> {
        if self.transport.is_none() {
            return Err(ObdError::Closed);
        }
        // A decoder and an ECU-advertised support bit are both required before
        // any wire traffic. Bitmap requests are reserved for discovery.
        if matches!(pid, 0x00 | 0x20 | 0x40)
            || !self.info.supported_pids.contains(&pid)
            || pid::data_bytes(pid).is_err()
        {
            return Err(ObdError::UnsupportedPid(pid));
        }
        let (raw, latency_ms) =
            self.exchange_within(Command::Mode01(pid), self.command_timeout(), cancel)?;
        let result = (|| {
            let responses = protocol::parse_response(self.info.protocol, &raw, pid)?;
            let selected = select_response(responses, &self.info)?;
            let reading = pid::decode(pid, &selected.payload)?;
            Ok(PidSample {
                pid,
                source: selected.source,
                reading,
                raw_payload: selected.payload,
                latency_ms,
            })
        })();
        if result
            .as_ref()
            .is_err_and(|error: &ObdError| !error.is_recoverable())
        {
            self.transport.take();
        }
        result.map_err(|e| e.at(&Command::Mode01(pid).text()))
    }

    /// Best-effort protocol close. Any error still drops the owned port. This
    /// does not reconnect or try to recover a poisoned/unfinished transaction.
    pub fn close(&mut self) -> Result<(), ObdError> {
        if self.transport.is_none() {
            return Ok(());
        }
        let result = self
            .exchange_within(
                Command::ProtocolClose,
                self.command_timeout(),
                &AtomicBool::new(false),
            )
            .and_then(|(response, _)| expect_ok(&response, "ATPC"));
        self.transport.take();
        result
    }

    fn command_timeout(&self) -> Duration {
        Duration::from_millis(self.config.command_timeout_ms)
    }

    fn initialization_exchange(
        &mut self,
        command: Command,
        cancel: &AtomicBool,
    ) -> Result<(String, u64), ObdError> {
        let timeout = self.command_timeout();
        self.initialization_exchange_within(command, timeout, cancel)
    }

    fn initialization_exchange_within(
        &mut self,
        command: Command,
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> Result<(String, u64), ObdError> {
        let result = self.exchange_within(command, timeout, cancel)?;
        check_cancel(cancel)?;
        Ok(result)
    }

    fn exchange_within(
        &mut self,
        command: Command,
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> Result<(String, u64), ObdError> {
        let result = self
            .exchange_inner(&command, timeout, cancel)
            .map_err(|e| e.at(&command.text()));
        if result.is_err() {
            // No subsequent command may consume late bytes from a timed-out,
            // truncated, oversized or otherwise broken transaction.
            self.transport.take();
        }
        result
    }

    fn exchange_inner(
        &mut self,
        command: &Command,
        timeout: Duration,
        cancel: &AtomicBool,
    ) -> Result<(String, u64), ObdError> {
        check_cancel(cancel)?;
        // Retain a final spacing guard for direct (non-logger) callers.
        let delay = self.request_delay();
        let transport = self.transport.as_mut().ok_or(ObdError::Closed)?;
        if command.is_vehicle_query() && !delay.is_zero() {
            transport.sleep(delay);
        }
        let start = transport.elapsed();
        let deadline = start.saturating_add(timeout);
        write_command(transport.as_mut(), command, deadline, cancel)?;
        // Account for serial drain and differing command lengths. Measuring
        // from the first byte can place two CRs closer than the guard.
        if command.is_vehicle_query() {
            self.last_request_drained = Some(transport.elapsed());
        }
        let mut response = Vec::new();
        let mut line_start = 0;
        let mut received = 0usize;
        let mut buffer = [0u8; 512];
        loop {
            // Abandon an unanswered transaction by dropping the whole port.
            // Each blocking serial read already has a short I/O timeout.
            check_cancel(cancel)?;
            ensure_before_deadline(transport.as_ref(), deadline)?;
            let count = match transport.read(&mut buffer) {
                Ok(0) => {
                    transport.sleep(Duration::from_millis(1));
                    continue;
                }
                Ok(count) if count <= buffer.len() => count,
                Ok(_) => {
                    return Err(ObdError::Transport(
                        "Transport reported an impossible read length".into(),
                    ))
                }
                Err(error) if retryable(&error) => {
                    transport.sleep(Duration::from_millis(1));
                    continue;
                }
                Err(error) => return Err(ObdError::Transport(error.to_string())),
            };
            ensure_before_deadline(transport.as_ref(), deadline)?;
            received += count;
            if received > MAX_RESPONSE_BYTES {
                return Err(ObdError::ResponseTooLarge);
            }
            for (index, &byte) in buffer[..count].iter().enumerate() {
                if byte == 0 {
                    continue;
                } // ELM documentation allows ignorable NULs.
                if matches!(command, Command::Reset | Command::Identify)
                    && matches!(byte, b'\r' | b'\n' | b'>')
                {
                    let line = &response[line_start..];
                    if [
                        b"FIXTURE ".as_slice(),
                        b"PULSE ",
                        b"SCOPE ",
                        b"BENCH ",
                        b"PUMP ",
                    ]
                    .iter()
                    .any(|prefix| line.starts_with(prefix))
                    {
                        return Err(ObdError::Adapter("WRAITH-Link bench or input capture firmware has no ELM command channel. Open its saved file instead.".into()));
                    }
                    if passive_listener_status(line) {
                        return Err(ObdError::PassiveListener);
                    }
                    line_start = response.len() + 1;
                }
                if byte == b'>' {
                    if buffer[index + 1..count]
                        .iter()
                        .any(|byte| *byte != 0 && !byte.is_ascii_whitespace())
                    {
                        return Err(ObdError::MalformedResponse(
                            "Unexpected data after command prompt".into(),
                        ));
                    }
                    let text = String::from_utf8(response).map_err(|_| {
                        ObdError::MalformedResponse("Non-ASCII adapter output".into())
                    })?;
                    let latency = transport
                        .elapsed()
                        .saturating_sub(start)
                        .as_millis()
                        .min(u128::from(u64::MAX)) as u64;
                    return Ok((text, latency));
                }
                if !(byte.is_ascii_graphic() || matches!(byte, b' ' | b'\r' | b'\n' | b'\t')) {
                    return Err(ObdError::MalformedResponse(
                        "Non-ASCII or control byte in adapter output".into(),
                    ));
                }
                response.push(byte);
            }
        }
    }
}

fn write_command(
    transport: &mut dyn Transport,
    command: &Command,
    deadline: Duration,
    cancel: &AtomicBool,
) -> Result<(), ObdError> {
    let mut wire = command.text().into_bytes();
    wire.push(b'\r');
    let mut written = 0;
    while written < wire.len() {
        // Once a partial command has been written, finish its CR under
        // the normal deadline. Do not leave a predictable partial line
        // on cancellation, and never send a follow-up to interrupt it.
        if written == 0 {
            check_cancel(cancel)?;
        }
        ensure_before_deadline(transport, deadline)?;
        match transport.write(&wire[written..]) {
            Ok(0) => return Err(ObdError::Transport("Serial write made no progress".into())),
            Ok(count) if count <= wire.len() - written => written += count,
            Ok(_) => {
                return Err(ObdError::Transport(
                    "Transport reported an impossible write length".into(),
                ))
            }
            Err(error) if retryable(&error) => transport.sleep(Duration::from_millis(1)),
            Err(error) => return Err(ObdError::Transport(error.to_string())),
        }
    }
    loop {
        ensure_before_deadline(transport, deadline)?;
        if transport
            .pending_output()
            .map_err(|error| ObdError::Transport(error.to_string()))?
            == 0
        {
            break;
        }
        transport.sleep(Duration::from_millis(1));
    }
    Ok(())
}

// Rev C emits newline-terminated status records without a prompt. Recognize
// complete records during identification only, without probing the device
// or inferring firmware from the USB bridge. Never retain device bytes.
fn passive_listener_status(line: &[u8]) -> bool {
    if line.len() > 60 || !line.starts_with(b"LISTEN ") {
        return false;
    }
    let Ok(text) = std::str::from_utf8(line) else {
        return false;
    };
    let counter = |s: &str| {
        if s.len() <= 10 && s.bytes().all(|b| b.is_ascii_digit()) {
            s.parse::<u32>().ok()
        } else {
            None
        }
    };
    match text.split(' ').collect::<Vec<_>>().as_slice() {
        ["LISTEN", "READY", "1", mv] => mv.len() <= 4 && counter(mv).is_some(),
        ["LISTEN", "TICK", second, edges, high, drops] => {
            counter(second).is_some_and(|v| v > 0)
                && counter(edges).is_some()
                && counter(high).is_some_and(|v| v <= 1000)
                && counter(drops).is_some()
        }
        _ => false,
    }
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), ObdError> {
    if cancel.load(Ordering::Relaxed) {
        Err(ObdError::Cancelled)
    } else {
        Ok(())
    }
}

fn retryable(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    )
}

fn ensure_before_deadline(transport: &dyn Transport, deadline: Duration) -> Result<(), ObdError> {
    if transport.elapsed() >= deadline {
        Err(ObdError::Timeout)
    } else {
        Ok(())
    }
}

fn response_lines(response: &str, command: &str) -> Result<Vec<String>, ObdError> {
    let mut lines = response
        .split(['\r', '\n'])
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .peekable();
    // An echo is only valid once, at the start. Repeated echoes or unexpected
    // text after an acknowledgement must not be silently discarded.
    if lines.peek().is_some_and(|line| {
        line.split_ascii_whitespace()
            .collect::<String>()
            .eq_ignore_ascii_case(command)
    }) {
        lines.next();
    }
    lines
        .map(
            |line| match AdapterAlert::from_line(&line.to_ascii_uppercase()) {
                Some(alert) => Err(ObdError::SetupAlert(alert)),
                None => Ok(line.to_owned()),
            },
        )
        .collect()
}

fn expect_ok(response: &str, command: &str) -> Result<(), ObdError> {
    let lines = response_lines(response, command)?;
    if lines.len() == 1 && lines[0].eq_ignore_ascii_case("OK") {
        Ok(())
    } else {
        Err(ObdError::Adapter("Expected OK".into()))
    }
}

fn identity(response: &str, command: &str) -> Result<String, ObdError> {
    let lines = response_lines(response, command)?;
    if lines.len() != 1
        || lines[0].len() > 256
        || lines[0].chars().any(char::is_control)
        || !lines[0].bytes().any(|b| b.is_ascii_alphabetic())
        || ["OK", "ERROR", "NO DATA", "ATZ", "ATI"]
            .iter()
            .any(|status| lines[0].eq_ignore_ascii_case(status))
    {
        return Err(ObdError::Adapter("Expected one adapter identity".into()));
    }
    Ok(lines[0].clone())
}

fn select_response(
    responses: Vec<EcuResponse>,
    info: &ConnectionInfo,
) -> Result<EcuResponse, ObdError> {
    let source = &info.ecu_source;
    if responses
        .iter()
        .any(|r| !info.responders.contains(&r.source))
    {
        return Err(ObdError::DiscoveryChanged);
    }
    let mut selected = responses
        .into_iter()
        .filter(|response| response.source == *source);
    let response = selected
        .next()
        .ok_or_else(|| ObdError::EcuNotFound(source.into()))?;
    if selected.next().is_some() {
        return Err(ObdError::MalformedResponse(
            "Selected ECU returned duplicate responses".into(),
        ));
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    enum Event {
        Bytes(Vec<u8>),
        Idle(Duration),
        CancelOnRead(Arc<AtomicBool>),
        Error(io::ErrorKind),
    }

    struct Exchange {
        command: String,
        events: Vec<Event>,
    }

    #[derive(Default)]
    struct Trace {
        commands: Vec<(String, Duration)>,
        closed: bool,
        clears: usize,
        stall_output: bool,
        fail_write: bool,
        cancel_on_command: Option<(String, Arc<AtomicBool>)>,
    }

    struct ScriptedTransport {
        script: VecDeque<Exchange>,
        pending: VecDeque<Event>,
        partial: Vec<u8>,
        now: Duration,
        max_write: usize,
        trace: Arc<Mutex<Trace>>,
    }

    impl Transport for ScriptedTransport {
        fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
            self.now += Duration::from_millis(1);
            match self.pending.pop_front() {
                Some(Event::Bytes(mut chunk)) => {
                    let count = chunk.len().min(bytes.len());
                    bytes[..count].copy_from_slice(&chunk[..count]);
                    if chunk.len() > count {
                        self.pending
                            .push_front(Event::Bytes(chunk.split_off(count)));
                    }
                    Ok(count)
                }
                Some(Event::Idle(duration)) => {
                    self.now += duration;
                    Err(io::ErrorKind::TimedOut.into())
                }
                Some(Event::CancelOnRead(cancel)) => {
                    cancel.store(true, Ordering::Release);
                    Err(io::ErrorKind::TimedOut.into())
                }
                Some(Event::Error(kind)) => Err(kind.into()),
                None => {
                    self.now += Duration::from_millis(100);
                    Err(io::ErrorKind::TimedOut.into())
                }
            }
        }

        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.now += Duration::from_millis(1);
            if self.trace.lock().unwrap().fail_write {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            let count = self.max_write.min(bytes.len());
            self.partial.extend_from_slice(&bytes[..count]);
            if self.partial.last() == Some(&b'\r') {
                let command =
                    String::from_utf8(self.partial[..self.partial.len() - 1].to_vec()).unwrap();
                let expected = self.script.pop_front().expect("Unexpected wire command");
                assert_eq!(command, expected.command);
                let mut trace = self.trace.lock().unwrap();
                if let Some((target, cancel)) = &trace.cancel_on_command {
                    if *target == command {
                        cancel.store(true, Ordering::Relaxed);
                    }
                }
                trace.commands.push((command, self.now));
                self.pending = expected.events.into();
                self.partial.clear();
            }
            Ok(count)
        }

        fn pending_output(&mut self) -> io::Result<u32> {
            Ok(u32::from(self.trace.lock().unwrap().stall_output))
        }

        fn clear_input(&mut self) -> io::Result<()> {
            self.trace.lock().unwrap().clears += 1;
            self.pending.clear();
            Ok(())
        }

        fn elapsed(&self) -> Duration {
            self.now
        }
        fn sleep(&mut self, duration: Duration) {
            self.now += duration;
        }
    }

    impl Drop for ScriptedTransport {
        fn drop(&mut self) {
            self.trace.lock().unwrap().closed = true;
        }
    }

    fn exchange(command: &str, response: impl Into<String>) -> Exchange {
        Exchange {
            command: command.into(),
            events: vec![Event::Bytes(response.into().into_bytes())],
        }
    }

    // Test fixture generation only. Parser tests separately check published
    // CRC vectors; these session tests exercise transaction behavior.
    fn vpw(source: u8, pid: u8, data: &[u8]) -> String {
        let mut bytes = vec![0x48, 0x6B, source, 0x41, pid];
        bytes.extend_from_slice(data);
        let mut crc = 0xFFu8;
        for &byte in &bytes {
            crc ^= byte;
            for _ in 0..8 {
                crc = if crc & 0x80 != 0 {
                    (crc << 1) ^ 0x1D
                } else {
                    crc << 1
                };
            }
        }
        bytes.push(crc ^ 0xFF);
        bytes
            .iter()
            .map(|byte| format!("{byte:02X}"))
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn config() -> ConnectionConfig {
        ConnectionConfig {
            port: "scripted-port".into(),
            expected_port_fingerprint: None,
            baud_rate: 38_400,
            protocol: ProtocolPreference::J1850Vpw,
            ecu_source: None,
            command_timeout_ms: 1500,
        }
    }

    fn initialization(
        initial: String,
        preference: ProtocolPreference,
        protocol_number: &str,
    ) -> Vec<Exchange> {
        let mut script = vec![
            Exchange {
                command: "ATZ".into(),
                events: vec![
                    Event::Bytes(b"AT".to_vec()),
                    Event::Bytes(b"Z\r\0ELM327".to_vec()),
                    Event::Bytes(b" v1.5\r>".to_vec()),
                ],
            },
            exchange("ATI", "ATI\rELM327 v1.5\r>"),
        ];
        let mut options = vec!["ATM0", "ATE0", "ATL0", "ATS1", "ATH1"];
        if preference == ProtocolPreference::Auto {
            options.extend(["ATCAF1", "ATD0"]);
        }
        for command in options {
            script.push(exchange(command, format!("{command}\rOK\r>")));
        }
        script.push(exchange(
            if preference == ProtocolPreference::Auto {
                "ATTP0"
            } else {
                "ATTP2"
            },
            "OK\r>",
        ));
        script.push(exchange("0100", format!("01 00\r{initial}\r>")));
        script.push(exchange("ATDPN", format!("ATDPN\r{protocol_number}\r>")));
        script
    }

    fn basic_script() -> Vec<Exchange> {
        initialization(
            vpw(0x10, 0, &[0x08, 0x10, 0x80, 0]),
            ProtocolPreference::J1850Vpw,
            "2",
        )
    }

    fn scripted(script: Vec<Exchange>) -> (Box<dyn Transport>, Arc<Mutex<Trace>>) {
        let trace = Arc::new(Mutex::new(Trace::default()));
        let transport = ScriptedTransport {
            script: script.into(),
            pending: VecDeque::new(),
            partial: Vec::new(),
            now: Duration::ZERO,
            max_write: 2,
            trace: trace.clone(),
        };
        (Box::new(transport), trace)
    }

    fn scanned() -> ConnectionConfig {
        ConnectionConfig {
            expected_port_fingerprint: Some("a".repeat(64)),
            ..config()
        }
    }

    #[test]
    fn detail_requests_are_paced_and_end_the_session() {
        let mut config = scanned();
        config.ecu_source = Some("10".into());
        for (query, wire, reply) in [
            (
                detail::Request::Pending {},
                "07",
                vec![0x47, 3, 0, 0, 0, 0, 0],
            ),
            (
                detail::Request::Current { pid: 12 },
                "010C",
                vec![0x41, 12, 0, 4],
            ),
        ] {
            let mut script = basic_script();
            let mut data = vec![0x48, 0x6b, 0x10];
            data.extend(reply);
            data.push(protocol::j1850_crc(&data));
            let hex = data
                .iter()
                .map(|b| format!("{b:02X}"))
                .collect::<Vec<_>>()
                .join(" ");
            script.push(exchange(wire, format!("{hex}\r>")));
            let (transport, trace) = scripted(script);
            let session = ElmSession::connect(transport, config.clone()).unwrap();
            let report = session.vpw_detail(query, &AtomicBool::new(false)).unwrap();
            assert_eq!(report.frames, [hex]);
            let trace = trace.lock().unwrap();
            assert!(trace.closed);
            let time = |request: &str| trace.commands.iter().find(|x| x.0 == request).unwrap().1;
            assert!(time(wire) - time("0100") >= MIN_REQUEST_SPACING);
        }
    }

    fn rx_script() -> Vec<Exchange> {
        let mut script = vec![
            exchange("ATZ", format!("ATZ\r{}\r>", monitor::RX)),
            exchange("ATI", format!("ATI\r{}\r>", monitor::RX)),
            exchange("ATM0", "ATM0\rOK\r>"),
            exchange("ATE0", "ATE0\rOK\r>"),
        ];
        for command in ["ATL0", "ATS1", "ATH1", "ATTP2"] {
            script.push(exchange(command, "OK\r>"));
        }
        script.push(exchange("ATDPN", "2\r>"));
        script.push(exchange("ATMA", "48 6B 10 41 00 08 10 80 00 BB\r"));
        script.push(exchange("", "STOPPED\r>"));
        script
    }

    #[test]
    fn input_monitor_has_no_vehicle_commands_and_preserves_arbitrary_split_records() {
        let mut script = rx_script();
        let mut expected = b"48 6B 10 41 00 08 10 80 00 BB\rSTOPPED\r>".to_vec();
        if let Some(path) = std::env::var_os("WRAITH_LINK_RX_REPLAY") {
            // Optional external native peer replay. It provides responses
            // only. The expected command sequence stays fixed here.
            let rows: Vec<Vec<u8>> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
            assert_eq!(rows.len(), script.len());
            expected = rows[9..].concat();
            for (exchange, row) in script.iter_mut().zip(rows) {
                exchange.events = row.chunks(2).map(|b| Event::Bytes(b.to_vec())).collect();
            }
        }
        let (transport, trace) = scripted(script);
        let mut progress = vec![];
        let end = monitor::receive(
            transport,
            scanned(),
            monitor::RX,
            2,
            &AtomicBool::new(false),
            |chunk| {
                progress.push(chunk);
                true
            },
        )
        .unwrap();
        assert_eq!(end.reason, monitor::End::Duration);
        assert_eq!(end.vehicle_queries_sent, 0);
        assert!(end.stop_confirmed && !end.hardware_verified);
        assert_eq!(
            end.chunks
                .iter()
                .flat_map(|c| c.bytes.clone())
                .collect::<Vec<_>>(),
            expected
        );
        assert!(progress.iter().any(|c| !c.bytes.is_empty()));
        assert!(end.elapsed_ms >= 2000 && end.elapsed_ms < 2300);
        let locked = trace.lock().unwrap();
        assert!(locked.closed);
        assert_eq!(locked.commands.len(), 11);
        assert!(locked.commands[..10]
            .iter()
            .all(|(s, _)| s.starts_with("AT")));
        assert!(locked.commands[10].0.is_empty());
    }

    #[test]
    fn monitor_cleanup_is_bounded_after_cancel_disconnect_or_missing_confirmation() {
        for mode in 0..7 {
            let mut script = rx_script();
            let cancel = Arc::new(AtomicBool::new(false));
            let events = &mut script[9].events;
            let expected = match mode {
                0 => {
                    events.push(Event::CancelOnRead(cancel.clone()));
                    monitor::End::Cancelled
                }
                1 => {
                    events.push(Event::Error(io::ErrorKind::BrokenPipe));
                    monitor::End::Disconnected
                }
                2 => {
                    events.push(Event::Bytes(b"BUFFER FULL\r>".to_vec()));
                    monitor::End::ReceiverStopped
                }
                3 => {
                    script[10].events.clear();
                    monitor::End::Duration
                }
                4 => {
                    script[10] = exchange("", "XSTOPPED\r>");
                    monitor::End::Duration
                }
                5 => {
                    events.push(Event::Bytes(vec![0; 512 * 1024]));
                    monitor::End::Limit
                }
                _ => monitor::End::ConsumerClosed,
            };
            let (transport, trace) = scripted(script);
            let end =
                monitor::receive(transport, scanned(), monitor::RX, 3, &cancel, |_| mode != 6)
                    .unwrap();
            assert_eq!(end.reason, expected);
            assert!(end.elapsed_ms < 5300);
            assert_eq!(end.stop_confirmed, matches!(mode, 0 | 6));
            assert_eq!(
                trace.lock().unwrap().commands.len(),
                if mode == 1 || mode == 2 { 10 } else { 11 }
            );
            if mode == 5 {
                assert_eq!(end.before_stop_bytes, 512 * 1024);
            }
        }
    }

    #[test]
    fn receiver_requires_exact_banners_and_no_automatic_protocol_or_source() {
        let cancel = AtomicBool::new(false);
        for config in [
            config(),
            ConnectionConfig {
                baud_rate: 115200,
                ..scanned()
            },
            ConnectionConfig {
                protocol: ProtocolPreference::Auto,
                ..scanned()
            },
            ConnectionConfig {
                ecu_source: Some("10".into()),
                ..scanned()
            },
        ] {
            let (transport, trace) = scripted(vec![]);
            assert!(
                monitor::receive(transport, config, monitor::RX, 5, &cancel, |_| true).is_err()
            );
            assert!(trace.lock().unwrap().commands.is_empty());
        }
        for (who, seconds) in [
            ("ELM327", 10),
            ("ELM327-compatible WRAITH-Link SIM", 5),
            (monitor::RX, 0),
            (monitor::RX, 61),
        ] {
            assert!(monitor::validate(&scanned(), who, seconds).is_err());
        }
        for mismatch in [0, 1, 8] {
            let mut script = rx_script();
            script[mismatch].events = vec![Event::Bytes(if mismatch == 8 {
                b"A2\r>".to_vec()
            } else {
                b"ELM327-compatible WRAITH-Link SIM\r>".to_vec()
            })];
            let (transport, trace) = scripted(script);
            assert!(
                monitor::receive(transport, scanned(), monitor::RX, 3, &cancel, |_| true).is_err()
            );
            assert!(trace.lock().unwrap().commands.len() <= 9);
        }
        let (transport, trace) = scripted(rx_script());
        let checked = ElmSession::check_adapter(transport, scanned(), &cancel).unwrap();
        assert_eq!(checked.adapter_identity, monitor::RX);
        assert_eq!(trace.lock().unwrap().commands.len(), 2);
        for id in [
            monitor::RX,
            "ELM327-compatible WRAITH-Link SIM",
            "ELM327-compatible WRAITH-Link RX VBAT-SIM",
            "ELM327-compatible WRAITH-Link SIM VBAT-SIM",
        ] {
            if id != monitor::RX {
                assert!(monitor::validate(&scanned(), id, 5).is_err());
                for index in [0, 1] {
                    let mut script = rx_script();
                    let command = ["ATZ", "ATI"][index];
                    script[index] = exchange(command, format!("{id}\r>"));
                    let (transport, trace) = scripted(script);
                    assert!(monitor::receive(
                        transport,
                        scanned(),
                        monitor::RX,
                        3,
                        &cancel,
                        |_| true
                    )
                    .is_err());
                    assert!(trace.lock().unwrap().commands.len() <= 2);
                }
            }
            assert!(validate_vpw_check(&scanned(), id).is_err());
            let mut script = rx_script();
            script[0] = exchange("ATZ", format!("{id}\r>"));
            script[1] = exchange("ATI", format!("{id}\r>"));
            let (transport, trace) = scripted(script);
            assert!(ElmSession::connect(transport, scanned()).is_err());
            assert!(trace.lock().unwrap().commands.len() <= 2);
        }
    }
    #[test]
    fn bench_banners_never_enter_adapter_setup() {
        for name in ["PULSE", "SCOPE", "FIXTURE", "BENCH", "PUMP"] {
            let (transport, trace) = scripted(vec![exchange(
                "ATZ",
                format!("{name} READY 1 AB123456\r\n"),
            )]);
            let result = ElmSession::check_adapter(transport, scanned(), &AtomicBool::new(false));
            assert!(result.unwrap_err().to_string().contains("WRAITH-Link"));
            assert_eq!(trace.lock().unwrap().commands.len(), 1);
        }
    }

    #[test]
    fn one_vpw_request_captures_each_source_without_following_continuations() {
        let first = vpw(0x10, 0, &[0x08, 0x10, 0x80, 1]);
        let other = vpw(0x18, 0, &[0x80, 0, 0, 1]);
        let (transport, trace) = scripted(initialization(
            format!("{first}\r{other}"),
            ProtocolPreference::J1850Vpw,
            "2",
        ));
        let check =
            ElmSession::vpw_check(transport, scanned(), "ELM327 v1.5", &AtomicBool::new(false))
                .unwrap();
        assert!(!check.hardware_verified);
        assert_eq!(check.replies.len(), 2);
        assert_eq!(check.replies[0].frame, first);
        assert_eq!(check.replies[0].source, "10");
        assert_eq!(check.replies[0].supported_pids, [5, 12, 17, 32]);
        assert_eq!(check.replies[1].frame, other);
        assert_eq!(check.replies[1].supported_pids, [1, 32]);
        let trace = trace.lock().unwrap();
        assert!(trace.closed);
        assert_eq!(
            trace
                .commands
                .iter()
                .map(|c| c.0.as_str())
                .collect::<Vec<_>>(),
            ["ATZ", "ATI", "ATM0", "ATE0", "ATL0", "ATS1", "ATH1", "ATTP2", "0100", "ATDPN"]
        );
    }

    #[test]
    fn one_request_fails_closed_on_echo_bad_reply_timeout_or_changed_identity() {
        for (reply, protocol, expected) in [
            ("68 6A F1 01 00 17", "2", "malformed_response"),
            ("48 6B 10 41 00 08 10 80 00 BA", "2", "checksum_mismatch"),
            ("48 6B 10 41 00 08 10 80 00 BB", "6", "protocol_mismatch"),
            (
                "48 6B 10 41 00 08 10 80 00 BB\rBUFFER FULL",
                "2",
                "adapter_status",
            ),
            ("NO DATA", "2", "no_data"),
            ("STOPPED", "2", "adapter_status"),
        ] {
            let (transport, trace) = scripted(initialization(
                reply.to_owned(),
                ProtocolPreference::J1850Vpw,
                protocol,
            ));
            let err =
                ElmSession::vpw_check(transport, scanned(), "ELM327 v1.5", &AtomicBool::new(false))
                    .unwrap_err();
            assert_eq!(err.code(), expected, "{reply}");
            let trace = trace.lock().unwrap();
            assert!(trace.closed);
            assert_eq!(
                trace
                    .commands
                    .iter()
                    .filter(|c| !c.0.starts_with("AT"))
                    .count(),
                1
            );
        }
        let (transport, trace) = scripted(basic_script());
        let err =
            ElmSession::vpw_check(transport, scanned(), "ELM327 v2.3", &AtomicBool::new(false))
                .unwrap_err();
        assert_eq!(err.code(), "adapter_changed");
        assert_eq!(trace.lock().unwrap().commands.len(), 2);
        let mut script = basic_script();
        script[8].events.clear();
        let (transport, trace) = scripted(script);
        let err =
            ElmSession::vpw_check(transport, scanned(), "ELM327 v1.5", &AtomicBool::new(false))
                .unwrap_err();
        assert_eq!(err.code(), "adapter_timeout");
        assert_eq!(trace.lock().unwrap().commands.len(), 9);
    }

    #[test]
    fn one_request_rejects_wrong_configuration_before_any_writes() {
        for c in [
            config(),
            ConnectionConfig {
                protocol: ProtocolPreference::Auto,
                ..scanned()
            },
            ConnectionConfig {
                ecu_source: Some("10".into()),
                ..scanned()
            },
        ] {
            let (transport, trace) = scripted(vec![]);
            assert!(
                ElmSession::vpw_check(transport, c, "ELM327 v1.5", &AtomicBool::new(false))
                    .is_err()
            );
            assert!(trace.lock().unwrap().commands.is_empty());
        }
        assert!(validate_vpw_check(&scanned(), "OK").is_err());
    }

    #[test]
    fn rev_c_status_closes_identification_before_any_vehicle_query() {
        for (command, line) in [
            ("ATZ", "LISTEN READY 1 0\n"),
            ("ATZ", "startup\r\nLISTEN TICK 233 0 0 0\n"),
            ("ATI", "LISTEN TICK 39572 82 3 0\r\n"),
            ("ATI", "LISTEN READY 1 3999>"),
        ] {
            let mut script = Vec::new();
            if command == "ATI" {
                script.push(exchange("ATZ", "ELM327 v1.5\r>"));
            }
            script.push(Exchange {
                command: command.into(),
                events: line.bytes().map(|b| Event::Bytes(vec![b])).collect(),
            });
            let (transport, trace) = scripted(script);
            let error = ElmSession::connect(transport, config()).err().unwrap();
            assert_eq!(error.code(), "passive_listener");
            assert_eq!(error.adapter_command(), Some(command));
            assert!(!error.to_string().contains("39572"));
            let trace = trace.lock().unwrap();
            assert!(trace.closed);
            assert_eq!(trace.commands.len(), if command == "ATZ" { 1 } else { 2 });
        }
    }

    #[test]
    fn truncated_and_unrelated_text_cannot_identify_a_passive_listener() {
        for line in [
            "LISTEN TICK 233 0 0 0",
            "LISTEN TICK 1 0 0\n",
            "LISTEN TICK 0 0 0 0\n",
            "LISTEN TICK 1 1 1001 0\n",
            "LISTEN TICK 1 4294967296 0 0\n",
            "LISTEN TICK 1 0 0 +2\n",
            "LISTEN TICK 1 0 0 0 junk\n",
            "ELM LISTEN TICK 1 0 0 0\n",
            "LISTEN READY 2 0\n",
            "LISTEN READY 1 10000\n",
        ] {
            let (transport, _) = scripted(vec![exchange("ATZ", line)]);
            let error = ElmSession::connect(transport, config()).err().unwrap();
            assert_eq!(error.code(), "adapter_timeout", "{line:?}");
        }
    }

    #[test]
    fn reconnect_rechecks_the_banner_before_any_bus_traffic() {
        let (transport, trace) = scripted(basic_script());
        let error = ElmSession::connect_checked(
            transport,
            config(),
            Expected::Adapter("ELM327 v2.3"),
            &AtomicBool::new(false),
        )
        .err()
        .unwrap();
        assert_eq!(error.code(), "adapter_changed");
        assert_eq!(error.adapter_command(), Some("ATI"));
        let trace = trace.lock().unwrap();
        assert!(trace.closed);
        assert_eq!(
            trace
                .commands
                .iter()
                .map(|(c, _)| c.as_str())
                .collect::<Vec<_>>(),
            ["ATZ", "ATI"]
        );
    }

    #[test]
    fn previous_discovery_is_checked_before_reading_scalars_or_ids() {
        let mut selected = config();
        selected.ecu_source = Some("10".into());
        let (transport, _) = scripted(basic_script());
        let baseline = ElmSession::connect(transport, selected.clone())
            .unwrap()
            .info()
            .clone();
        let flag = AtomicBool::new(false);
        for (field, expected_code, commands) in [
            ("pids", "invalid_connection_config", 0),
            ("legacy_pids", "discovery_changed", 10),
            ("responders", "discovery_changed", 10),
            ("banner", "adapter_changed", 2),
            ("port", "invalid_connection_config", 0),
            ("baud", "invalid_connection_config", 0),
            ("source", "invalid_connection_config", 0),
            ("verified", "invalid_connection_config", 0),
            ("offline", "invalid_connection_config", 0),
        ] {
            let mut old = baseline.clone();
            match field {
                "pids" => old.supported_pids.push(18),
                "legacy_pids" => {
                    old.raw_support_payloads.clear();
                    old.supported_pids.push(18);
                }
                "responders" => old.responders.push("18".into()),
                "banner" => old.adapter_identity = "ELM327 v2.3".into(),
                "port" => old.port.push('!'),
                "baud" => old.baud_rate = 9600,
                "source" => old.ecu_source = "18".into(),
                "verified" => old.hardware_verified = true,
                "offline" => old.port = "offline-replay".into(),
                _ => unreachable!(),
            }
            let (transport, trace) = scripted(basic_script());
            let error = ElmSession::connect_checked(
                transport,
                selected.clone(),
                Expected::Discovery(&old),
                &flag,
            )
            .err()
            .unwrap();
            assert_eq!(error.code(), expected_code, "{field}");
            assert_eq!(trace.lock().unwrap().commands.len(), commands, "{field}");
            assert!(trace.lock().unwrap().closed);
        }
        let (transport, _) = scripted(basic_script());
        let connected =
            ElmSession::connect_checked(transport, selected, Expected::Discovery(&baseline), &flag)
                .unwrap();
        assert_eq!(connected.info(), &baseline);
        assert_eq!(baseline.raw_support_payloads.len(), 1);
        let mut legacy = baseline.clone();
        legacy.raw_support_payloads.clear();
        assert!(legacy.agrees_with(&baseline));
    }

    #[test]
    fn partial_writes_chunked_echoes_and_nuls_preserve_readonly_transcript() {
        let mut script = basic_script();
        let frame = vpw(0x10, 0x0C, &[0x1A, 0xF8]);
        script.push(Exchange {
            command: "010C".into(),
            events: vec![
                Event::Bytes(b"010C\r".to_vec()),
                Event::Idle(Duration::from_millis(20)),
                Event::Bytes(frame.as_bytes()[..12].to_vec()),
                Event::Bytes(format!("{}\r>", &frame[12..]).into_bytes()),
            ],
        });
        script.push(exchange("ATPC", "OK\r>"));
        let (transport, trace) = scripted(script);
        let mut session = ElmSession::connect(transport, config()).unwrap();
        assert_eq!(session.info().adapter_identity, "ELM327 v1.5");
        assert!(!session.info().hardware_verified);
        let sample = session.read_pid(0x0C).unwrap();
        assert_eq!(sample.source, "10");
        assert_eq!(sample.reading.value, 1726.0);
        assert_eq!(sample.raw_payload, [0x41, 0x0C, 0x1A, 0xF8]);
        assert!(sample.latency_ms >= 20);
        session.close().unwrap();
        let trace = trace.lock().unwrap();
        let commands: Vec<_> = trace
            .commands
            .iter()
            .map(|(command, _)| command.as_str())
            .collect();
        assert_eq!(
            commands,
            [
                "ATZ", "ATI", "ATM0", "ATE0", "ATL0", "ATS1", "ATH1", "ATTP2", "0100", "ATDPN",
                "010C", "ATPC"
            ]
        );
        assert_eq!(trace.clears, 1);
        assert!(trace.closed);
    }

    #[test]
    fn checking_the_adapter_stops_before_configuration_or_bus_traffic() {
        let (transport, trace) = scripted(basic_script());
        let check =
            ElmSession::check_adapter(transport, config(), &AtomicBool::new(false)).unwrap();
        assert_eq!(check.adapter_identity, "ELM327 v1.5");
        assert!(check.notes.iter().any(|note| note.contains("unofficial")));
        assert_eq!(check.vehicle_queries_sent, 0);
        assert!(!check.hardware_verified);
        let trace = trace.lock().unwrap();
        assert!(trace.closed);
        assert_eq!(
            trace
                .commands
                .iter()
                .map(|c| c.0.as_str())
                .collect::<Vec<_>>(),
            ["ATZ", "ATI"]
        );
    }

    #[test]
    fn a_reset_or_bus_fault_cannot_pass_as_an_adapter_identity() {
        for text in [
            "BUS BUSY",
            "LV RESET",
            "NO DATA",
            "?",
            "ATI\rATI\rELM327",
            "0100",
        ] {
            let (transport, trace) = scripted(vec![
                exchange("ATZ", "ELM327 v1.5\r>"),
                exchange("ATI", format!("{text}\r>")),
            ]);
            let error = ElmSession::check_adapter(transport, config(), &AtomicBool::new(false))
                .unwrap_err();
            assert_eq!(error.code(), "adapter_error");
            assert!(trace.lock().unwrap().closed);
        }
        assert!(expect_ok("ATM0\rOK\rATM0", "ATM0").is_err());
    }

    #[test]
    fn optional_calibration_query_uses_only_supported_vpw_info_types_and_releases_port() {
        fn message(payload: &[u8]) -> String {
            let mut frame = vec![0x48, 0x6b, 0x10];
            frame.extend_from_slice(payload);
            frame.push(protocol::j1850_crc(&frame));
            frame
                .iter()
                .map(|b| format!("{b:02X}"))
                .collect::<Vec<_>>()
                .join(" ")
        }
        let mut script = initialization(
            vpw(0x10, 0, &[8, 0, 0, 0]),
            ProtocolPreference::J1850Vpw,
            "2",
        );
        script.push(exchange(
            "0900",
            format!("{}\r>", message(&[0x49, 0, 1, 0x30, 0, 0, 0])),
        ));
        script.push(exchange("0903", format!("{}\r>", message(&[0x49, 3, 4]))));
        let mut fragments = String::new();
        for (i, chars) in b"SYNTHETIC-TEST01".as_chunks::<4>().0.iter().enumerate() {
            let mut payload = vec![0x49, 4, i as u8 + 1];
            payload.extend_from_slice(chars);
            fragments.push_str(&message(&payload));
            fragments.push('\r');
        }
        script.push(exchange("0904", fragments + ">"));
        let (transport, trace) = scripted(script);
        let input = ConnectionConfig {
            ecu_source: Some("10".into()),
            ..config()
        };
        let session = ElmSession::connect(transport, input).unwrap();
        let result = session.calibration_ids(&AtomicBool::new(false)).unwrap();
        assert_eq!(result.calibration_ids, ["SYNTHETIC-TEST01"]);
        let trace = trace.lock().unwrap();
        assert!(trace.closed);
        let requests: Vec<_> = trace
            .commands
            .iter()
            .filter(|(text, _)| text.starts_with('0'))
            .collect();
        assert_eq!(
            requests
                .iter()
                .map(|(text, _)| text.as_str())
                .collect::<Vec<_>>(),
            ["0100", "0900", "0903", "0904"]
        );
        assert!(requests
            .windows(2)
            .all(|items| items[1].1 - items[0].1 >= MIN_REQUEST_SPACING));
    }

    #[test]
    fn discovery_follows_only_selected_ecu_continuation_bits_and_paces_requests() {
        let mut script = initialization(
            vpw(0x10, 0, &[0x08, 0x10, 0x80, 1]),
            ProtocolPreference::J1850Vpw,
            "2",
        );
        script.push(exchange(
            "0120",
            format!("{}\r>", vpw(0x10, 0x20, &[0, 0, 0, 1])),
        ));
        script.push(exchange(
            "0140",
            format!("{}\r>", vpw(0x10, 0x40, &[0x40, 0, 0, 0])),
        ));
        script.push(exchange(
            "0142",
            format!("{}\r>", vpw(0x10, 0x42, &[0x35, 0xF0])),
        ));
        let (transport, trace) = scripted(script);
        let mut session = ElmSession::connect(transport, config()).unwrap();
        assert!(session.info().supported_pids.contains(&0x42));
        session.read_pid(0x42).unwrap();
        let trace = trace.lock().unwrap();
        let starts: Vec<_> = trace
            .commands
            .iter()
            .filter(|(command, _)| command.starts_with("01"))
            .map(|(_, start)| *start)
            .collect();
        assert_eq!(starts.len(), 4);
        assert!(starts
            .windows(2)
            .all(|pair| pair[1] - pair[0] >= MIN_REQUEST_SPACING));
    }

    #[test]
    fn multiple_ecus_require_explicit_selection_and_never_choose_first() {
        let first = vpw(0x18, 0, &[0x08, 0x10, 0x80, 0]);
        let second = vpw(0x10, 0, &[0x08, 0x10, 0x80, 0]);
        let initial = format!("{first}\r{second}");
        let (transport, trace) = scripted(initialization(
            initial.clone(),
            ProtocolPreference::J1850Vpw,
            "2",
        ));
        let error = ElmSession::connect(transport, config()).err().unwrap();
        assert_eq!(error.code(), "ambiguous_ecu");
        assert_eq!(
            error.responders(),
            Some(&["10".to_owned(), "18".to_owned()][..])
        );
        assert!(trace.lock().unwrap().closed);
        let mut selected = config();
        selected.ecu_source = Some("10".into());
        let mut script = initialization(initial, ProtocolPreference::J1850Vpw, "2");
        script.push(exchange(
            "010C",
            format!(
                "{}\r{}\r>",
                vpw(0x18, 0x0C, &[0, 0]),
                vpw(0x10, 0x0C, &[0x1A, 0xF8])
            ),
        ));
        let (transport, _) = scripted(script);
        let mut session = ElmSession::connect(transport, selected).unwrap();
        assert_eq!(session.read_pid(0x0C).unwrap().reading.value, 1726.0);
    }

    #[test]
    fn new_responder_alongside_selected_ecu_invalidates_a_live_session() {
        let mut script = basic_script();
        script.push(exchange(
            "010C",
            format!(
                "{}\r{}\r>",
                vpw(0x10, 12, &[0x1A, 0xF8]),
                vpw(0x18, 12, &[0, 0])
            ),
        ));
        let (transport, trace) = scripted(script);
        let mut session = ElmSession::connect(transport, config()).unwrap();
        let err = session.read_pid(12).unwrap_err();
        assert_eq!(err.code(), "discovery_changed");
        assert_eq!(err.adapter_command(), Some("010C"));
        assert!(trace.lock().unwrap().closed);
    }

    #[test]
    fn unsupported_pid_is_rejected_without_any_wire_request() {
        let (transport, trace) = scripted(basic_script());
        let mut session = ElmSession::connect(transport, config()).unwrap();
        let count = trace.lock().unwrap().commands.len();
        for pid in [0x00, 0x20, 0x40, 0x42, 0xFF] {
            assert_eq!(session.read_pid(pid).unwrap_err().code(), "unsupported_pid");
        }
        assert_eq!(trace.lock().unwrap().commands.len(), count);
        assert!(!trace.lock().unwrap().closed);
    }

    #[test]
    fn no_data_is_recoverable_but_stopped_and_missing_source_poison() {
        let mut script = basic_script();
        script.push(exchange("010C", "NO DATA\r>"));
        script.push(exchange(
            "010C",
            format!("{}\r>", vpw(0x10, 0x0C, &[0x1A, 0xF8])),
        ));
        let (transport, trace) = scripted(script);
        let mut session = ElmSession::connect(transport, config()).unwrap();
        assert!(session.read_pid(0x0C).unwrap_err().is_recoverable());
        assert!(!trace.lock().unwrap().closed);
        assert_eq!(session.read_pid(0x0C).unwrap().reading.value, 1726.0);
        for response in [
            "STOPPED\r>".into(),
            format!("{}\r>", vpw(0x18, 0x0C, &[0, 0])),
            "41 0C 1A F8\r>".into(),
        ] {
            let mut script = basic_script();
            script.push(exchange("010C", response));
            let (transport, trace) = scripted(script);
            let mut session = ElmSession::connect(transport, config()).unwrap();
            assert!(!session.read_pid(0x0C).unwrap_err().is_recoverable());
            assert!(trace.lock().unwrap().closed);
            let count = trace.lock().unwrap().commands.len();
            assert_eq!(session.read_pid(0x0C).unwrap_err().code(), "session_closed");
            assert_eq!(trace.lock().unwrap().commands.len(), count);
        }
    }

    #[test]
    fn no_prompt_timeout_discards_session_before_late_bytes_or_new_request() {
        let mut script = basic_script();
        script.push(Exchange {
            command: "010C".into(),
            events: vec![
                Event::Bytes(vpw(0x10, 0x0C, &[0x1A, 0xF8]).into_bytes()),
                Event::Idle(Duration::from_secs(2)),
                Event::Bytes(b"\r>".to_vec()),
            ],
        });
        let (transport, trace) = scripted(script);
        let mut session = ElmSession::connect(transport, config()).unwrap();
        assert_eq!(
            session.read_pid(0x0C).unwrap_err().code(),
            "adapter_timeout"
        );
        let count = trace.lock().unwrap().commands.len();
        assert_eq!(session.read_pid(0x0C).unwrap_err().code(), "session_closed");
        session.close().unwrap();
        assert_eq!(trace.lock().unwrap().commands.len(), count);
        assert!(trace.lock().unwrap().closed);
    }

    #[test]
    fn oversized_disconnect_and_output_drain_fail_closed() {
        for events in [
            vec![Event::Bytes(vec![b' '; MAX_RESPONSE_BYTES + 1])],
            vec![Event::Error(io::ErrorKind::BrokenPipe)],
            vec![Event::Bytes(b"NO DATA\r>STALE".to_vec())],
        ] {
            let mut script = basic_script();
            script.push(Exchange {
                command: "010C".into(),
                events,
            });
            let (transport, trace) = scripted(script);
            let mut session = ElmSession::connect(transport, config()).unwrap();
            assert!(session.read_pid(0x0C).is_err());
            assert!(trace.lock().unwrap().closed);
        }
        let mut script = basic_script();
        script.push(exchange("010C", "NO DATA\r>"));
        let (transport, trace) = scripted(script);
        let mut session = ElmSession::connect(transport, config()).unwrap();
        trace.lock().unwrap().stall_output = true;
        assert_eq!(
            session.read_pid(0x0C).unwrap_err().code(),
            "adapter_timeout"
        );
        assert!(trace.lock().unwrap().closed);
    }

    #[test]
    fn automatic_can_detection_is_explicit_and_protocol_mismatch_fails() {
        let initial = "7E8 06 41 00 08 10 80 00 00".to_owned();
        let mut script = initialization(initial, ProtocolPreference::Auto, "A6");
        script.push(exchange("010C", "7E8 04 41 0C 1A F8 00 00 00\r>"));
        let (transport, _) = scripted(script);
        let mut auto = config();
        auto.protocol = ProtocolPreference::Auto;
        let mut session = ElmSession::connect(transport, auto).unwrap();
        assert_eq!(session.info().protocol, Protocol::Can11Bit500k);
        assert_eq!(session.read_pid(0x0C).unwrap().source, "7E8");
        let (transport, trace) = scripted(initialization(
            vpw(0x10, 0, &[0x08, 0x10, 0x80, 0]),
            ProtocolPreference::J1850Vpw,
            "6",
        ));
        assert_eq!(
            ElmSession::connect(transport, config())
                .err()
                .unwrap()
                .code(),
            "protocol_mismatch"
        );
        assert!(trace.lock().unwrap().closed);
    }

    fn with_discovery(mut script: Vec<Exchange>, events: Vec<Event>) -> Vec<Exchange> {
        script
            .iter_mut()
            .find(|exchange| exchange.command == "0100")
            .expect("discovery request")
            .events = events;
        script
    }

    #[test]
    fn automatic_search_may_outlast_the_command_deadline_but_remains_bounded() {
        let mut auto = config();
        auto.protocol = ProtocolPreference::Auto;
        let found = |silence: Duration| {
            vec![
                Event::Bytes(b"SEARCHING...\r".to_vec()),
                Event::Idle(silence),
                Event::Bytes(b"7E8 06 41 00 08 10 80 00 00\r>".to_vec()),
            ]
        };
        let script = with_discovery(
            initialization(String::new(), ProtocolPreference::Auto, "A6"),
            found(Duration::from_secs(6)),
        );
        let (transport, trace) = scripted(script);
        let session = ElmSession::connect(transport, auto.clone()).unwrap();
        assert_eq!(session.info().protocol, Protocol::Can11Bit500k);
        assert_eq!(session.info().ecu_source, "7E8");
        assert_eq!(trace.lock().unwrap().commands.last().unwrap().0, "ATDPN");

        let script = with_discovery(
            initialization(String::new(), ProtocolPreference::Auto, "A6"),
            found(AUTO_SEARCH_TIMEOUT + Duration::from_secs(1)),
        );
        let (transport, trace) = scripted(script);
        let error = ElmSession::connect(transport, auto).err().unwrap();
        assert_eq!(error.code(), "adapter_timeout");
        assert!(trace.lock().unwrap().closed);

        // An explicit protocol performs no search, so its deadline is unchanged.
        let script = with_discovery(
            basic_script(),
            vec![
                Event::Idle(Duration::from_secs(6)),
                Event::Bytes(format!("{}\r>", vpw(0x10, 0, &[0x08, 0x10, 0x80, 0])).into_bytes()),
            ],
        );
        let (transport, _) = scripted(script);
        let error = ElmSession::connect(transport, config()).err().unwrap();
        assert_eq!(error.code(), "adapter_timeout");
    }

    #[test]
    fn a_reset_after_an_apparent_frame_blocks_the_protocol_query() {
        let frame = vpw(0x10, 0, &[0x08, 0x10, 0x80, 0]);
        let script = with_discovery(
            basic_script(),
            vec![Event::Bytes(format!("{frame}\rlv reset\r>").into_bytes())],
        );
        let (transport, trace) = scripted(script);
        let err = ElmSession::connect(transport, config()).err().unwrap();
        assert_eq!(err.code(), "adapter_status");
        assert_eq!(
            err.details(),
            Some(serde_json::json!({
                "adapterCommand": "0100", "adapterAlert": "low_voltage_reset"
            }))
        );
        let trace = trace.lock().unwrap();
        assert_eq!(trace.commands.last().unwrap().0, "0100");
        assert!(trace.closed);
    }

    #[test]
    fn setup_alerts_are_distinct_from_silence_and_keep_untrusted_bytes_private() {
        for (command, reply, alert) in [
            ("ATZ", "LV RESET", "low_voltage_reset"),
            ("ATI", "ELM327\r!LP ALERT", "low_power_alert"),
            ("ATM0", "OK\rERR94", "can_reset"),
            ("ATTP2", "?", "unrecognized_command"),
            ("ATDPN", "PRIVATE <RX ERROR", "receive_error"),
        ] {
            let mut script = basic_script();
            let entry = script.iter_mut().find(|e| e.command == command).unwrap();
            *entry = exchange(command, format!("{command}\r{reply}\r>"));
            let (transport, trace) = scripted(script);
            let err = ElmSession::connect(transport, config()).err().unwrap();
            assert_eq!(err.code(), "adapter_error");
            assert_eq!(
                err.details(),
                Some(serde_json::json!({
                    "adapterCommand": command, "adapterAlert": alert
                }))
            );
            assert!(!err.to_string().contains("PRIVATE"));
            let trace = trace.lock().unwrap();
            assert_eq!(trace.commands.last().unwrap().0, command);
            assert!(trace.closed);
        }
    }

    #[test]
    fn failed_discovery_reports_the_adapter_status_without_requesting_the_protocol() {
        for (preference, reply, code) in [
            (
                ProtocolPreference::Auto,
                "SEARCHING...\rUNABLE TO CONNECT\r>",
                "adapter_status",
            ),
            (ProtocolPreference::J1850Vpw, "NO DATA\r>", "no_data"),
            (
                ProtocolPreference::J1850Vpw,
                "BUS BUSY\r>",
                "adapter_status",
            ),
        ] {
            let script = with_discovery(
                initialization(String::new(), preference, "A0"),
                vec![Event::Bytes(reply.as_bytes().to_vec())],
            );
            let (transport, trace) = scripted(script);
            let mut selected = config();
            selected.protocol = preference;
            let error = ElmSession::connect(transport, selected).err().unwrap();
            assert_eq!(error.code(), code, "{reply:?}");
            let status = reply
                .trim_end_matches(['\r', '>'])
                .rsplit('\r')
                .next()
                .unwrap();
            assert!(error.to_string().contains(status), "{error}");
            let trace = trace.lock().unwrap();
            assert_eq!(trace.commands.last().unwrap().0, "0100");
            assert!(trace.closed);
        }
    }

    #[test]
    fn initialization_rejection_and_invalid_config_send_no_vehicle_request() {
        let script = vec![
            exchange("ATZ", "ELM327 v1.5\r>"),
            exchange("ATI", "ELM327 v1.5\r>"),
            exchange("ATM0", "?\r>"),
        ];
        let (transport, trace) = scripted(script);
        assert_eq!(
            ElmSession::connect(transport, config())
                .err()
                .unwrap()
                .code(),
            "adapter_error"
        );
        assert!(trace
            .lock()
            .unwrap()
            .commands
            .iter()
            .all(|(command, _)| command.starts_with("AT")));
        assert!(trace.lock().unwrap().closed);
        let (transport, trace) = scripted(Vec::new());
        let mut bad = config();
        bad.port.clear();
        assert_eq!(
            ElmSession::connect(transport, bad).err().unwrap().code(),
            "invalid_connection_config"
        );
        assert!(trace.lock().unwrap().commands.is_empty());
    }

    #[test]
    fn serial_write_failure_and_close_timeout_drop_port() {
        let (transport, trace) = scripted(basic_script());
        let mut session = ElmSession::connect(transport, config()).unwrap();
        trace.lock().unwrap().fail_write = true;
        assert_eq!(session.read_pid(0x0C).unwrap_err().code(), "adapter_io");
        assert!(trace.lock().unwrap().closed);
        let mut script = basic_script();
        script.push(exchange("ATPC", ""));
        let (transport, trace) = scripted(script);
        let mut session = ElmSession::connect(transport, config()).unwrap();
        assert_eq!(session.close().unwrap_err().code(), "adapter_timeout");
        assert!(trace.lock().unwrap().closed);
    }

    #[test]
    fn cancel_while_waiting_for_a_prompt_drops_the_session_and_retains_prior_samples() {
        use crate::logging::{collect, LogConfig, LogStatus};

        let cancel = Arc::new(AtomicBool::new(false));
        let mut script = basic_script();
        script.push(exchange(
            "010C",
            format!("{}\r>", vpw(0x10, 12, &[0x1A, 0xF8])),
        ));
        script.push(Exchange {
            command: "0105".into(),
            events: vec![
                Event::Bytes(b"48 6B ".to_vec()),
                Event::CancelOnRead(cancel.clone()),
                // Resuming after this read would classify cancellation as an I/O fault.
                Event::Error(io::ErrorKind::BrokenPipe),
            ],
        });
        let (transport, trace) = scripted(script);
        let mut session = ElmSession::connect(transport, config()).unwrap();
        let log = collect(
            &mut session,
            LogConfig {
                pids: vec![12, 5],
                cycles: 1,
                ..LogConfig::default()
            },
            &cancel,
        )
        .unwrap();
        assert_eq!(log.summary.status, LogStatus::Cancelled);
        assert!(log.summary.issue.is_none());
        assert!(!log.summary.complete);
        assert_eq!(log.summary.completed_cycles, 0);
        assert_eq!(log.observations.len(), 1);
        assert_eq!(log.observations[0].pid, 12);
        assert!(trace.lock().unwrap().closed);
        assert_eq!(session.read_pid(12).unwrap_err().code(), "session_closed");
        assert_eq!(trace.lock().unwrap().commands.last().unwrap().0, "0105");
    }

    #[test]
    fn cancel_during_protocol_search_takes_priority_over_a_silent_adapter() {
        let cancel = Arc::new(AtomicBool::new(false));
        let script = initialization("NO DATA".into(), ProtocolPreference::Auto, "A2");
        let script = with_discovery(
            script,
            vec![
                Event::CancelOnRead(cancel.clone()),
                Event::Idle(AUTO_SEARCH_TIMEOUT),
            ],
        );
        let (transport, trace) = scripted(script);
        let mut cfg = config();
        cfg.protocol = ProtocolPreference::Auto;
        let error = ElmSession::connect_with_cancel(transport, cfg, &cancel)
            .err()
            .unwrap();
        assert_eq!(error.code(), "cancelled");
        assert!(trace.lock().unwrap().closed);
        assert_eq!(trace.lock().unwrap().commands.last().unwrap().0, "0100");
    }

    #[test]
    fn cancellation_before_or_during_initialization_stops_after_one_bounded_command() {
        let cancelled = AtomicBool::new(true);
        let (transport, trace) = scripted(Vec::new());
        let error = ElmSession::connect_with_cancel(transport, config(), &cancelled)
            .err()
            .unwrap();
        assert_eq!(error.code(), "cancelled");
        assert!(!error.is_recoverable());
        assert!(trace.lock().unwrap().commands.is_empty());
        assert!(trace.lock().unwrap().closed);

        for command in ["ATI", "0100", "0120"] {
            let cancel = Arc::new(AtomicBool::new(false));
            let mut script = initialization(
                vpw(0x10, 0, &[0x08, 0x10, 0x80, 1]),
                ProtocolPreference::J1850Vpw,
                "2",
            );
            script.push(exchange(
                "0120",
                format!("{}\r>", vpw(0x10, 0x20, &[0, 0, 0, 1])),
            ));
            let (transport, trace) = scripted(script);
            trace.lock().unwrap().cancel_on_command = Some((command.into(), cancel.clone()));
            let error = ElmSession::connect_with_cancel(transport, config(), &cancel)
                .err()
                .unwrap();
            assert_eq!(error.code(), "cancelled");
            assert_eq!(trace.lock().unwrap().commands.last().unwrap().0, command);
            assert!(trace.lock().unwrap().closed);
        }
    }
}
