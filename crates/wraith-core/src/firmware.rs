use serde::Serialize;
use sha2::{Digest, Sha256};
use thiserror::Error;

pub const MAX_FIRMWARE_BYTES: usize = 4 * 1024 * 1024;
/// Keep worst-case output bounded even for differences at alternating offsets.
pub const MAX_REPORTED_RANGES: usize = 128;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DifferenceRange {
    pub file_offset: usize,
    pub end_offset_exclusive: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub schema_version: u8,
    pub artifact_type: &'static str,
    pub baseline_sha256: String,
    pub candidate_sha256: String,
    pub baseline_size_bytes: usize,
    pub candidate_size_bytes: usize,
    pub identical: bool,
    /// Only unequal bytes present in both images. Never padded.
    pub changed_bytes: usize,
    pub missing_tail_bytes: usize,
    pub extra_tail_bytes: usize,
    pub first_difference: Option<usize>,
    pub last_difference: Option<usize>,
    pub range_count: usize,
    pub ranges_truncated: bool,
    pub ranges: Vec<DifferenceRange>,
    pub identity_verified: bool,
    pub restore_supported: bool,
    pub write_supported: bool,
}

/// Compare aligned file positions without inferring ECU addresses, edit intent
/// or a relocation. Changed spans cover the common prefix length only. Any
/// additional bytes in the longer file are accounted for separately.
pub fn compare(baseline: &[u8], candidate: &[u8]) -> Result<Comparison, FirmwareError> {
    if baseline.is_empty() {
        return Err(FirmwareError::Empty);
    }
    if baseline.len().max(candidate.len()) > MAX_FIRMWARE_BYTES {
        return Err(FirmwareError::TooLarge);
    }
    let mut ranges = Vec::new();
    let mut first = None;
    let mut last = None;
    let mut changed = 0;
    let mut range_count = 0;
    let mut start = None;
    let shared = baseline.len().min(candidate.len());
    // One final sentinel closes a range that reaches the end of the overlap.
    for position in 0..=shared {
        if position < shared && baseline[position] != candidate[position] {
            first.get_or_insert(position);
            last = Some(position);
            start.get_or_insert(position);
            changed += 1;
        } else if let Some(file_offset) = start.take() {
            range_count += 1;
            if ranges.len() < MAX_REPORTED_RANGES {
                ranges.push(DifferenceRange {
                    file_offset,
                    end_offset_exclusive: position,
                });
            }
        }
    }
    if baseline.len() != candidate.len() {
        first.get_or_insert(shared);
        last = Some(baseline.len().max(candidate.len()) - 1);
    }
    Ok(Comparison {
        schema_version: 1,
        artifact_type: "wraith-image-comparison",
        baseline_sha256: format!("{:x}", Sha256::digest(baseline)),
        candidate_sha256: format!("{:x}", Sha256::digest(candidate)),
        baseline_size_bytes: baseline.len(),
        candidate_size_bytes: candidate.len(),
        identical: first.is_none(),
        changed_bytes: changed,
        missing_tail_bytes: baseline.len() - shared,
        extra_tail_bytes: candidate.len() - shared,
        first_difference: first,
        last_difference: last,
        range_count,
        ranges_truncated: ranges.len() < range_count,
        ranges,
        identity_verified: false,
        restore_supported: false,
        write_supported: false,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirmwareInspection {
    pub name: String,
    pub size_bytes: usize,
    pub sha256: String,
    pub identification: &'static str,
    pub write_supported: bool,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum FirmwareError {
    #[error("The image is empty")]
    Empty,
    #[error("Image exceeds the 4 MiB inspection limit")]
    TooLarge,
}

/// Fingerprint bytes without guessing an ECU from their size or filename.
/// SHA-256 identifies the file; it is not an ECU checksum or safety validation.
pub fn inspect(name: String, bytes: &[u8]) -> Result<FirmwareInspection, FirmwareError> {
    if bytes.is_empty() {
        return Err(FirmwareError::Empty);
    }
    if bytes.len() > MAX_FIRMWARE_BYTES {
        return Err(FirmwareError::TooLarge);
    }
    Ok(FirmwareInspection {
        name,
        size_bytes: bytes.len(),
        sha256: format!("{:x}", Sha256::digest(bytes)),
        identification: "unidentified",
        write_supported: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn produces_known_sha256_without_claiming_compatibility() {
        let result = inspect("not-a-tune.bin".into(), b"abc").unwrap();
        assert_eq!(
            result.sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(result.size_bytes, 3);
        assert_eq!(result.identification, "unidentified");
        assert!(!result.write_supported);
    }

    #[test]
    fn reports_disjoint_spans_and_unaligned_lengths_without_synthesizing_bytes() {
        let result = compare(b"abcdefg", b"1bcd23").unwrap();
        assert!(!result.identical);
        assert_eq!(result.changed_bytes, 3);
        assert_eq!(result.range_count, 2);
        assert_eq!(result.first_difference, Some(0));
        assert_eq!(result.last_difference, Some(6));
        assert_eq!(
            result.ranges,
            [
                DifferenceRange {
                    file_offset: 0,
                    end_offset_exclusive: 1
                },
                DifferenceRange {
                    file_offset: 4,
                    end_offset_exclusive: 6
                }
            ]
        );
        assert_eq!(result.missing_tail_bytes, 1);
        assert_eq!(result.extra_tail_bytes, 0);
        let longer = compare(&[0, 1], &[0, 1, 0]).unwrap();
        assert_eq!(longer.extra_tail_bytes, 1);
        assert_eq!(longer.first_difference, Some(2));
        assert_eq!(longer.changed_bytes, 0);
        assert!(longer.ranges.is_empty());
        let empty = compare(b"abc", b"").unwrap();
        assert_eq!(empty.missing_tail_bytes, 3);
        assert_eq!(empty.first_difference, Some(0));
        assert!(compare(b"", b"").is_err());
        let same = compare(b"abc", b"abc").unwrap();
        assert!(
            same.identical && same.last_difference.is_none() && same.first_difference.is_none()
        );
        assert_eq!(same.baseline_sha256, same.candidate_sha256);
        assert!(!same.write_supported && !same.identity_verified && !same.restore_supported);
    }

    #[test]
    fn repeated_changes_do_not_truncate_counts_or_tail_evidence() {
        let data = [0, 1].repeat(1024);
        let report = compare(&data, &[0; 2048]).unwrap();
        assert_eq!(report.ranges.len(), MAX_REPORTED_RANGES);
        assert!(report.ranges_truncated);
        assert_eq!(report.changed_bytes, 1024);
        assert_eq!(report.range_count, 1024);
        assert_eq!(report.last_difference, Some(2047));
        assert!(compare(&[0], &vec![0; MAX_FIRMWARE_BYTES + 1]).is_err());
    }

    #[test]
    fn rejects_empty_and_oversize_inputs() {
        assert_eq!(
            inspect("empty".into(), &[]).unwrap_err(),
            FirmwareError::Empty
        );
        assert_eq!(
            inspect("large".into(), &vec![0; MAX_FIRMWARE_BYTES + 1]).unwrap_err(),
            FirmwareError::TooLarge
        );
    }
}
