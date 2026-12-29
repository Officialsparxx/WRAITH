//! Offline image operations. All inputs are supplied bytes; no file or vehicle I/O.
use crate::error::NativeError;
use wraith_core::backup::{
    self, BackupChunk, BackupImage, BackupManifest, CaptureContext, MemoryRegion,
    VerificationReport,
};

#[tauri::command]
pub async fn backup_manifest(
    context: CaptureContext,
    regions: Vec<MemoryRegion>,
    bytes: Vec<u8>,
) -> Result<BackupManifest, NativeError> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(backup::create_manifest(context, regions, &bytes)?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn backup_verify(
    manifest: BackupManifest,
    bytes: Vec<u8>,
) -> Result<VerificationReport, NativeError> {
    tauri::async_runtime::spawn_blocking(move || Ok(backup::verify(&manifest, &bytes)?))
        .await
        .map_err(NativeError::internal)?
}

#[tauri::command]
pub async fn backup_assemble(
    context: CaptureContext,
    regions: Vec<MemoryRegion>,
    block_size: usize,
    chunks: Vec<BackupChunk>,
) -> Result<BackupImage, NativeError> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(backup::assemble(context, regions, block_size, chunks)?)
    })
    .await
    .map_err(NativeError::internal)?
}

#[tauri::command]
pub fn firmware_read_plan(target: String) -> Result<wraith_core::read_plan::ReadPlan, NativeError> {
    wraith_core::read_plan::plan(&target)
        .map_err(|error| NativeError::new("unsupported_target", error.to_string()))
}
