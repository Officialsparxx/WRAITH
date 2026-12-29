//! A deliberately small generic Mode 01 PID catalogue and strict decoders.
//!
//! Scaling references (facts/formulas, no external definition file bundled):
//! <https://www.obdsol.com/knowledgebase/obd-software-development/reading-real-time-data/>
//! <https://www.csselectronics.com/pages/obd2-pid-table-on-board-diagnostics-j1979>

use serde::{Deserialize, Serialize};

use crate::protocol::{validate_payload, ParseError};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PidDefinition {
    pub pid: u8,
    pub name: String,
    pub unit: String,
    pub data_bytes: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub pid: u8,
    pub name: String,
    pub unit: String,
    pub value: f64,
}

const DEFINITIONS: &[(u8, &str, &str, usize)] = &[
    (0x00, "Supported PIDs 01–20", "bitmap", 4),
    (0x04, "Calculated engine load", "%", 1),
    (0x05, "Coolant temperature", "°C", 1),
    (0x06, "Short-term fuel trim, bank 1", "%", 1),
    (0x07, "Long-term fuel trim, bank 1", "%", 1),
    (0x0B, "Manifold absolute pressure", "kPa", 1),
    (0x0C, "Engine speed", "rpm", 2),
    (0x0D, "Vehicle speed", "km/h", 1),
    (0x0E, "Ignition timing advance", "° before TDC", 1),
    (0x0F, "Intake-air temperature", "°C", 1),
    (0x10, "Mass airflow", "g/s", 2),
    (0x11, "Throttle position", "%", 1),
    (0x20, "Supported PIDs 21–40", "bitmap", 4),
    (0x40, "Supported PIDs 41–60", "bitmap", 4),
    (0x42, "Control module voltage", "V", 2),
];

/// Supported software decoders, not evidence that any particular ECU supports
/// these PIDs. Use that ECU's bitmaps before sending a measurement request.
pub fn catalog() -> Vec<PidDefinition> {
    DEFINITIONS
        .iter()
        .map(|&(pid, name, unit, data_bytes)| PidDefinition {
            pid,
            name: name.into(),
            unit: unit.into(),
            data_bytes,
        })
        .collect()
}

/// Validate a PID before a transport sends it; counts exclude `41 PID`.
pub fn data_bytes(pid: u8) -> Result<usize, ParseError> {
    DEFINITIONS
        .iter()
        .find(|definition| definition.0 == pid)
        .map(|definition| definition.3)
        .ok_or(ParseError::UnsupportedPid(pid))
}

/// Decode a scalar measurement from the complete application payload, including
/// its service and PID. A malformed, missing, or unsupported reading is an error.
pub fn decode(pid: u8, payload: &[u8]) -> Result<Reading, ParseError> {
    validate_payload(pid, payload)?;
    let a = f64::from(payload[2]);
    let pair = || f64::from(u16::from_be_bytes([payload[2], payload[3]]));
    let value = match pid {
        0x04 | 0x11 => a * 100.0 / 255.0,
        0x05 | 0x0F => a - 40.0,
        0x06 | 0x07 => (a - 128.0) * 100.0 / 128.0,
        0x0B | 0x0D => a,
        0x0C => pair() / 4.0,
        0x0E => a / 2.0 - 64.0,
        0x10 => pair() / 100.0,
        0x42 => pair() / 1000.0,
        _ => return Err(ParseError::UnsupportedPid(pid)),
    };
    let definition = DEFINITIONS
        .iter()
        .find(|definition| definition.0 == pid)
        .ok_or(ParseError::UnsupportedPid(pid))?;
    Ok(Reading {
        pid,
        name: definition.1.into(),
        unit: definition.2.into(),
        value,
    })
}

