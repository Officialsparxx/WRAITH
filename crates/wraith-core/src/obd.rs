//! Minimal SAE J1979 Mode 01 payload decoding.
//!
//! The transport must remove adapter echoes, bus headers, checksums, and framing,
//! and provide exactly one ECU response. This parser never scans arbitrary text
//! for a plausible value and does not infer support from a successful decode.
//!
//! Formula references (implementation written independently):
//! - https://www.obdsol.com/knowledgebase/obd-software-development/reading-real-time-data/
//! - https://docs.emtronaustralia.com.au/displays/functions/obd2/index.html

use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Measurement {
    EngineRpm(f64),
    CoolantCelsius(f64),
    ThrottlePercent(f64),
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum DecodeError {
    #[error("Response must contain the Mode 01 response service (0x41) and a PID")]
    Service,
    #[error("PID 0x{0:02X} is not implemented")]
    UnsupportedPid(u8),
    #[error("PID 0x{pid:02X} expects {expected} bytes including service/PID; received {actual}")]
    Length {
        pid: u8,
        expected: usize,
        actual: usize,
    },
}

pub fn decode_mode01(payload: &[u8]) -> Result<Measurement, DecodeError> {
    if payload.len() < 2 || payload[0] != 0x41 {
        return Err(DecodeError::Service);
    }
    let pid = payload[1];
    let expected = match pid {
        0x0C => 4,
        0x05 | 0x11 => 3,
        _ => return Err(DecodeError::UnsupportedPid(pid)),
    };
    if payload.len() != expected {
        return Err(DecodeError::Length {
            pid,
            expected,
            actual: payload.len(),
        });
    }
    Ok(match pid {
        0x0C => {
            Measurement::EngineRpm(f64::from(u16::from_be_bytes([payload[2], payload[3]])) / 4.0)
        }
        0x05 => Measurement::CoolantCelsius(f64::from(payload[2]) - 40.0),
        0x11 => Measurement::ThrottlePercent(f64::from(payload[2]) * 100.0 / 255.0),
        _ => unreachable!("PID was checked above"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_known_responses_and_boundaries() {
        assert_eq!(
            decode_mode01(&[0x41, 0x0C, 0x1A, 0xF8]),
            Ok(Measurement::EngineRpm(1726.0))
        );
        assert_eq!(
            decode_mode01(&[0x41, 0x05, 130]),
            Ok(Measurement::CoolantCelsius(90.0))
        );
        assert_eq!(
            decode_mode01(&[0x41, 0x05, 0]),
            Ok(Measurement::CoolantCelsius(-40.0))
        );
        assert_eq!(
            decode_mode01(&[0x41, 0x11, 255]),
            Ok(Measurement::ThrottlePercent(100.0))
        );
    }

    #[test]
    fn rejects_wrong_service_truncation_and_concatenated_responses() {
        for input in [
            &[][..],
            &[0x41][..],
            &[0x7F, 0x01, 0x12][..],
            &[0x41, 0x0C, 0x1A][..],
            &[0x41, 0x05, 130, 0x41, 0x05, 131][..],
        ] {
            assert!(decode_mode01(input).is_err());
        }
        assert_eq!(
            decode_mode01(&[0x41, 0xFF]),
            Err(DecodeError::UnsupportedPid(0xFF))
        );
    }
}
