//! Offline discovery review. A saved file must never become a live selection.
//! Consistency checks do not establish the origin, age or authenticity of data.
use crate::{
    calibration::CalibrationInfo,
    elm::{AdapterCheck, ConnectionInfo},
    logging::{named_fields, required_nullable},
    pid,
    protocol::Protocol,
    status::{self, EmissionStatus},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const MAX_DISCOVERY_BYTES: usize = 128 * 1024;
const INVALID: &str = "Invalid discovery report. Check the format, adapter, ECU and saved replies.";

// Reject positional arrays and missing keys, including in optional records.
fn nullable_record<'de, D, T>(input: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    #[derive(Deserialize)]
    #[serde(bound(deserialize = "T: Deserialize<'de>"))]
    struct Record<T>(#[serde(deserialize_with = "named_fields")] T);
    Option::<Record<T>>::deserialize(input).map(|record| record.map(|r| r.0))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Export {
    schema_version: u32,
    artifact_type: String,
    #[serde(deserialize_with = "nullable_record")]
    adapter: Option<AdapterCheck>,
    #[serde(deserialize_with = "named_fields")]
    discovery: ConnectionInfo,
    #[serde(deserialize_with = "nullable_record")]
    calibration: Option<CalibrationInfo>,
    #[serde(deserialize_with = "nullable_record")]
    emissions: Option<EmissionStatus>,
}

// Direct CLI probe output has no optional evidence attached.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProbeReply {
    protocol_version: u32,
    #[serde(deserialize_with = "required_nullable")]
    id: Option<String>,
    ok: bool,
    #[serde(deserialize_with = "named_fields")]
    result: ConnectionInfo,
}

/// Local view includes source addresses and rechecked IDs for the owner.
/// Never return arbitrary file notes or a connection object to the UI.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub summary: Value,
    pub selected_source: String,
    pub responders: Vec<String>,
    pub calibration_ids: Vec<String>,
    pub emissions: Option<EmissionStatus>,
}

pub fn parse(text: &str) -> Result<Review, &'static str> {
    if text.len() > MAX_DISCOVERY_BYTES {
        return Err("Discovery report exceeds 128 KiB");
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(text).trim_start();
    if !text.starts_with('{') {
        return Err(INVALID);
    }
    let export = if let Ok(file) = serde_json::from_str::<Export>(text) {
        if file.artifact_type != "wraith-discovery" || !matches!(file.schema_version, 1 | 2) {
            return Err(INVALID);
        }
        file
    } else {
        let discovery = match serde_json::from_str::<ProbeReply>(text) {
            Ok(reply) => {
                if !reply.ok
                    || reply.protocol_version != 1
                    || reply.id.is_some_and(|s| s.encode_utf16().count() > 128)
                {
                    return Err(INVALID);
                }
                reply.result
            }
            Err(_) => serde_json::from_str(text).map_err(|_| INVALID)?,
        };
        Export {
            schema_version: 1,
            artifact_type: "wraith-discovery".into(),
            discovery,
            adapter: None,
            emissions: None,
            calibration: None,
        }
    };
    review(export)
}

/// Saving is deliberately narrower than offline import. The desktop exports
/// only the current format plus a checked adapter from the same selection.
pub fn validate_export(text: &str) -> Result<(), &'static str> {
    if text.len() > MAX_DISCOVERY_BYTES || !text.trim_start().starts_with('{') {
        return Err(INVALID);
    }
    let input: Export = serde_json::from_str(text).map_err(|_| INVALID)?;
    if input.schema_version != 2
        || input.artifact_type != "wraith-discovery"
        || input.adapter.is_none()
        || input.discovery.port == "offline-replay"
    {
        return Err(INVALID);
    }
    review(input).map(|_| ())
}

