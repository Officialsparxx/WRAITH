//! Offline backup validation. These operations never open a vehicle or a file.
use crate::{args, output, ApiError};
use serde::Deserialize;
use serde_json::Value;
use wraith_core::backup::{self, BackupChunk, BackupManifest, CaptureContext, MemoryRegion};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManifestArgs {
    #[serde(deserialize_with = "wraith_core::json::named")]
    context: CaptureContext,
    #[serde(deserialize_with = "wraith_core::json::objects")]
    regions: Vec<MemoryRegion>,
    bytes: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VerifyArgs {
    #[serde(deserialize_with = "wraith_core::json::named")]
    manifest: BackupManifest,
    bytes: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AssembleArgs {
    #[serde(deserialize_with = "wraith_core::json::named")]
    context: CaptureContext,
    #[serde(deserialize_with = "wraith_core::json::objects")]
    regions: Vec<MemoryRegion>,
    block_size: usize,
    #[serde(deserialize_with = "wraith_core::json::objects")]
    chunks: Vec<BackupChunk>,
}

fn error(error: backup::BackupError) -> ApiError {
    ApiError::new(error.code(), error.to_string())
}

pub(super) fn dispatch(
    command: &str,
    input: &serde_json::value::RawValue,
) -> Result<Value, ApiError> {
    match command {
        "backup.manifest" => {
            let input: ManifestArgs = args(input)?;
            output(
                backup::create_manifest(input.context, input.regions, &input.bytes)
                    .map_err(error)?,
            )
        }
        "backup.verify" => {
            let input: VerifyArgs = args(input)?;
            output(backup::verify(&input.manifest, &input.bytes).map_err(error)?)
        }
        "backup.assemble" => {
            let input: AssembleArgs = args(input)?;
            output(
                backup::assemble(input.context, input.regions, input.block_size, input.chunks)
                    .map_err(error)?,
            )
        }
        _ => unreachable!("only backup operations are routed here"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn dispatch(command: &str, args: Value) -> Result<Value, ApiError> {
        super::dispatch(command, &serde_json::value::to_raw_value(&args).unwrap())
    }

    fn context() -> Value {
        json!({"vehicleLabel":"Synthetic fixture", "controllerLabel":"No controller",
            "adapterLabel":"No adapter", "acquisitionTool":"unit test",
            "capturedAtUnixMs":0, "source":"scripted-fixture"})
    }

    #[test]
    fn manifest_round_trip_detects_changed_bytes_without_upgrading_evidence() {
        let manifest = dispatch(
            "backup.manifest",
            json!({
                "context":context(), "regions":[{"name":"fixture","startAddress":4096,"length":3}],
                "bytes":[97,98,99]
            }),
        )
        .unwrap();
        assert_eq!(
            manifest["sha256"],
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(manifest["restoreSupported"], false);
        let correct = dispatch(
            "backup.verify",
            json!({"manifest":manifest,"bytes":[97,98,99]}),
        )
        .unwrap();
        assert_eq!(correct["matches"], true);
        assert_eq!(correct["identityVerified"], false);
        let changed = dispatch(
            "backup.verify",
            json!({"manifest":manifest,"bytes":[97,98,100]}),
        )
        .unwrap();
        assert_eq!(changed["matches"], false);
        let response = crate::Response::success(None, changed);
        assert_eq!(crate::response_exit_code(&response), 1);
        assert!(response.ok);
        let mut inflated = manifest.clone();
        inflated["restoreSupported"] = json!(true);
        assert!(dispatch(
            "backup.verify",
            json!({"manifest":inflated,"bytes":[97,98,99]})
        )
        .is_err());
    }

    #[test]
    fn assembly_is_all_or_nothing_and_never_fills_a_missing_chunk() {
        let input = json!({"context":context(),"regions":[
            {"name":"first","startAddress":4096,"length":18},
            {"name":"second","startAddress":8192,"length":3}
        ],"blockSize":16,"chunks":[
            {"address":4096,"bytes":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]},
            {"address":4112,"bytes":[17,18]},
            {"address":8192,"bytes":[19,20,21]}
        ]});
        let image = dispatch("backup.assemble", input.clone()).unwrap();
        assert_eq!(image["bytes"], json!((1u8..=21).collect::<Vec<_>>()));
        for chunks in [
            json!([input["chunks"][0], input["chunks"][2]]),
            json!([
                input["chunks"][0],
                input["chunks"][0],
                input["chunks"][1],
                input["chunks"][2]
            ]),
            json!([input["chunks"][0], input["chunks"][1]]),
        ] {
            let mut broken = input.clone();
            broken["chunks"] = chunks;
            assert!(dispatch("backup.assemble", broken).is_err());
        }
    }

    #[test]
    fn request_boundary_rejects_unknown_fields_and_nonbyte_values() {
        for bad in [
            json!({"context":context(),"regions":[],"bytes":[256]}),
            json!({"context":context(),"regions":[],"bytes":[97],"writeToEcu":true}),
        ] {
            assert_eq!(
                dispatch("backup.manifest", bad).unwrap_err().code,
                "invalid_args"
            );
        }
    }
}
