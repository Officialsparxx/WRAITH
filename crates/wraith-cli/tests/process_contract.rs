use std::io::Write;
use std::process::{Command, Output, Stdio};

use serde_json::{json, Value};

fn run_request(input: &[u8]) -> Output {
    run_command("request", input)
}

fn run_command(command: &str, input: &[u8]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_wraith"))
        .arg(command)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn offline_replay_stream_matches_collected_data_and_reports_failure() {
    for (scenario, expected_exit) in [("vpw-missing", 0), ("vpw-corrupt", 1), ("can", 0)] {
        let input = serde_json::to_vec(&json!({"protocolVersion":1, "id":"offline","command":"obd.replay","args":{"scenario":scenario}})).unwrap();
        let collected = run_request(&input);
        let streamed = run_command("stream", &input);
        assert_eq!(collected.status.code(), Some(expected_exit));
        assert_eq!(streamed.status.code(), Some(expected_exit));
        let log: Value = serde_json::from_slice(&collected.stdout).unwrap();
        let log = &log["result"];
        let records: Vec<Value> = std::str::from_utf8(&streamed.stdout)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert!(records
            .iter()
            .all(|v| v["id"] == "offline" && v["protocolVersion"] == 1));
        assert_eq!(records[0]["event"]["data"], log["header"]);
        assert_eq!(log["header"]["provenance"], "scripted-replay");
        assert_eq!(records.last().unwrap()["event"]["data"], log["summary"]);
        assert_eq!(
            log["observations"].as_array().unwrap().len(),
            records.len() - 2
        );
        for (idx, item) in records[1..records.len() - 1].iter().enumerate() {
            assert_eq!(item["event"]["data"], log["observations"][idx]);
        }
    }
}

#[test]
fn process_returns_one_json_envelope_and_exit_status() {
    let valid = run_request(
        br#"{"protocolVersion":1,"id":"process-test","command":"capabilities","args":{}}"#,
    );
    assert!(valid.status.success());
    assert!(valid.stderr.is_empty());
    let text = std::str::from_utf8(&valid.stdout).unwrap();
    assert_eq!(text.lines().count(), 1);
    let reply: Value = serde_json::from_str(text).unwrap();
    assert_eq!(reply["id"], "process-test");
    assert_eq!(reply["result"]["hardware"]["ecuWrite"], false);

    let invalid = run_request(br#"{"protocolVersion":1,"command":"ecu.flash","args":{}}"#);
    assert_eq!(invalid.status.code(), Some(1));
    let error: Value = serde_json::from_slice(&invalid.stdout).unwrap();
    assert_eq!(error["error"]["code"], "unknown_command");
    assert!(error.get("result").is_none());
}

#[test]
fn process_demo_can_be_edited_using_a_revision_hash() {
    let original = run_request(br#"{"protocolVersion":1,"command":"project.create_demo"}"#);
    let envelope: Value = serde_json::from_slice(&original.stdout).unwrap();
    let request = json!({
        "protocolVersion": 1, "id": "edit-process-test", "command": "map.edit",
        "args": {"project": envelope["result"]["project"], "expectedProjectSha256": envelope["result"]["projectSha256"], "mapId": "lambda-target", "row": 7, "col": 11, "value": 0.877}
    });
    let edited = run_request(&serde_json::to_vec(&request).unwrap());
    assert!(
        edited.status.success(),
        "{}",
        String::from_utf8_lossy(&edited.stdout)
    );
    let reply: Value = serde_json::from_slice(&edited.stdout).unwrap();
    assert_eq!(
        reply["result"]["project"]["maps"][2]["values"][7][11],
        0.877
    );
    assert_eq!(reply["result"]["vehicleWritten"], false);
    assert_ne!(
        reply["result"]["projectSha256"],
        envelope["result"]["projectSha256"]
    );

    let patch = json!({
        "protocolVersion": 1, "id": "patch-process-test", "command": "map.patch",
        "args": {"project": reply["result"]["project"], "expectedProjectSha256": reply["result"]["projectSha256"], "mapId": "lambda-target", "changes": [
            {"row": 0, "col": 0, "value": 0.99},
            {"row": 0, "col": 1, "value": 0.98}
        ]}
    });
    let patched = run_request(&serde_json::to_vec(&patch).unwrap());
    assert!(patched.status.success());
    let patched_reply: Value = serde_json::from_slice(&patched.stdout).unwrap();
    assert_eq!(
        patched_reply["result"]["changes"].as_array().unwrap().len(),
        2
    );
    assert_eq!(
        patched_reply["result"]["project"]["maps"][2]["values"][0][1],
        0.98
    );
    assert_eq!(
        patched_reply["result"]["project"]["maps"][2]["values"][7][11],
        0.877
    );
}

#[test]
fn stream_validates_input_and_reports_one_correlated_setup_error() {
    let mut child = Command::new(env!("CARGO_BIN_EXE_wraith"))
        .arg("stream")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(
        br#"{"protocolVersion":1,"id":"invalid-log","command":"obd.log","args":{"connection":{"port":"MOCK"},"config":{"pids":[12,12]}}}"#,
    ).unwrap();
    let result = child.wait_with_output().unwrap();
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stderr.is_empty());
    assert_eq!(
        std::str::from_utf8(&result.stdout).unwrap().lines().count(),
        1
    );
    let reply: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(reply["id"], "invalid-log");
    assert_eq!(reply["error"]["code"], "invalid_log_config");
    assert!(reply.get("event").is_none());
}

#[test]
fn backup_comparison_mismatch_is_a_report_with_nonzero_exit_status() {
    let created = run_request(&serde_json::to_vec(&json!({"protocolVersion":1,"command":"backup.manifest","args":{
        "context":{"vehicleLabel":"Fixture","controllerLabel":"None","adapterLabel":"None","acquisitionTool":"Test","capturedAtUnixMs":0,"source":"scripted-fixture"},
        "regions":[{"name":"fixture","startAddress":0,"length":3}],"bytes":[97,98,99]
    }})).unwrap());
    assert!(created.status.success());
    let manifest: Value = serde_json::from_slice(&created.stdout).unwrap();
    let compared = run_request(
        &serde_json::to_vec(
            &json!({"protocolVersion":1,"id":"compare","command":"backup.verify","args":{
                "manifest":manifest["result"],"bytes":[97,98]
            }}),
        )
        .unwrap(),
    );
    assert_eq!(compared.status.code(), Some(1));
    let result: Value = serde_json::from_slice(&compared.stdout).unwrap();
    assert_eq!(result["ok"], true);
    assert_eq!(result["id"], "compare");
    assert_eq!(result["result"]["matches"], false);
    assert_eq!(result["result"]["sizeMatches"], false);
    assert_eq!(result["result"]["restoreSupported"], false);
    assert!(compared.stderr.is_empty());
}
