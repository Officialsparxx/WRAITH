//! Owned serial I/O with bounded operations; no port scanning or baud probing.

use crate::elm::{ConnectionConfig, ObdError};
use std::io::{self, Read, Write};
use std::time::{Duration, Instant};

pub const IO_TIMEOUT: Duration = Duration::from_millis(100);

/// Implementations must bound each read/write and report monotonic elapsed
/// time. The clock methods permit deterministic scripted tests without a car.
/// There is intentionally no `Write::flush`: Windows FlushFileBuffers can
/// ignore write timeouts. The engine instead drains pending_output by deadline.
pub trait Transport: Send {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize>;
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize>;
    fn pending_output(&mut self) -> io::Result<u32>;
    fn clear_input(&mut self) -> io::Result<()>;
    fn elapsed(&self) -> Duration;
    fn sleep(&mut self, duration: Duration);
}

struct SerialTransport {
    port: Box<dyn serialport::SerialPort>,
    opened: Instant,
}

impl Transport for SerialTransport {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.port.read(bytes)
    }

    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.port.write(bytes)
    }

    fn pending_output(&mut self) -> io::Result<u32> {
        self.port.bytes_to_write().map_err(io::Error::other)
    }

    fn clear_input(&mut self) -> io::Result<()> {
        self.port
            .clear(serialport::ClearBuffer::Input)
            .map_err(io::Error::other)
    }

    fn elapsed(&self) -> Duration {
        self.opened.elapsed()
    }

    fn sleep(&mut self, duration: Duration) {
        std::thread::sleep(duration);
    }
}

fn check_selection(
    config: &ConnectionConfig,
    ports: &[serialport::SerialPortInfo],
) -> Result<(), ObdError> {
    let mut candidates = ports.iter().filter(|p| p.port_name == config.port);
    let selected = candidates.next();
    if candidates.next().is_some() {
        return Err(ObdError::PortChanged);
    }
    if let Some(expected) = &config.expected_port_fingerprint {
        if !selected
            .is_some_and(|port| wraith_adapters::fingerprint(port).eq_ignore_ascii_case(expected))
        {
            return Err(ObdError::PortChanged);
        }
    } else if selected.is_none() {
        return Err(ObdError::InvalidConfig(
            "The named port was not enumerated; use adapters.list and select its exact name".into(),
        ));
    }
    Ok(())
}

fn verify_port(config: &ConnectionConfig) -> Result<(), ObdError> {
    let ports =
        serialport::available_ports().map_err(|error| ObdError::Transport(error.to_string()))?;
    check_selection(config, &ports)
}

/// Opens only the explicitly named, currently enumerated port at one requested
/// baud rate. The returned handle is exclusively owned and never cloned.
pub fn open_serial(config: &ConnectionConfig) -> Result<Box<dyn Transport>, ObdError> {
    config.validate()?;
    verify_port(config)?;
    let builder = serialport::new(&config.port, config.baud_rate)
        .data_bits(serialport::DataBits::Eight)
        .parity(serialport::Parity::None)
        .stop_bits(serialport::StopBits::One)
        .flow_control(serialport::FlowControl::None)
        .timeout(IO_TIMEOUT);
    // POSIX open_native exposes exclusivity explicitly. Windows CreateFile is
    // already opened without sharing by serialport. Neither path clones it.
    #[cfg(unix)]
    let port: Box<dyn serialport::SerialPort> = {
        let mut port = builder
            .open_native()
            .map_err(|error| ObdError::Transport(error.to_string()))?;
        port.set_exclusive(true)
            .map_err(|error| ObdError::Transport(error.to_string()))?;
        Box::new(port)
    };
    #[cfg(not(unix))]
    let port = builder
        .open()
        .map_err(|error| ObdError::Transport(error.to_string()))?;
    // A port can be reassigned between enumeration and open. Recheck before
    // the first byte is sent. Identical descriptors cannot detect every swap.
    if config.expected_port_fingerprint.is_some() {
        verify_port(config)?;
    }
    Ok(Box::new(SerialTransport {
        port,
        opened: Instant::now(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serialport::{SerialPortInfo, SerialPortType, UsbPortInfo};

    #[test]
    fn changed_port_metadata_blocks_before_adapter_reset() {
        let original = SerialPortInfo {
            port_name: "SIMULATED".into(),
            port_type: SerialPortType::UsbPort(UsbPortInfo {
                vid: 42,
                pid: 9,
                serial_number: Some("fixture".into()),
                manufacturer: None,
                product: Some("Demo".into()),
            }),
        };
        let config: ConnectionConfig = serde_json::from_value(serde_json::json!({
            "port":"SIMULATED", "expectedPortFingerprint":wraith_adapters::fingerprint(&original)
        }))
        .unwrap();
        config.validate().unwrap();
        let mut swapped = original.clone();
        if let SerialPortType::UsbPort(usb) = &mut swapped.port_type {
            usb.serial_number = Some("other".into());
        }
        let unknown = SerialPortInfo {
            port_type: SerialPortType::Unknown,
            ..original.clone()
        };
        check_selection(&config, std::slice::from_ref(&original)).unwrap();
        for ports in [
            vec![],
            vec![swapped],
            vec![unknown],
            vec![original.clone(), original],
        ] {
            assert_eq!(
                check_selection(&config, &ports).unwrap_err().code(),
                "port_changed"
            );
        }
        let bad = ConnectionConfig {
            expected_port_fingerprint: Some("bad".into()),
            ..config
        };
        assert_eq!(
            bad.validate().unwrap_err().code(),
            "invalid_connection_config"
        );
    }
}
