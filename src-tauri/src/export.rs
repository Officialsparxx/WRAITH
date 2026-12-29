//! A narrow save capability. The webview can supply a typed document, never
//! a path, extension, filename or overwrite instruction.
use serde::Deserialize;
use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Seek, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use wraith_core::project::Project;
use wraith_obd::{logging::SessionLog, review};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Project,
    Adapter,
    Discovery,
    Emissions,
    Log,
    Stream,
    Partial,
}

impl Kind {
    fn validate(self, text: &str) -> Result<(&'static str, &'static str), String> {
        match self {
            Self::Project => {
                Project::from_json(text.as_bytes()).map_err(|e| e.to_string())?;
                Ok(("project", "wraith.json"))
            }
            Self::Adapter => {
                if text.len() > 16 * 1024 || !text.trim_start().starts_with('{') {
                    return Err("Expected an adapter check up to 16 KiB".into());
                }
                let report: wraith_obd::elm::AdapterCheck =
                    serde_json::from_str(text).map_err(|e| e.to_string())?;
                if !report.consistent() || report.port == "offline-replay" {
                    return Err("Invalid adapter check".into());
                }
                Ok(("adapter-check", "json"))
            }
            Self::Discovery => {
                wraith_obd::discovery::validate_export(text)?;
                Ok(("discovery", "json"))
            }
            Self::Emissions => {
                let status = wraith_obd::status::parse(text)?;
                Ok((
                    if status.provenance == "scripted-replay" {
                        "scripted-replay-status"
                    } else {
                        "vehicle-diagnostic-status"
                    },
                    "json",
                ))
            }
            Self::Partial => {
                review::validate_interrupted_stream(text).map_err(|e| e.to_string())?;
                Ok(("interrupted", "partial.ndjson"))
            }
            Self::Log | Self::Stream => {
                if text.len() > review::MAX_LOG_BYTES {
                    return Err("Diagnostic log exceeds 12 MiB".into());
                }
                let (log, extension) = if matches!(self, Self::Log) {
                    let log: SessionLog = serde_json::from_str(text).map_err(|e| e.to_string())?;
                    (log, "json")
                } else {
                    (
                        review::parse_stream(text).map_err(|e| e.to_string())?,
                        "ndjson",
                    )
                };
                review::review(&log).map_err(|e| e.to_string())?;
                let prefix = if log.header.provenance == "scripted-replay" {
                    "scripted-replay"
                } else {
                    "vehicle-diagnostic"
                };
                Ok((prefix, extension))
            }
        }
    }
}

fn save(root: &Path, kind: Kind, text: &str, time_ms: u128) -> Result<String, String> {
    let (prefix, extension) = kind.validate(text)?;
    if !root.is_absolute() || !root.is_dir() {
        return Err("The configured export folder must be an existing absolute directory".into());
    }
    let dir = root.join("WRAITH");
    match fs::create_dir(&dir) {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(format!("Cannot create WRAITH export folder: {e}")),
        Ok(()) => {}
    }
    let expected = root
        .canonicalize()
        .map_err(|e| e.to_string())?
        .join("WRAITH");
    if !dir.is_dir() || dir.canonicalize().map_err(|e| e.to_string())? != expected {
        return Err("WRAITH export folder must be a local subfolder, not a link or file".into());
    }

    for n in 0..100 {
        let suffix = if n == 0 {
            String::new()
        } else {
            format!("-{n}")
        };
        let path = dir.join(format!("wraith-{prefix}-{time_ms}{suffix}.{extension}"));
        let mut file = match OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Cannot create export in {}: {e}", dir.display())),
        };
        let result = (|| -> io::Result<()> {
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            file.rewind()?;
            let mut check = Vec::with_capacity(text.len());
            file.take(text.len() as u64 + 1).read_to_end(&mut check)?;
            if check != text.as_bytes() {
                return Err(io::Error::other("Read-back failed"));
            }
            Ok(())
        })();
        // Never unlink by name on a failed write. A path may have been
        // replaced while the original handle was open.
        result.map_err(|e| format!("Save failed. {} may be incomplete. {e}", path.display()))?;
        return Ok(path.to_string_lossy().into_owned());
    }
    Err("Too many exports share this timestamp. Try again.".into())
}

