//! Offline backup integrity and exact-order capture assembly.
//!
//! Regions, identities and acquisition metadata are caller assertions. Matching
//! hashes establish agreement with this manifest, never stock authenticity,
//! correct ECU addresses, an ECU checksum, or a tested recovery procedure.
//! No function performs I/O, selects a PCM layout or implements a read kernel.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use thiserror::Error;

pub const MAX_BACKUP_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_REGIONS: usize = 32;
pub const MIN_BLOCK_SIZE: usize = 16;
pub const MAX_BLOCK_SIZE: usize = 65_536;
pub const MAX_SAFE_TIMESTAMP: u64 = 9_007_199_254_740_991;
pub const MANIFEST_ARTIFACT_TYPE: &str = "wraith-firmware-backup-manifest";

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryRegion {
    pub name: String,
    pub start_address: u32,
    pub length: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum CaptureSource {
    ImportedFile,
    ScriptedFixture,
    TransportCapture,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CaptureContext {
    pub vehicle_label: String,
    pub controller_label: String,
    pub adapter_label: String,
    pub acquisition_tool: String,
    pub captured_at_unix_ms: u64,
    pub source: CaptureSource,
}

impl CaptureContext {
    pub fn validate(&self) -> Result<(), BackupError> {
        if [
            &self.vehicle_label,
            &self.controller_label,
            &self.adapter_label,
            &self.acquisition_tool,
        ]
        .iter()
        .any(|label| !valid_text(label, 256))
        {
            return Err(BackupError::InvalidContext(
                "labels and acquisitionTool must be nonblank and at most 256 UTF-16 code units",
            ));
        }
        if self.captured_at_unix_ms > MAX_SAFE_TIMESTAMP {
            return Err(BackupError::InvalidContext(
                "capturedAtUnixMs exceeds the JavaScript safe-integer range",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupRegion {
    pub name: String,
    pub start_address: u32,
    pub length: u32,
    pub file_offset: u32,
    pub sha256: String,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
pub enum ContentWarning {
    #[serde(rename = "all-00")]
    All00,
    #[serde(rename = "all-ff")]
    AllFf,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupManifest {
    pub schema_version: u32,
    pub artifact_type: String,
    #[serde(deserialize_with = "crate::json::named")]
    pub context: CaptureContext,
    pub size_bytes: u32,
    pub sha256: String,
    #[serde(deserialize_with = "crate::json::objects")]
    pub regions: Vec<BackupRegion>,
    pub stock_status: String,
    pub recovery_status: String,
    pub ecu_checksum_status: String,
    pub restore_supported: bool,
    pub content_warnings: Vec<ContentWarning>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VerificationReport {
    pub schema_version: u32,
    pub matches: bool,
    pub expected_size_bytes: u32,
    pub actual_size_bytes: usize,
    pub size_matches: bool,
    pub expected_sha256: String,
    pub actual_sha256: String,
    pub sha256_matches: bool,
    pub mismatched_regions: Vec<String>,
    pub content_warnings: Vec<ContentWarning>,
    pub identity_verified: bool,
    pub stock_status: &'static str,
    pub recovery_status: &'static str,
    pub ecu_checksum_status: &'static str,
    pub restore_supported: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BackupImage {
    pub bytes: Vec<u8>,
    pub manifest: BackupManifest,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupChunk {
    pub address: u32,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReadRequest {
    pub address: u32,
    pub length: u32,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum BackupError {
    #[error("Invalid capture context: {0}")]
    InvalidContext(&'static str),
    #[error("Invalid memory-region declaration: {0}")]
    InvalidRegions(&'static str),
    #[error("Invalid backup manifest: {0}")]
    InvalidManifest(&'static str),
    #[error("A backup image must not be empty")]
    EmptyImage,
    #[error("Backup image exceeds the 4 MiB limit")]
    ImageTooLarge,
    #[error("Declared regions require {expected} bytes, received {actual}")]
    SizeMismatch { expected: usize, actual: usize },
    #[error("Block size must be between 16 and 65536 bytes")]
    InvalidBlockSize,
    #[error("Expected chunk at 0x{expected:08X}, received 0x{actual:08X}")]
    UnexpectedChunk { expected: u32, actual: u32 },
    #[error("Expected exactly {expected} chunk bytes, received {actual}")]
    ChunkLength { expected: usize, actual: usize },
    #[error("The declared image is already complete; extra chunks are not accepted")]
    AlreadyComplete,
    #[error("Backup capture is incomplete: received {actual} of {expected} bytes")]
    Incomplete { expected: usize, actual: usize },
}

impl BackupError {
    pub const fn code(&self) -> &'static str {
        match self {
            Self::InvalidContext(_) => "invalid_backup_context",
            Self::InvalidRegions(_) => "invalid_memory_regions",
            Self::InvalidManifest(_) => "invalid_backup_manifest",
            Self::EmptyImage => "empty_backup_image",
            Self::ImageTooLarge => "backup_image_too_large",
            Self::SizeMismatch { .. } => "backup_size_mismatch",
            Self::InvalidBlockSize => "invalid_backup_block_size",
            Self::UnexpectedChunk { .. } => "unexpected_backup_chunk",
            Self::ChunkLength { .. } => "invalid_backup_chunk_length",
            Self::AlreadyComplete => "backup_already_complete",
            Self::Incomplete { .. } => "incomplete_backup",
        }
    }
}

/// Hash an exact concatenation of caller-declared regions. Gaps in ECU address
/// space do not imply padding in the file: region file offsets are contiguous.
pub fn create_manifest(
    context: CaptureContext,
    regions: Vec<MemoryRegion>,
    bytes: &[u8],
) -> Result<BackupManifest, BackupError> {
    context.validate()?;
    let expected = validate_regions(&regions)?;
    validate_image_size(bytes, false)?;
    if bytes.len() != expected {
        return Err(BackupError::SizeMismatch {
            expected,
            actual: bytes.len(),
        });
    }
    let mut offset = 0usize;
    let regions = regions
        .into_iter()
        .map(|region| {
            let end = offset + region.length as usize;
            let entry = BackupRegion {
                name: region.name,
                start_address: region.start_address,
                length: region.length,
                file_offset: offset as u32,
                sha256: hash(&bytes[offset..end]),
            };
            offset = end;
            entry
        })
        .collect();
    Ok(BackupManifest {
        schema_version: 1,
        artifact_type: MANIFEST_ARTIFACT_TYPE.into(),
        context,
        size_bytes: bytes.len() as u32,
        sha256: hash(bytes),
        regions,
        stock_status: "unverified".into(),
        recovery_status: "unverified".into(),
        ecu_checksum_status: "not-checked".into(),
        restore_supported: false,
        content_warnings: content_warnings(bytes),
    })
}

/// Compare bytes with a structurally valid, untrusted manifest. Truncated,
/// empty, extended or corrupted images return matches=false; malformed
/// manifests and inputs larger than 4 MiB return errors. This is not a signature
/// check and cannot authenticate the caller's region addresses or labels.
pub fn verify(manifest: &BackupManifest, bytes: &[u8]) -> Result<VerificationReport, BackupError> {
    validate_image_size(bytes, true)?;
    validate_manifest(manifest)?;
    let actual_sha256 = hash(bytes);
    let size_matches = bytes.len() == manifest.size_bytes as usize;
    let sha256_matches = actual_sha256.eq_ignore_ascii_case(&manifest.sha256);
    let mismatched_regions: Vec<_> = manifest
        .regions
        .iter()
        .filter_map(|region| {
            let start = region.file_offset as usize;
            let end = start + region.length as usize;
            match bytes.get(start..end) {
                Some(region_bytes) if hash(region_bytes).eq_ignore_ascii_case(&region.sha256) => {
                    None
                }
                _ => Some(region.name.clone()),
            }
        })
        .collect();
    Ok(VerificationReport {
        schema_version: 1,
        matches: size_matches && sha256_matches && mismatched_regions.is_empty(),
        expected_size_bytes: manifest.size_bytes,
        actual_size_bytes: bytes.len(),
        size_matches,
        expected_sha256: manifest.sha256.clone(),
        actual_sha256,
        sha256_matches,
        mismatched_regions,
        content_warnings: content_warnings(bytes),
        identity_verified: false,
        stock_status: "unverified",
        recovery_status: "unverified",
        ecu_checksum_status: "not-checked",
        restore_supported: false,
    })
}

/// Accumulates exactly one caller-declared image. It schedules read requests but
/// never executes them. A rejected chunk leaves all capture state unchanged.
pub struct DumpAssembler {
    regions: Vec<MemoryRegion>,
    block_size: usize,
    total_size: usize,
    region_index: usize,
    region_bytes: usize,
    bytes: Vec<u8>,
}

impl DumpAssembler {
    pub fn new(regions: Vec<MemoryRegion>, block_size: usize) -> Result<Self, BackupError> {
        if !(MIN_BLOCK_SIZE..=MAX_BLOCK_SIZE).contains(&block_size) {
            return Err(BackupError::InvalidBlockSize);
        }
        let total_size = validate_regions(&regions)?;
        Ok(Self {
            regions,
            block_size,
            total_size,
            region_index: 0,
            region_bytes: 0,
            bytes: Vec::with_capacity(total_size),
        })
    }

    pub fn next_request(&self) -> Option<ReadRequest> {
        let region = self.regions.get(self.region_index)?;
        let length = (region.length as usize - self.region_bytes).min(self.block_size);
        // Validation permits the exclusive end 2^32; every actual read starts
        // strictly below that end, so its address remains representable by u32.
        let address = u64::from(region.start_address) + self.region_bytes as u64;
        Some(ReadRequest {
            address: address as u32,
            length: length as u32,
        })
    }

    pub fn push_chunk(&mut self, address: u32, bytes: &[u8]) -> Result<(), BackupError> {
        let request = self.next_request().ok_or(BackupError::AlreadyComplete)?;
        if address != request.address {
            return Err(BackupError::UnexpectedChunk {
                expected: request.address,
                actual: address,
            });
        }
        if bytes.len() != request.length as usize {
            return Err(BackupError::ChunkLength {
                expected: request.length as usize,
                actual: bytes.len(),
            });
        }
        self.bytes.extend_from_slice(bytes);
        self.region_bytes += bytes.len();
        if self.region_bytes == self.regions[self.region_index].length as usize {
            self.region_index += 1;
            self.region_bytes = 0;
        }
        Ok(())
    }

    pub fn finish(self, context: CaptureContext) -> Result<BackupImage, BackupError> {
        if self.region_index != self.regions.len() || self.bytes.len() != self.total_size {
            return Err(BackupError::Incomplete {
                expected: self.total_size,
                actual: self.bytes.len(),
            });
        }
        let manifest = create_manifest(context, self.regions, &self.bytes)?;
        Ok(BackupImage {
            bytes: self.bytes,
            manifest,
        })
    }
}

/// Convenience wrapper shared by CLI and desktop callers. The chunks are
/// already-supplied data; this function never acquires them from a device.
pub fn assemble(
    context: CaptureContext,
    regions: Vec<MemoryRegion>,
    block_size: usize,
    chunks: Vec<BackupChunk>,
) -> Result<BackupImage, BackupError> {
    context.validate()?;
    let mut assembler = DumpAssembler::new(regions, block_size)?;
    for chunk in chunks {
        assembler.push_chunk(chunk.address, &chunk.bytes)?;
    }
    assembler.finish(context)
}

fn validate_regions(regions: &[MemoryRegion]) -> Result<usize, BackupError> {
    if !(1..=MAX_REGIONS).contains(&regions.len()) {
        return Err(BackupError::InvalidRegions("declare 1 to 32 regions"));
    }
    let mut names = HashSet::with_capacity(regions.len());
    let mut previous_end = 0u64;
    let mut total = 0u64;
    for (index, region) in regions.iter().enumerate() {
        if !valid_text(&region.name, 64) || !names.insert(&region.name) {
            return Err(BackupError::InvalidRegions(
                "names must be unique, nonblank and at most 64 UTF-16 code units",
            ));
        }
        if region.length == 0 {
            return Err(BackupError::InvalidRegions(
                "region lengths must be nonzero",
            ));
        }
        let start = u64::from(region.start_address);
        let end = start + u64::from(region.length);
        if end > 1u64 << 32 {
            return Err(BackupError::InvalidRegions(
                "a region extends beyond the 32-bit address space",
            ));
        }
        if index > 0 && start < previous_end {
            return Err(BackupError::InvalidRegions(
                "regions must be sorted by ascending address and must not overlap",
            ));
        }
        total += u64::from(region.length);
        if total > MAX_BACKUP_BYTES as u64 {
            return Err(BackupError::InvalidRegions(
                "combined region length exceeds 4 MiB",
            ));
        }
        previous_end = end;
    }
    Ok(total as usize)
}

/// Validate the untrusted manifest structure before displaying it or comparing bytes.
pub fn validate_manifest(manifest: &BackupManifest) -> Result<(), BackupError> {
    if manifest.schema_version != 1 || manifest.artifact_type != MANIFEST_ARTIFACT_TYPE {
        return Err(BackupError::InvalidManifest(
            "unsupported schemaVersion or artifactType",
        ));
    }
    if manifest.stock_status != "unverified"
        || manifest.recovery_status != "unverified"
        || manifest.ecu_checksum_status != "not-checked"
        || manifest.restore_supported
    {
        return Err(BackupError::InvalidManifest("stock/recovery must remain unverified, ECU checksum not-checked, and restoreSupported false"));
    }
    manifest.context.validate()?;
    // Reject an oversized region collection before cloning caller-controlled
    // names, including for direct library callers outside the CLI byte limit.
    if !(1..=MAX_REGIONS).contains(&manifest.regions.len()) {
        return Err(BackupError::InvalidRegions("declare 1 to 32 regions"));
    }
    let regions: Vec<_> = manifest
        .regions
        .iter()
        .map(|region| MemoryRegion {
            name: region.name.clone(),
            start_address: region.start_address,
            length: region.length,
        })
        .collect();
    let expected = validate_regions(&regions)?;
    if expected != manifest.size_bytes as usize {
        return Err(BackupError::InvalidManifest(
            "sizeBytes does not equal the declared region lengths",
        ));
    }
    if !valid_hash(&manifest.sha256) {
        return Err(BackupError::InvalidManifest(
            "image sha256 must contain exactly 64 hexadecimal characters",
        ));
    }
    let mut offset = 0u32;
    for region in &manifest.regions {
        if region.file_offset != offset {
            return Err(BackupError::InvalidManifest(
                "region fileOffset values must be contiguous in declared order, beginning at zero",
            ));
        }
        if !valid_hash(&region.sha256) {
            return Err(BackupError::InvalidManifest(
                "region sha256 must contain exactly 64 hexadecimal characters",
            ));
        }
        offset += region.length;
    }
    if manifest.content_warnings.len() > 1 {
        return Err(BackupError::InvalidManifest(
            "whole-image all-00 and all-ff warnings cannot coexist or be duplicated",
        ));
    }
    Ok(())
}

fn validate_image_size(bytes: &[u8], allow_empty: bool) -> Result<(), BackupError> {
    if bytes.len() > MAX_BACKUP_BYTES {
        return Err(BackupError::ImageTooLarge);
    }
    if bytes.is_empty() && !allow_empty {
        return Err(BackupError::EmptyImage);
    }
    Ok(())
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn content_warnings(bytes: &[u8]) -> Vec<ContentWarning> {
    if bytes.is_empty() {
        return Vec::new();
    }
    if bytes.iter().all(|byte| *byte == 0) {
        vec![ContentWarning::All00]
    } else if bytes.iter().all(|byte| *byte == 0xFF) {
        vec![ContentWarning::AllFf]
    } else {
        Vec::new()
    }
}

fn valid_text(value: &str, limit: usize) -> bool {
    value.encode_utf16().count() <= limit
        && value.chars().any(|character| {
            !matches!(character,
            '\u{0009}'..='\u{000D}' | '\u{0020}' | '\u{00A0}' | '\u{1680}' |
            '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' |
            '\u{205F}' | '\u{3000}' | '\u{FEFF}')
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context() -> CaptureContext {
        CaptureContext {
            vehicle_label: "Unverified vehicle".into(),
            controller_label: "Caller-declared controller".into(),
            adapter_label: "No hardware used".into(),
            acquisition_tool: "WRAITH fixture".into(),
            captured_at_unix_ms: 1_700_000_000_000,
            source: CaptureSource::ScriptedFixture,
        }
    }

    fn region(name: &str, start_address: u32, length: u32) -> MemoryRegion {
        MemoryRegion {
            name: name.into(),
            start_address,
            length,
        }
    }

    fn small_manifest() -> BackupManifest {
        create_manifest(context(), vec![region("example", 0x1000, 3)], b"abc").unwrap()
    }

    #[test]
    fn known_hash_and_repeated_verification_never_establish_authenticity_or_recovery() {
        let manifest = small_manifest();
        assert_eq!(
            manifest.sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(manifest.regions[0].sha256, manifest.sha256);
        for _ in 0..2 {
            let report = verify(&manifest, b"abc").unwrap();
            assert!(report.matches && report.size_matches && report.sha256_matches);
            assert!(!report.identity_verified && !report.restore_supported);
            assert_eq!(report.stock_status, "unverified");
            assert_eq!(report.recovery_status, "unverified");
            assert_eq!(report.ecu_checksum_status, "not-checked");
        }
    }

    #[test]
    fn corruption_truncation_and_extra_data_are_reported_with_actual_hashes() {
        let manifest = create_manifest(
            context(),
            vec![region("first", 0, 2), region("second", 100, 2)],
            b"abcd",
        )
        .unwrap();
        let corrupt = verify(&manifest, b"abXd").unwrap();
        assert!(!corrupt.matches && corrupt.size_matches && !corrupt.sha256_matches);
        assert_eq!(corrupt.mismatched_regions, ["second"]);
        assert_eq!(corrupt.actual_sha256, hash(b"abXd"));
        let truncated = verify(&manifest, b"ab").unwrap();
        assert_eq!(truncated.actual_size_bytes, 2);
        assert_eq!(truncated.mismatched_regions, ["second"]);
        let empty = verify(&manifest, &[]).unwrap();
        assert!(!empty.matches);
        assert_eq!(empty.mismatched_regions, ["first", "second"]);
        let extended = verify(&manifest, b"abcde").unwrap();
        assert!(!extended.matches && !extended.size_matches);
        assert!(extended.mismatched_regions.is_empty());
    }

    #[test]
    fn region_and_file_layout_tampering_is_rejected_but_addresses_are_not_authenticated() {
        let manifest = create_manifest(
            context(),
            vec![region("first", 0x1000, 2), region("second", 0x2000, 2)],
            b"abcd",
        )
        .unwrap();
        let mut reordered = manifest.clone();
        reordered.regions.swap(0, 1);
        assert!(verify(&reordered, b"abcd").is_err());
        let mut overlap = manifest.clone();
        overlap.regions[1].start_address = 0x1001;
        assert!(verify(&overlap, b"abcd").is_err());
        let mut offset = manifest.clone();
        offset.regions[1].file_offset = 1;
        assert!(matches!(
            verify(&offset, b"abcd"),
            Err(BackupError::InvalidManifest(_))
        ));
        let mut moved = manifest;
        moved.regions[1].start_address = 0x3000;
        let report = verify(&moved, b"abcd").unwrap();
        assert!(report.matches);
        assert!(!report.identity_verified && !report.restore_supported);
    }

    #[test]
    fn unsupported_manifest_claims_and_invalid_hash_syntax_are_rejected() {
        for field in 0..8 {
            let mut manifest = small_manifest();
            match field {
                0 => manifest.schema_version = 2,
                1 => manifest.artifact_type = "executable-flash-plan".into(),
                2 => manifest.stock_status = "verified".into(),
                3 => manifest.recovery_status = "verified".into(),
                4 => manifest.ecu_checksum_status = "valid".into(),
                5 => manifest.restore_supported = true,
                6 => manifest.sha256 = "z".repeat(64),
                _ => manifest.regions[0].sha256.pop().map(|_| ()).unwrap(),
            }
            assert!(verify(&manifest, b"abc").is_err());
        }
        let mut wrong_region_hash = small_manifest();
        wrong_region_hash.regions[0].sha256 = "0".repeat(64);
        let report = verify(&wrong_region_hash, b"abc").unwrap();
        assert!(!report.matches && report.sha256_matches);
        assert_eq!(report.mismatched_regions, ["example"]);
    }

    #[test]
    fn layout_and_image_bounds_are_checked_without_address_overflow() {
        for invalid in [
            vec![],
            vec![region("empty", 0, 0)],
            vec![region("overflow", u32::MAX - 3, 5)],
            vec![region("too-large", 0, MAX_BACKUP_BYTES as u32 + 1)],
            vec![region("same", 0, 1), region("same", 1, 1)],
            (0..33)
                .map(|index| region(&format!("r{index}"), index, 1))
                .collect(),
        ] {
            assert!(DumpAssembler::new(invalid, 16).is_err());
        }
        let last =
            create_manifest(context(), vec![region("last-address", u32::MAX, 1)], &[1]).unwrap();
        assert!(verify(&last, &[1]).unwrap().matches);
        assert!(matches!(
            create_manifest(context(), vec![region("one", 0, 1)], &[]),
            Err(BackupError::EmptyImage)
        ));
        assert!(matches!(
            create_manifest(context(), vec![region("one", 0, 1)], &[1, 2]),
            Err(BackupError::SizeMismatch { .. })
        ));
        assert!(matches!(
            verify(&last, &vec![0; MAX_BACKUP_BYTES + 1]),
            Err(BackupError::ImageTooLarge)
        ));
    }

    #[test]
    fn exact_order_assembly_does_not_cross_regions_and_rejects_chunks_atomically() {
        let regions = vec![region("first", 0x1000, 20), region("second", 0x2000, 19)];
        let mut assembler = DumpAssembler::new(regions, 16).unwrap();
        let initial = ReadRequest {
            address: 0x1000,
            length: 16,
        };
        assert_eq!(assembler.next_request(), Some(initial));
        assert!(assembler.push_chunk(0x2000, &[3; 16]).is_err());
        assert!(assembler.push_chunk(0x1000, &[3; 15]).is_err());
        assert!(assembler.push_chunk(0x1000, &[3; 17]).is_err());
        assert_eq!(assembler.next_request(), Some(initial));
        assembler.push_chunk(0x1000, &[1; 16]).unwrap();
        let tail = ReadRequest {
            address: 0x1010,
            length: 4,
        };
        assert_eq!(assembler.next_request(), Some(tail));
        assert!(assembler.push_chunk(0x1000, &[1; 16]).is_err());
        assert_eq!(assembler.next_request(), Some(tail));
        assembler.push_chunk(0x1010, &[2; 4]).unwrap();
        assert_eq!(
            assembler.next_request(),
            Some(ReadRequest {
                address: 0x2000,
                length: 16
            })
        );
        assembler.push_chunk(0x2000, &[3; 16]).unwrap();
        assembler.push_chunk(0x2010, &[4; 3]).unwrap();
        assert_eq!(assembler.next_request(), None);
        assert_eq!(
            assembler.push_chunk(0x2010, &[4; 3]),
            Err(BackupError::AlreadyComplete)
        );
        let image = assembler.finish(context()).unwrap();
        assert_eq!(
            image.bytes,
            [vec![1; 16], vec![2; 4], vec![3; 16], vec![4; 3]].concat()
        );
        assert_eq!(image.manifest.regions[1].file_offset, 20);
        assert!(verify(&image.manifest, &image.bytes).unwrap().matches);
    }

    #[test]
    fn incomplete_capture_and_invalid_block_sizes_are_rejected() {
        for block_size in [0, 15, MAX_BLOCK_SIZE + 1, usize::MAX] {
            assert!(matches!(
                DumpAssembler::new(vec![region("sample", 0, 20)], block_size),
                Err(BackupError::InvalidBlockSize)
            ));
        }
        let mut assembler = DumpAssembler::new(vec![region("sample", 0, 20)], 16).unwrap();
        assembler.push_chunk(0, &[1; 16]).unwrap();
        assert!(matches!(
            assembler.finish(context()),
            Err(BackupError::Incomplete {
                expected: 20,
                actual: 16
            })
        ));
        let mut last =
            DumpAssembler::new(vec![region("last", u32::MAX, 1)], MAX_BLOCK_SIZE).unwrap();
        assert_eq!(
            last.next_request(),
            Some(ReadRequest {
                address: u32::MAX,
                length: 1
            })
        );
        last.push_chunk(u32::MAX, &[0xA5]).unwrap();
        assert!(last.finish(context()).is_ok());
    }

    #[test]
    fn shared_assembly_wrapper_enforces_the_same_exact_coverage_contract() {
        let regions = vec![region("example", 0x1000, 3)];
        let chunk = BackupChunk {
            address: 0x1000,
            bytes: b"abc".to_vec(),
        };
        let image = assemble(context(), regions.clone(), 16, vec![chunk.clone()]).unwrap();
        assert_eq!(image.manifest, small_manifest());
        assert_eq!(image.bytes, b"abc");
        assert!(matches!(
            assemble(context(), regions.clone(), 16, vec![]),
            Err(BackupError::Incomplete { .. })
        ));
        assert_eq!(
            assemble(context(), regions, 16, vec![chunk.clone(), chunk]),
            Err(BackupError::AlreadyComplete)
        );
    }

    #[test]
    fn whole_image_warnings_are_recomputed_and_do_not_imply_invalid_or_stock_data() {
        for (byte, warning) in [(0, ContentWarning::All00), (0xFF, ContentWarning::AllFf)] {
            let manifest =
                create_manifest(context(), vec![region("sample", 0, 3)], &[byte; 3]).unwrap();
            assert_eq!(manifest.content_warnings, [warning]);
            let mut caller_changed_warning = manifest.clone();
            caller_changed_warning.content_warnings.clear();
            let report = verify(&caller_changed_warning, &[byte; 3]).unwrap();
            assert!(report.matches);
            assert_eq!(report.content_warnings, [warning]);
            assert_eq!(report.stock_status, "unverified");
            let mut contradictory = manifest;
            contradictory.content_warnings = vec![ContentWarning::All00, ContentWarning::AllFf];
            assert!(verify(&contradictory, &[byte; 3]).is_err());
        }
    }

    #[test]
    fn context_and_strict_serialization_preserve_caller_assertion_boundaries() {
        let mut input = context();
        input.vehicle_label = "🚘".repeat(128);
        input.validate().unwrap();
        input.vehicle_label.push('x');
        assert!(input.validate().is_err());
        input = context();
        input.adapter_label = "\u{FEFF}".into();
        assert!(input.validate().is_err());
        input = context();
        input.captured_at_unix_ms = MAX_SAFE_TIMESTAMP + 1;
        assert!(input.validate().is_err());
        let manifest = small_manifest();
        let mut value = serde_json::to_value(&manifest).unwrap();
        assert_eq!(value["context"]["source"], "scripted-fixture");
        assert_eq!(value["artifactType"], MANIFEST_ARTIFACT_TYPE);
        value["flashCommand"] = serde_json::json!("forbidden");
        assert!(serde_json::from_value::<BackupManifest>(value).is_err());
        let encoded = serde_json::to_vec(&manifest).unwrap();
        let decoded: BackupManifest = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(manifest, decoded);
    }
}
