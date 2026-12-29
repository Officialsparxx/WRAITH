#![forbid(unsafe_code)]

use serde::Serialize;
use serialport::{SerialPortInfo, SerialPortType};
use sha2::{Digest, Sha256};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterPort {
    pub name: String,
    /// Snapshot of OS metadata. A match cannot authenticate the device.
    pub port_fingerprint: String,
    pub kind: &'static str,
    pub manufacturer: Option<String>,
    pub product: Option<String>,
    pub serial_number: Option<String>,
    /// USB bridge identifiers, when the host supplies them. They identify
    /// neither the ELM firmware nor the vehicle's protocol.
    pub usb_vid: Option<String>,
    pub usb_pid: Option<String>,
}

/// Bind an explicit selection to the metadata reported at scan time without
/// embedding the raw serial number in exported CLI requests. Missing fields
/// and empty strings are distinct. Do not use Debug formatting for this wire value.
pub fn fingerprint(port: &SerialPortInfo) -> String {
    let mut hash = Sha256::new();
    hash.update(b"wraith.port.v1\0");
    hash.update((port.port_name.len() as u64).to_be_bytes());
    hash.update(port.port_name.as_bytes());
    match &port.port_type {
        SerialPortType::UsbPort(info) => {
            hash.update(b"usb");
            hash.update(info.vid.to_be_bytes());
            hash.update(info.pid.to_be_bytes());
            for field in [&info.serial_number, &info.manufacturer, &info.product] {
                if let Some(value) = field {
                    hash.update([1]);
                    hash.update((value.len() as u64).to_be_bytes());
                    hash.update(value.as_bytes());
                } else {
                    hash.update([0]);
                }
            }
        }
        SerialPortType::BluetoothPort => hash.update(b"bluetooth"),
        SerialPortType::PciPort => hash.update(b"pci"),
        SerialPortType::Unknown => hash.update(b"unknown"),
    }
    format!("{:x}", hash.finalize())
}

/// Enumerates ports without opening them. A listed port is not evidence of OBD
/// or programming support, and some devices do not expose serial ports at all.
pub fn list() -> Result<Vec<AdapterPort>, String> {
    let ports = serialport::available_ports().map_err(|error| error.to_string())?;
    let mut results: Vec<_> = ports
        .into_iter()
        .map(|port| {
            let port_fingerprint = fingerprint(&port);
            let (usb_vid, usb_pid) = match &port.port_type {
                SerialPortType::UsbPort(info) => (
                    Some(format!("{:04X}", info.vid)),
                    Some(format!("{:04X}", info.pid)),
                ),
                _ => (None, None),
            };
            let (kind, manufacturer, product, serial_number) = match port.port_type {
                SerialPortType::UsbPort(info) => {
                    ("usb", info.manufacturer, info.product, info.serial_number)
                }
                SerialPortType::BluetoothPort => ("bluetooth", None, None, None),
                SerialPortType::PciPort => ("pci", None, None, None),
                SerialPortType::Unknown => ("unknown", None, None, None),
            };
            AdapterPort {
                name: port.port_name,
                port_fingerprint,
                kind,
                manufacturer,
                product,
                serial_number,
                usb_vid,
                usb_pid,
            }
        })
        .collect();
    results.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(results)
}
