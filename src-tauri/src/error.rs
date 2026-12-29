//! Structured rejections for the diagnostic and backup commands, with the same
//! `{code, message, details?}` shape as the CLI error object. Codes are stable;
//! messages are for people. The older commands (`list_adapters`,
//! `inspect_firmware`, `validate_project`, `get_session_plan`) still reject with
//! plain strings because the current GUI renders those directly.

use serde::Serialize;
use serde_json::Value;
use wraith_core::backup::BackupError;
use wraith_obd::{elm::ObdError, logging::LogError};

#[derive(Debug, Serialize)]
pub struct NativeError {
    pub code: &'static str,
    pub message: String,
    /// Machine-readable context, e.g. `responders` for `ambiguous_ecu`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl NativeError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }

    /// A blocking worker that could not be joined, or a poisoned lock.
    pub fn internal(error: impl std::fmt::Display) -> Self {
        Self::new("internal_error", error.to_string())
    }
}

impl From<ObdError> for NativeError {
    fn from(error: ObdError) -> Self {
        Self {
            code: error.code(),
            message: error.to_string(),
            details: error.details(),
        }
    }
}

impl From<LogError> for NativeError {
    fn from(error: LogError) -> Self {
        Self::new(error.code(), error.to_string())
    }
}

impl From<BackupError> for NativeError {
    fn from(error: BackupError) -> Self {
        Self::new(error.code(), error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejections_keep_stable_codes_and_list_ambiguous_responders() {
        let ambiguous = ObdError::MultipleEcus(vec!["7E8".into(), "7E9".into()]);
        let message = ambiguous.to_string();
        assert_eq!(
            serde_json::to_value(NativeError::from(ambiguous)).unwrap(),
            json!({
                "code": "ambiguous_ecu",
                "message": message,
                "details": { "responders": ["7E8", "7E9"] }
            })
        );
        let unsupported =
            serde_json::to_value(NativeError::from(LogError::NoSupportedPids)).unwrap();
        assert_eq!(unsupported["code"], "no_supported_pids");
        assert!(unsupported.get("details").is_none());
        assert_eq!(
            NativeError::from(BackupError::EmptyImage).code,
            "empty_backup_image"
        );
        assert_eq!(
            NativeError::internal("worker panicked").code,
            "internal_error"
        );
    }
}
