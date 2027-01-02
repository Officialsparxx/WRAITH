//! The Link receiver implements a specific, bounded subset of ELM commands.
//! Its ATMA stream is unsolicited input. It never enters the discovery,
//! sample, status or ID paths, even when it contains positive OBD replies.
use super::{
    response_lines, retryable, write_command, Command, ConnectionConfig, ElmSession, ObdError,
    ProtocolPreference, Transport,
};
use serde::Serialize;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

pub const RX: &str = "ELM327-compatible WRAITH-Link RX";
const LIMIT: usize = 512 * 1024;
const STOP_TIME: Duration = Duration::from_secs(2);

pub(super) fn reserved(banner: &str) -> bool {
    banner.to_ascii_uppercase().contains("WRAITH-LINK")
}
pub(super) fn unsupported() -> ObdError {
    ObdError::Adapter("WRAITH-Link listener, simulator and receiver profiles cannot perform vehicle queries. Use the matching file viewer or the RX monitor.".into())
}

pub fn validate(config: &ConnectionConfig, banner: &str, seconds: u16) -> Result<(), ObdError> {
    config.validate()?;
    if config.expected_port_fingerprint.is_none()
        || config.baud_rate != 38_400
        || config.protocol != ProtocolPreference::J1850Vpw
        || config.ecu_source.is_some()
        || banner != RX
        || !(1..=60).contains(&seconds)
    {
        return Err(ObdError::InvalidConfig("The receiver needs a scanned port, checked WRAITH-Link RX profile, 38400 baud, VPW, no ECU selection and 1 to 60 seconds.".into()));
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chunk {
    pub elapsed_ms: u64,
    pub bytes: Vec<u8>,
}
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum End {
    Duration,
    Cancelled,
    Limit,
    ReceiverStopped,
    Disconnected,
    ConsumerClosed,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub schema_version: u8,
    pub artifact_type: &'static str,
    pub seconds: u16,
    pub started_at_unix_ms: u64,
    pub elapsed_ms: u64,
    pub reason: End,
    pub before_stop_bytes: usize,
    pub stop_confirmed: bool,
    pub vehicle_queries_sent: u8,
    pub hardware_verified: bool,
    pub chunks: Vec<Chunk>,
}

fn ms(d: Duration) -> u64 {
    d.as_millis().min(u128::from(u64::MAX)) as u64
}

/// The terminal result includes all batches, independently of progress delivery.
/// Batches are timestamped at host receive time and may split a serial line.
pub fn receive(
    transport: Box<dyn Transport>,
    config: ConnectionConfig,
    banner: &str,
    seconds: u16,
    cancel: &AtomicBool,
    mut progress: impl FnMut(Chunk) -> bool,
) -> Result<Capture, ObdError> {
    validate(&config, banner, seconds)?;
    let (mut session, reset) = ElmSession::identify(transport, config, cancel)?;
    if reset != RX || session.info.adapter_identity != RX {
        return Err(ObdError::AdapterChanged.at("ATI"));
    }
    session.configure_format(cancel)?;
    let (protocol, _) = session.initialization_exchange(Command::DetectedProtocol, cancel)?;
    if response_lines(&protocol, "ATDPN")? != ["2"] {
        return Err(ObdError::ProtocolMismatch.at("ATDPN"));
    }
    let timeout = session.command_timeout();
    let mut port = session.transport.take().ok_or(ObdError::Closed)?;
    let deadline = port.elapsed().saturating_add(timeout);
    write_command(&mut *port, &Command::MonitorAll, deadline, cancel).map_err(|e| e.at("ATMA"))?;
    let start = port.elapsed();
    let started_at_unix_ms = ms(std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default());
    let elapsed = |t: &dyn Transport| t.elapsed().saturating_sub(start);
    let mut chunks = Vec::new();
    let mut total = 0usize;
    let mut pending = Vec::new();
    let mut last = 0;
    let mut line_end = true;
    let mut buffer = [0; 512];
    let mut active = true;
    let reason = loop {
        let now = elapsed(&*port);
        if cancel.load(Ordering::Acquire) {
            break End::Cancelled;
        }
        if now >= Duration::from_secs(seconds.into()) {
            break End::Duration;
        }
        if total >= LIMIT {
            break End::Limit;
        }
        let room = buffer.len().min(LIMIT - total);
        let read = match port.read(&mut buffer[..room]) {
            Ok(n) if n <= room => n,
            Err(e) if retryable(&e) => 0,
            _ => {
                active = false;
                break End::Disconnected;
            }
        };
        if read == 0 {
            port.sleep(Duration::from_millis(1));
        } else {
            pending.extend_from_slice(&buffer[..read]);
            total += read;
            line_end = buffer[read - 1] == b'\r';
            if buffer[..read].contains(&b'>') {
                active = false;
                break End::ReceiverStopped;
            }
        }
        let now = ms(elapsed(&*port));
        if pending.len() >= 4096
            || now.saturating_sub(last) >= if pending.is_empty() { 1000 } else { 200 }
        {
            let chunk = Chunk {
                elapsed_ms: now,
                bytes: std::mem::take(&mut pending),
            };
            last = now;
            let delivered = progress(chunk.clone());
            chunks.push(chunk);
            if !delivered {
                break End::ConsumerClosed;
            }
        }
    };
    if !pending.is_empty() {
        chunks.push(Chunk {
            elapsed_ms: ms(elapsed(&*port)),
            bytes: pending,
        });
    }
    // The RX firmware treats a single CR as stop and never repeats a
    // command. Only after a complete ATMA on this exact banner. Close on
    // an early prompt or disconnect. Never send another command or retry.
    let mut stop_confirmed = false;
    if active {
        let deadline = port.elapsed().saturating_add(STOP_TIME);
        if write_command(
            &mut *port,
            &Command::StopLinkRx,
            deadline,
            &AtomicBool::new(false),
        )
        .is_ok()
        {
            let mut tail = Vec::new();
            while port.elapsed() < deadline && tail.len() < 8192 {
                let room = buffer.len().min(8192 - tail.len());
                match port.read(&mut buffer[..room]) {
                    Ok(0) => port.sleep(Duration::from_millis(1)),
                    Ok(n) if n <= room => {
                        tail.extend_from_slice(&buffer[..n]);
                        if buffer[..n].contains(&b'>') {
                            stop_confirmed = port.elapsed() < deadline
                                && !tail[..tail.len() - 1].contains(&b'>')
                                && ((line_end && tail == b"STOPPED\r>")
                                    || tail.ends_with(b"\rSTOPPED\r>"));
                            break;
                        }
                    }
                    Err(e) if retryable(&e) => port.sleep(Duration::from_millis(1)),
                    _ => break,
                }
            }
            if !tail.is_empty() {
                chunks.push(Chunk {
                    elapsed_ms: ms(elapsed(&*port)),
                    bytes: tail,
                });
            }
        }
    }
    Ok(Capture {
        schema_version: 1,
        artifact_type: "wraith-link-rx",
        seconds,
        started_at_unix_ms,
        elapsed_ms: ms(elapsed(&*port)),
        reason,
        before_stop_bytes: total,
        stop_confirmed,
        vehicle_queries_sent: 0,
        hardware_verified: false,
        chunks,
    })
}