/// Return the PIDs asserted by one ECU's bitmap. Bit 31 represents `base + 1`,
/// and bit zero represents `base + 32` (also the next page's availability bit).
/// Never combine bitmaps from different response sources.
pub fn supported_pids(base: u8, payload: &[u8]) -> Result<Vec<u8>, ParseError> {
    if !matches!(base, 0x00 | 0x20 | 0x40) {
        return Err(ParseError::UnsupportedPid(base));
    }
    validate_payload(base, payload)?;
    let bits = u32::from_be_bytes([payload[2], payload[3], payload[4], payload[5]]);
    Ok((0_u8..32)
        .filter(|offset| bits & (1_u32 << (31 - offset)) != 0)
        .map(|offset| base + offset + 1)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_value(pid: u8, data: &[u8], expected: f64) {
        let mut payload = vec![0x41, pid];
        payload.extend_from_slice(data);
        assert!((decode(pid, &payload).unwrap().value - expected).abs() < 1e-10);
    }

    #[test]
    fn scalar_decoders_match_reference_values_and_extremes() {
        assert_value(0x04, &[0], 0.0);
        assert_value(0x04, &[255], 100.0);
        assert_value(0x05, &[0], -40.0);
        assert_value(0x05, &[100], 60.0);
        assert_value(0x05, &[255], 215.0);
        assert_value(0x06, &[0], -100.0);
        assert_value(0x06, &[128], 0.0);
        assert_value(0x07, &[255], 99.21875);
        assert_value(0x0B, &[101], 101.0);
        assert_value(0x0C, &[0x0F, 0xA0], 1000.0);
        assert_value(0x0C, &[255, 255], 16383.75);
        assert_value(0x0D, &[255], 255.0);
        assert_value(0x0E, &[0], -64.0);
        assert_value(0x0E, &[255], 63.5);
        assert_value(0x0F, &[70], 30.0);
        assert_value(0x10, &[0x01, 0xF4], 5.0);
        assert_value(0x10, &[255, 255], 655.35);
        assert_value(0x11, &[255], 100.0);
        assert_value(0x42, &[0x36, 0xB0], 14.0);
        assert_value(0x42, &[255, 255], 65.535);
    }

    #[test]
    fn strict_payload_boundaries_never_default_to_zero_or_scan_for_bytes() {
        for invalid in [
            vec![],
            vec![0x41],
            vec![0x41, 0x0C, 0x10],
            vec![0x41, 0x0C, 0x10, 0, 0],
            vec![0, 0x41, 0x0C, 0x10, 0],
            vec![0x41, 0x0D, 0x10, 0],
        ] {
            assert!(decode(0x0C, &invalid).is_err());
        }
        assert!(matches!(
            decode(0x99, &[0x41, 0x99, 0]),
            Err(ParseError::UnsupportedPid(0x99))
        ));
        assert!(matches!(
            decode(0x05, &[0x7F, 1, 0x12]),
            Err(ParseError::NegativeResponse { .. })
        ));
        assert!(decode(0, &[0x41, 0, 0, 0, 0, 0]).is_err());
    }

    #[test]
    fn bitmaps_preserve_msb_order_and_base_without_source_merging() {
        assert_eq!(
            supported_pids(0, &[0x41, 0, 0x80, 0, 0, 1]).unwrap(),
            [1, 0x20]
        );
        assert_eq!(
            supported_pids(0x20, &[0x41, 0x20, 0x40, 0, 0, 1]).unwrap(),
            [0x22, 0x40]
        );
        assert_eq!(
            supported_pids(0x40, &[0x41, 0x40, 0x40, 0, 0, 0]).unwrap(),
            [0x42]
        );
        assert!(supported_pids(0, &[0x41, 0, 0, 0, 0, 0])
            .unwrap()
            .is_empty());
        assert_eq!(
            supported_pids(0, &[0x41, 0, 255, 255, 255, 255])
                .unwrap()
                .len(),
            32
        );
        assert!(supported_pids(0, &[0x41, 0x20, 0, 0, 0, 0]).is_err());
        assert!(supported_pids(0x60, &[0x41, 0x60, 0, 0, 0, 0]).is_err());
    }

    #[test]
    fn every_catalogue_entry_has_exact_lengths_and_unique_ids() {
        let entries = catalog();
        let ids: std::collections::HashSet<_> = entries.iter().map(|entry| entry.pid).collect();
        assert_eq!(entries.len(), ids.len());
        for definition in entries {
            assert_eq!(data_bytes(definition.pid).unwrap(), definition.data_bytes);
            let mut payload = vec![0x41, definition.pid];
            payload.resize(definition.data_bytes + 2, 0);
            assert!(validate_payload(definition.pid, &payload).is_ok());
            payload.push(0);
            assert!(validate_payload(definition.pid, &payload).is_err());
        }
    }
}