#[tauri::command]
pub async fn save_artifact(
    app: tauri::AppHandle,
    kind: Kind,
    text: String,
) -> Result<String, String> {
    // The user may choose a private destination at launch. The UI cannot
    // set or change this environment variable through IPC.
    let root = match std::env::var_os("WRAITH_EXPORT_DIR") {
        Some(folder) => PathBuf::from(folder),
        None => app.path().download_dir().map_err(|e| e.to_string())?,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?;
        save(&root, kind, &text, now.as_millis())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use wraith_obd::replay::ReplayRequest;

    #[test]
    fn saves_only_checked_evidence_and_distinguishes_examples() {
        let ids = wraith_obd::replay::IdDemo::VpwId
            .run(&AtomicBool::new(false))
            .unwrap();
        let status = wraith_obd::replay::StatusDemo::VpwCodes
            .run(&AtomicBool::new(false))
            .unwrap();
        let text = serde_json::to_string(&status).unwrap();
        assert_eq!(
            Kind::Emissions.validate(&text).unwrap().0,
            "scripted-replay-status"
        );
        let adapter = serde_json::json!({
            "port":"COM_TEST","baudRate":38400,"resetBanner":"TEST ELM","adapterIdentity":"TEST ELM",
            "vehicleQueriesSent":0,"hardwareVerified":false,"notes":[]
        });
        assert!(Kind::Adapter.validate(&adapter.to_string()).is_ok());
        let mut file = serde_json::json!({"schemaVersion":2,"artifactType":"wraith-discovery",
            "discovery":ids.connection,"adapter":adapter,"calibration":ids,"emissions":status});
        assert!(Kind::Discovery.validate(&file.to_string()).is_err());
        for field in ["discovery", "calibration", "emissions"] {
            let mut info = file["discovery"].clone();
            info["port"] = serde_json::json!("COM_TEST");
            info["adapterIdentity"] = serde_json::json!("TEST ELM");
            if field == "discovery" {
                file[field] = info;
            } else {
                file[field]["connection"] = info;
                file[field]["provenance"] = serde_json::json!("vehicle-diagnostic");
                file[field]["notes"].as_array_mut().unwrap().remove(0);
            }
        }
        // This remains a synthetic fixture. Matching fields cannot prove authenticity.
        assert!(Kind::Discovery.validate(&file.to_string()).is_ok());
        file["adapter"]["vehicleQueriesSent"] = serde_json::json!(1);
        assert!(Kind::Discovery.validate(&file.to_string()).is_err());
        assert!(Kind::Adapter
            .validate(&file["adapter"].to_string())
            .is_err());
    }

    #[test]
    fn typed_saves_keep_prior_files_and_reject_wrong_formats() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("wraith-export-{}-{stamp}", std::process::id()));
        fs::create_dir(&root).unwrap();
        for kind in [
            Kind::Log,
            Kind::Project,
            Kind::Partial,
            Kind::Stream,
            Kind::Adapter,
            Kind::Discovery,
            Kind::Emissions,
        ] {
            assert!(save(&root, kind, r#"{"path":"other"}"#, 1).is_err());
        }
        assert!(!root.join("WRAITH").exists());
        let req: ReplayRequest = serde_json::from_str("{}").unwrap();
        let replay = req.collect(&AtomicBool::new(false)).unwrap();
        let text = serde_json::to_string(&replay).unwrap();
        assert!(Kind::Stream.validate(&text).is_err());
        assert!(Kind::Partial.validate(&text).is_err());
        let a = save(&root, Kind::Log, &text, 42).unwrap();
        let b = save(&root, Kind::Log, &format!("{text}\n"), 42).unwrap();
        assert_ne!(a, b);
        assert_eq!(fs::read_to_string(&a).unwrap(), text);
        assert_eq!(fs::read_to_string(&b).unwrap(), format!("{text}\n"));
        fs::remove_file(a).unwrap();
        fs::remove_file(b).unwrap();
        fs::remove_dir(root.join("WRAITH")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
