//! Pass a bounded binary file through Tauri without expanding every byte
//! into a JSON number. The only operation selector lives in the JSON prefix.
use crate::error::NativeError;
use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request};
use wraith_core::{
    backup::{self, BackupManifest, CaptureContext, MemoryRegion, VerificationReport},
    definition,
    firmware::{self, FirmwareInspection, MAX_FIRMWARE_BYTES},
};

const MAX_METADATA: usize = 128 * 1024;
const MAX_PACKET: usize = 4 + MAX_METADATA + 2 * MAX_FIRMWARE_BYTES;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Operation {
    Compare {
        #[serde(rename = "baselineSize")]
        baseline_size: usize,
    },
    Inspect {
        name: String,
    },
    Decode {
        definition: String,
    },
    Manifest {
        #[serde(deserialize_with = "wraith_core::json::named")]
        context: CaptureContext,
        #[serde(deserialize_with = "wraith_core::json::objects")]
        regions: Vec<MemoryRegion>,
    },
    Verify {
        #[serde(deserialize_with = "wraith_core::json::named")]
        manifest: BackupManifest,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum Output {
    Preview(Box<definition::Preview>),
    Inspection(FirmwareInspection),
    Comparison(firmware::Comparison),
    Manifest(BackupManifest),
    Verification(VerificationReport),
}

fn invalid(message: impl Into<String>) -> NativeError {
    NativeError::new("invalid_image_request", message)
}

/// Four little-endian bytes describe the UTF-8 metadata length. Everything
/// after that header is the input image, including leading or trailing zeros.
fn execute(packet: &[u8]) -> Result<Output, NativeError> {
    let (prefix, body) = packet
        .split_first_chunk::<4>()
        .ok_or_else(|| invalid("Missing metadata length"))?;
    let size = u32::from_le_bytes(*prefix) as usize;
    if !(1..=MAX_METADATA).contains(&size) || size > body.len() {
        return Err(invalid("Invalid metadata length"));
    }
    let (metadata, bytes) = body.split_at(size);
    let operation: Operation =
        serde_json::from_slice(metadata).map_err(|e| invalid(e.to_string()))?;
    if bytes.len() > MAX_FIRMWARE_BYTES && !matches!(operation, Operation::Compare { .. }) {
        return Err(invalid("Image exceeds 4 MiB"));
    }
    match operation {
        Operation::Compare { baseline_size } => {
            let (baseline, candidate) = bytes
                .split_at_checked(baseline_size)
                .ok_or_else(|| invalid("Missing baseline bytes"))?;
            firmware::compare(baseline, candidate)
                .map(Output::Comparison)
                .map_err(|e| invalid(e.to_string()))
        }
        Operation::Decode { definition } => {
            let def: definition::TableDefinition = wraith_core::json::parse(definition.as_bytes())
                .map_err(|e| NativeError::new("invalid_table_definition", e.to_string()))?;
            definition::decode(def, bytes)
                .map(|p| Output::Preview(Box::new(p)))
                .map_err(|e| NativeError::new(e.code(), e.to_string()))
        }
        Operation::Inspect { name } => firmware::inspect(name, bytes)
            .map(Output::Inspection)
            .map_err(|e| invalid(e.to_string())),
        Operation::Manifest { context, regions } => Ok(Output::Manifest(backup::create_manifest(
            context, regions, bytes,
        )?)),
        Operation::Verify { manifest } => {
            Ok(Output::Verification(backup::verify(&manifest, bytes)?))
        }
    }
}

#[tauri::command]
pub async fn image_operation(request: Request<'_>) -> Result<Output, NativeError> {
    let InvokeBody::Raw(packet) = request.body() else {
        return Err(invalid("This command requires binary input"));
    };
    if packet.len() > MAX_PACKET {
        return Err(invalid("Image request exceeds size limit"));
    }
    let owned = packet.clone();
    tauri::async_runtime::spawn_blocking(move || execute(&owned))
        .await
        .map_err(NativeError::internal)?
}

#[tauri::command]
pub fn load_manifest(text: String) -> Result<BackupManifest, NativeError> {
    if text.len() > MAX_METADATA {
        return Err(invalid("Manifest exceeds 128 KiB"));
    }
    let manifest: BackupManifest =
        wraith_core::json::parse(text.trim_start_matches('\u{feff}').as_bytes())
            .map_err(|e| NativeError::new("invalid_backup_manifest", e.to_string()))?;
    backup::validate_manifest(&manifest)?;
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn packet(header: serde_json::Value, bytes: &[u8]) -> Vec<u8> {
        let metadata = serde_json::to_vec(&header).unwrap();
        let mut packet = (metadata.len() as u32).to_le_bytes().to_vec();
        packet.extend_from_slice(&metadata);
        packet.extend_from_slice(bytes);
        packet
    }

    #[test]
    fn binary_layout_is_exact_and_metadata_is_measured_in_bytes() {
        let header = json!({"type":"inspect","name":"Rivière.bin"});
        let Output::Inspection(inspect) = execute(&packet(header, b"abc")).unwrap() else {
            panic!()
        };
        assert_eq!(inspect.name, "Rivière.bin");
        assert_eq!(
            inspect.sha256,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let source = json!({"type":"manifest","regions":[{"name":"one","startAddress":32,"length":4}],
            "context":{"vehicleLabel":"Sample","adapterLabel":"None","controllerLabel":"Fixture","acquisitionTool":"Test","capturedAtUnixMs":0,"source":"scripted-fixture"}});
        let bytes = [0, 255, 1, 0];
        let Output::Manifest(manifest) = execute(&packet(source, &bytes)).unwrap() else {
            panic!()
        };
        let validated = load_manifest(serde_json::to_string(&manifest).unwrap()).unwrap();
        assert_eq!(validated, manifest);
        let verify = json!({"type":"verify","manifest":validated});
        for (sample, expected) in [(&bytes[..], true), (&bytes[..3], false), (&[][..], false)] {
            let Output::Verification(report) = execute(&packet(verify.clone(), sample)).unwrap()
            else {
                panic!()
            };
            assert_eq!(report.matches, expected);
        }
    }

    #[test]
    fn comparison_splits_raw_packet_on_declared_file_boundary() {
        let request =
            |size: usize| packet(json!({"type":"compare","baselineSize":size}), b"abcabd");
        assert!(execute(&request(7)).is_err());
        assert!(execute(&request(0)).is_err());
        let Output::Comparison(report) = execute(&request(3)).unwrap() else {
            panic!()
        };
        assert_eq!(report.changed_bytes, 1);
        assert_eq!(report.first_difference, Some(2));
        assert!(report.extra_tail_bytes == 0 && report.missing_tail_bytes == 0);
    }

    #[test]
    fn invalid_lengths_types_and_fields_are_rejected() {
        assert!(execute(&[1, 2, 3]).is_err());
        assert!(execute(&u32::MAX.to_le_bytes()).is_err());
        assert!(execute(&[2, 0, 0, 0, 1]).is_err());
        assert!(execute(&packet(
            json!({"type":"inspect","name":"test","other":0}),
            b"abc"
        ))
        .is_err());
        assert!(execute(&packet(
            json!({"type":"inspect","name":"test"}),
            &vec![0; MAX_FIRMWARE_BYTES + 1]
        ))
        .is_err());
        assert!(load_manifest("{}".into()).is_err());
    }
}