fn review(input: Export) -> Result<Review, &'static str> {
    let info = input.discovery;
    let has_bitmaps = !info.raw_support_payloads.is_empty();
    if !info.consistent() || (input.schema_version == 2 && !has_bitmaps) {
        return Err(INVALID);
    }
    let scripted = info.port == "offline-replay";
    let provenance = if scripted {
        "scripted-replay"
    } else {
        "vehicle-diagnostic"
    };
    if let Some(adapter) = &input.adapter {
        if adapter.port != info.port
            || adapter.baud_rate != info.baud_rate
            || adapter.adapter_identity != info.adapter_identity
            || !adapter.consistent()
        {
            return Err("Adapter check and discovery do not agree.");
        }
    }

    let mut ids = Vec::new();
    let mut id_check = json!("not-included");
    if let Some(calibration) = input.calibration {
        if info.protocol != Protocol::J1850Vpw
            || calibration.connection != info
            || calibration.schema_version != 1
            || calibration.provenance != provenance
            || calibration.firmware_read_supported
            || calibration.controller_identified
        {
            return Err("Calibration evidence does not match the selected VPW source.");
        }
        if input.schema_version == 1 && !has_bitmaps && calibration.raw_responses.is_empty() {
            // Never display or count an ID whose response groups were not recorded.
            id_check = json!("legacy-unchecked");
        } else if calibration.matches_responses(scripted) {
            id_check = json!(calibration.status);
            ids = calibration.calibration_ids;
        } else {
            return Err("Calibration data does not match the saved Mode 09 replies.");
        }
    }
    let emissions = input.emissions.map(status::validate).transpose()?;
    if emissions
        .as_ref()
        .is_some_and(|s| s.connection != info || s.provenance != provenance)
    {
        return Err("Emissions evidence does not match the selected source.");
    }
    let available: Vec<_> = pid::catalog()
        .into_iter()
        .filter(|p| p.unit != "bitmap" && info.supported_pids.contains(&p.pid))
        .map(|p| p.pid)
        .collect();
    // The assistant and command-line summary only receive closed vocabulary,
    // numbers and booleans. Omit any adapter strings, source IDs, calibration
    // IDs, codes, local timestamps, paths, raw payloads and free-form notes.
    let summary = json!({
        "schemaVersion":1, "provenance":provenance, "protocol":info.protocol,
        "adapterCheckIncluded":input.adapter.is_some(), "responderCount":info.responders.len(),
        "supportPayloadsChecked":has_bitmaps, "supportedPids":info.supported_pids,
        "availableMeasurementPids":available, "emissionStatusSupported":info.supported_pids.contains(&1),
        "emissionsIncluded":emissions.is_some(), "calibrationCheck":id_check, "calibrationIdCount":ids.len(),
        "identityVerified":false, "firmwareReadSupported":false, "tuningValidated":false,
        "liveConnection":false,
    });
    Ok(Review {
        summary,
        selected_source: info.ecu_source,
        responders: info.responders,
        calibration_ids: ids,
        emissions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replay::{IdDemo, StatusDemo};
    use std::sync::atomic::AtomicBool;

    fn fixture() -> Value {
        let flag = AtomicBool::new(false);
        let ids = IdDemo::VpwId.run(&flag).unwrap();
        let status = StatusDemo::VpwCodes.run(&flag).unwrap();
        assert_eq!(ids.connection, status.connection);
        json!({
            "schemaVersion":2,"artifactType":"wraith-discovery",
            "adapter":null,"discovery":ids.connection,"calibration":ids,"emissions":status
        })
    }

    #[test]
    fn checks_all_saved_evidence_and_exposes_only_a_compact_summary() {
        let file = fixture();
        let result = parse(&file.to_string()).unwrap();
        assert_eq!(result.calibration_ids, ["WRAITH-DEMO-0001"]);
        assert_eq!(result.emissions.unwrap().confirmed_count, 2);
        assert_eq!(result.summary["calibrationCheck"], "reported");
        assert_eq!(result.summary["supportPayloadsChecked"], true);
        assert_eq!(
            result.summary["availableMeasurementPids"]
                .as_array()
                .unwrap()
                .len(),
            11
        );
        assert_eq!(result.summary["identityVerified"], false);
        for private in [
            "offline-replay",
            "ELM327",
            "WRAITH-DEMO",
            "P0133",
            "notes",
            "raw",
            "ecuSource",
        ] {
            assert!(!result.summary.to_string().contains(private));
        }
        for scenario in [IdDemo::VpwSilent, IdDemo::VpwUnadvertised] {
            let mut f = file.clone();
            f["calibration"] = json!(scenario.run(&AtomicBool::new(false)).unwrap());
            assert!(parse(&f.to_string()).unwrap().calibration_ids.is_empty());
        }
    }

    #[test]
    fn rejects_mixed_modules_forged_interpretations_missing_bytes_and_unknown_fields() {
        let file = fixture();
        for (pointer, value) in [
            ("/schemaVersion", json!(3)),
            ("/artifactType", json!("unknown")),
            ("/calibration/controllerIdentified", json!(true)),
            ("/calibration/provenance", json!("vehicle-diagnostic")),
            ("/emissions/connection/port", json!("OTHER")),
            ("/emissions/confirmedCount", json!(0)),
            ("/discovery/ecuSource", json!("18")),
            ("/discovery/supportedPids", json!([1])),
            ("/calibration/calibrationIds/0", json!("invented")),
            ("/calibration/rawResponses/2/1/2", json!(1)),
            ("/calibration/rawResponses/1/0", json!([])),
            ("/calibration/rawResponses/0/0", json!([73])),
            ("/calibration/rawResponses/2/0", json!([73, 4])),
            ("/calibration/rawResponses/2", json!([])),
            ("/calibration/rawResponses", json!([])),
            ("/calibration", json!([])),
            ("/adapter", json!([])),
        ] {
            let mut changed = file.clone();
            *changed.pointer_mut(pointer).unwrap() = value;
            assert!(parse(&changed.to_string()).is_err(), "{pointer}");
        }
        let duplicate = file.to_string().replacen('{', "{\"schemaVersion\":2,", 1);
        assert!(parse(&duplicate).is_err());
        assert!(parse(&" ".repeat(MAX_DISCOVERY_BYTES + 1)).is_err());
        let mut missing = file.clone();
        missing.as_object_mut().unwrap().remove("emissions");
        assert!(parse(&missing.to_string()).is_err());
        let mut other = file.clone();
        other["adapter"] = json!({"port":"OTHER","baudRate":38400,"resetBanner":"TEST",
            "adapterIdentity":"TEST","vehicleQueriesSent":0,"hardwareVerified":false,"notes":[]});
        assert!(parse(&other.to_string()).is_err());
    }

    #[test]
    fn probe_and_legacy_files_never_establish_verified_identity() {
        let mut old = fixture();
        let reply = json!({"protocolVersion":1, "id":null, "ok":true, "result":old["discovery"]});
        assert!(parse(&format!("\u{feff}{}", reply)).is_ok());
        assert!(parse(&reply.to_string().replace("\"ok\":true", "\"ok\":false")).is_err());
        for path in [
            "/discovery",
            "/calibration/connection",
            "/emissions/connection",
        ] {
            old.pointer_mut(path)
                .unwrap()
                .as_object_mut()
                .unwrap()
                .remove("rawSupportPayloads");
        }
        old["calibration"]
            .as_object_mut()
            .unwrap()
            .remove("rawResponses");
        assert!(parse(&old.to_string()).is_err());
        old["schemaVersion"] = json!(1);
        let review = parse(&old.to_string()).unwrap();
        assert!(review.calibration_ids.is_empty());
        assert_eq!(review.summary["supportPayloadsChecked"], false);
        assert_eq!(review.summary["calibrationCheck"], "legacy-unchecked");
        assert!(parse(&old["discovery"].to_string()).is_ok());
    }

    #[test]
    fn rechecks_paged_support_in_order_and_never_accepts_a_truncated_page() {
        let mut info = fixture()["discovery"].take();
        info["supportedPids"] = json!([1, 32, 64, 66]);
        info["rawSupportPayloads"] = json!([
            [65, 0, 128, 0, 0, 1],
            [65, 32, 0, 0, 0, 1],
            [65, 64, 64, 0, 0, 0]
        ]);
        let valid = info.to_string();
        assert!(parse(&valid).is_ok());
        for invalid in [
            json!([]),
            json!([[65, 0, 128, 0, 0, 1]]),
            json!([[65, 0, 128, 0, 0, 1], [65, 64, 64, 0, 0, 0]]),
            json!([
                [65, 0, 128, 0, 0, 1],
                [65, 32, 0, 0, 0, 1],
                [65, 64, 64, 0, 0, 0],
                [65, 64, 64, 0, 0, 0]
            ]),
            json!([[65, 0, 128]]),
        ] {
            info["rawSupportPayloads"] = invalid;
            assert!(parse(&info.to_string()).is_err());
        }
    }
}
