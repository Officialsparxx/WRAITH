//! Generic Mode 01 PID catalogue and strict decoders.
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

// Shared with the file-only VPW viewer. This table is compiled into the
// application. Imported evidence can never add a new command or formula.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Raw {
    U8,
    U16,
    I16,
    U8Pair,
    U16Pair,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Scalar {
    pid: u8,
    name: String,
    unit: String,
    raw: Raw,
    mul: u16,
    div: u16,
    offset: i16,
}

impl Scalar {
    fn width(&self) -> usize {
        match self.raw {
            Raw::U8 => 1,
            Raw::U16 | Raw::I16 | Raw::U8Pair => 2,
            Raw::U16Pair => 4,
        }
    }
}

static SCALARS: std::sync::LazyLock<Vec<Scalar>> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("mode01.json")).expect("built-in Mode 01 definitions")
});

fn scalar(pid: u8) -> Result<&'static Scalar, ParseError> {
    SCALARS
        .iter()
        .find(|d| d.pid == pid)
        .ok_or(ParseError::UnsupportedPid(pid))
}

/// Supported software decoders, not evidence that any particular ECU supports
/// these PIDs. Use that ECU's bitmaps before sending a measurement request.
pub fn catalog() -> Vec<PidDefinition> {
    let mut result: Vec<_> = SCALARS
        .iter()
        .map(|s| PidDefinition {
            pid: s.pid,
            name: s.name.clone(),
            unit: s.unit.clone(),
            data_bytes: s.width(),
        })
        .collect();
    for pid in [0, 0x20, 0x40] {
        result.push(PidDefinition {
            pid,
            name: format!("Supported PIDs {:02X}–{:02X}", pid + 1, pid + 32),
            unit: "bitmap".into(),
            data_bytes: 4,
        });
    }
    result.sort_unstable_by_key(|entry| entry.pid);
    result
}

/// Validate a PID before a transport sends it. Counts exclude the service and PID.
pub fn data_bytes(pid: u8) -> Result<usize, ParseError> {
    if matches!(pid, 0 | 0x20 | 0x40) {
        return Ok(4);
    }
    Ok(scalar(pid)?.width())
}

/// Paired oxygen PIDs graph the first quantity. Always require both fields
/// and retain the full response in the observation's raw payload.
pub fn decode(pid: u8, payload: &[u8]) -> Result<Reading, ParseError> {
    validate_payload(pid, payload)?;
    let s = scalar(pid)?;
    let raw = match s.raw {
        Raw::U8 | Raw::U8Pair => f64::from(payload[2]),
        Raw::U16 | Raw::U16Pair => f64::from(u16::from_be_bytes([payload[2], payload[3]])),
        Raw::I16 => f64::from(i16::from_be_bytes([payload[2], payload[3]])),
    };
    let value = raw * f64::from(s.mul) / f64::from(s.div) + f64::from(s.offset);
    Ok(Reading {
        pid,
        name: s.name.clone(),
        unit: s.unit.clone(),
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
        assert_value(0x08, &[64], -50.0);
        assert_value(0x0A, &[80], 240.0);
        assert_value(0x14, &[190, 255], 0.95);
        assert_value(0x1F, &[0x0E, 0x10], 3600.0);
        assert_value(0x22, &[0x03, 0xE8], 79.0);
        assert_value(0x24, &[0x80, 0, 255, 255], 1.0);
        assert_value(0x2D, &[128], 0.0);
        assert_value(0x32, &[0xFF, 0xFF], -0.25);
        assert_value(0x32, &[0x80, 0x00], -8192.0);
        assert_value(0x3C, &[0x01, 0x90], 0.0);
        assert_value(0x43, &[1, 254], 200.0);
        assert_value(0x44, &[128, 0], 1.0);
        assert_value(0x5C, &[120], 80.0);
        assert_value(0x5D, &[0x69, 0], 0.0);
        assert_value(0x5E, &[0, 20], 1.0);
        assert!(decode(0x14, &[0x41, 0x14, 0xFF]).is_err());
        assert!(decode(0x34, &[0x41, 0x34, 0x80, 0]).is_err());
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
        assert_eq!(SCALARS.len(), 75);
        for s in SCALARS.iter() {
            assert!((4..=0x5F).contains(&s.pid) && s.pid != 0x20 && s.pid != 0x40);
            assert!(s.div > 0 && s.mul > 0);
            assert!(!s.unit.contains([',', '\r', '\n']));
            let mut payload = vec![0x41, s.pid];
            payload.resize(2 + s.width(), 0xFF);
            assert!(decode(s.pid, &payload).unwrap().value.is_finite());
        }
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
