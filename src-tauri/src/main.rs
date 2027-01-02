#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![forbid(unsafe_code)]

use tauri::Manager;
use wraith_core::{capability, firmware, project::Project, session};
mod backup;
mod error;
mod export;
mod image;
mod obd;
mod obd_trace;
mod pid00;

/// Enumerates operating-system ports without opening them or sending bytes.
/// A listed port is not evidence that its device supports OBD-II or flashing.
#[tauri::command]
async fn list_adapters() -> Result<Vec<wraith_adapters::AdapterPort>, String> {
    tauri::async_runtime::spawn_blocking(wraith_adapters::list)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn inspect_firmware(
    name: String,
    bytes: Vec<u8>,
) -> Result<firmware::FirmwareInspection, String> {
    tauri::async_runtime::spawn_blocking(move || {
        firmware::inspect(name, &bytes).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn validate_project(text: String) -> Result<wraith_core::project::ValidationSummary, String> {
    // The caller sends the original UTF-8 document. Deserializing into a
    // JSON value first would silently collapse repeated field names.
    Project::from_json(text.as_bytes())
        .and_then(|project| project.validate())
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn review_proposal(
    project: Project,
    text: String,
) -> Result<wraith_core::proposal::Proposal, String> {
    wraith_core::proposal::Proposal::parse(&text)
        .and_then(|proposal| proposal.review(project))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_capabilities() -> capability::Capabilities {
    capability::current()
}

/// Suggest the bundled CLI for an MCP client configuration. No caller-supplied
/// path is accepted and nothing is executed.
#[tauri::command]
fn cli_location() -> Option<String> {
    let cli = std::env::current_exe()
        .ok()?
        .with_file_name(format!("wraith{}", std::env::consts::EXE_SUFFIX));
    if !cli.is_file() {
        return None;
    }
    cli.to_str().map(str::to_owned)
}

#[tauri::command]
fn get_session_plan(mode: String) -> Result<session::SessionPlan, String> {
    session::plan(&mode).map_err(|error| error.to_string())
}

fn main() {
    let context = tauri::generate_context!();
    let startup = pid00::Startup::read(std::env::args_os().skip(1));
    let review_only = startup.0.is_some();
    let builder = tauri::Builder::default().manage(startup);
    if review_only {
        builder
            .invoke_handler(tauri::generate_handler![pid00::pid00_startup])
            .run(context)
            .expect("Unable to run WRAITH result viewer");
        return;
    }
    builder
        .manage(obd::ObdState::default())
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    // Give the operation time to deliver its terminal record.
                    if window.state::<obd::ObdState>().cancel() {
                        api.prevent_close();
                    }
                }
                tauri::WindowEvent::Destroyed => {
                    window.state::<obd::ObdState>().cancel();
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            pid00::pid00_startup,
            list_adapters,
            inspect_firmware,
            image::image_operation,
            image::load_manifest,
            validate_project,
            export::save_artifact,
            review_proposal,
            get_capabilities,
            cli_location,
            get_session_plan,
            obd::obd_catalog,
            obd::obd_adapter,
            obd::obd_replay,
            obd::obd_replay_stream,
            obd::obd_review,
            obd::obd_review_status,
            obd::obd_review_discovery,
            obd::obd_probe,
            obd::obd_vpw_check,
            obd::obd_vpw_detail,
            obd::obd_link_monitor,
            obd::obd_last_trace,
            obd::obd_trace_preview,
            obd::obd_trace_list,
            obd::obd_trace_clear,
            obd::obd_calibration_ids,
            obd::obd_status,
            obd::obd_replay_status,
            obd::obd_replay_ids,
            obd::obd_read,
            obd::obd_log,
            obd::obd_cancel,
            backup::backup_manifest,
            backup::backup_verify,
            backup::backup_assemble,
            backup::firmware_read_plan
        ])
        .run(context)
        .expect("Unable to run WRAITH desktop application");
}
