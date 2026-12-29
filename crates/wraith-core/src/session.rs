//! Planning templates, not a tuning procedure or a live test controller.

use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPlan {
    pub schema_version: u32,
    pub mode: &'static str,
    pub provenance: &'static str,
    pub status: &'static str,
    pub required_channels: Vec<&'static str>,
    pub steps: Vec<PlanStep>,
    pub limitations: Vec<&'static str>,
}

#[derive(Debug, Serialize)]
pub struct PlanStep {
    pub title: &'static str,
    pub description: &'static str,
}

#[derive(Debug, Error)]
#[error("Unsupported session mode; use 'dyno' or 'closed-course'")]
pub struct SessionError;

pub fn plan(mode: &str) -> Result<SessionPlan, SessionError> {
    let mode = match mode {
        "dyno" => "dyno",
        "closed-course" => "closed-course",
        _ => return Err(SessionError),
    };
    let mut steps = vec![
        PlanStep {
            title: "Identify the vehicle and equipment",
            description: "Record the exact engine, PCM hardware and operating-system IDs, modifications, adapter model and supported protocols. Verify maintenance condition and compatibility evidence before planning changes.",
        },
        PlanStep {
            title: "Verify measurements and stop conditions",
            description: "Confirm sensor calibration, channel units, timestamps, logger support and wideband placement with a qualified operator. Establish vehicle-specific operating limits and abort conditions from reliable technical information; this template supplies no universal thresholds.",
        },
    ];
    steps.push(if mode == "dyno" {
        PlanStep {
            title: "Confirm the dynamometer's capabilities",
            description: "Have the dyno operator identify inertia versus load-bearing operation, restraint, cooling and load-control capability. Plan steady-state measurements only when the equipment and operator support them. Wheel power must come from the dyno's actual measurements.",
        }
    } else {
        PlanStep {
            title: "Prepare the controlled test venue",
            description: "Use an authorized closed course with a qualified operator, a separate data observer when appropriate, and a clear abort procedure. Plan repeatable conditions without asking the driver to operate software while moving.",
        }
    });
    steps.extend([
        PlanStep {
            title: "Record an unchanged baseline",
            description: "After verifying the sensors and logger on this setup, capture an unchanged baseline and record environmental conditions. Preserve the raw measurements and calibration identity. Synthetic samples cannot stand in for this evidence.",
        },
        PlanStep {
            title: "Review the evidence with an experienced tuner",
            description: "Review measurement quality, abnormal behavior and the applicability of the ECU definitions before proposing changes. An assistant can organize evidence and explain uncertainty. A demonstration map cannot establish calibration safety.",
        },
        PlanStep {
            title: "Validate any approved change under controlled conditions",
            description: "A future verified programming workflow must preserve a known-good backup and recovery path, track each approved change, and compare repeatable measurements. Stop if conditions exceed the operator's established limits. This build cannot execute that workflow.",
        },
    ]);
    Ok(SessionPlan {
        schema_version: 1,
        mode,
        provenance: "planning-template",
        status: "not-executed",
        required_channels: vec![
            "Engine speed",
            "Engine load / manifold pressure",
            "Calibrated wideband lambda",
            "Knock indication / retard, if supported",
            "Coolant temperature",
            "Intake-air temperature",
            "Supply voltage",
        ],
        steps,
        limitations: vec![
            "This plan does not start measurements. The experimental OBD logger requires explicit adapter configuration and hardware validation. Dyno control and ECU programming are unavailable.",
            "OBD-II does not guarantee these channels, sufficient sample rates, calibration access or compatible hardware.",
            "No vehicle-specific calibration changes, safe operating limits or power estimates are inferred.",
            "Missing or unsupported knock data is unknown, never evidence of zero knock.",
            "Closed-course acceleration samples a limited part of the RPM and load range. Measuring wheel power requires additional equipment.",
            "The initial research target is a stock supercharged 1997 Riviera. Its installed PCM, software and CmeRto cable still need verification.",
        ],
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn both_plans_are_explicitly_unexecuted_and_unknown_modes_fail() {
        for mode in ["dyno", "closed-course"] {
            let plan = super::plan(mode).unwrap();
            assert_eq!(plan.mode, mode);
            assert_eq!(plan.status, "not-executed");
            assert_eq!(plan.provenance, "planning-template");
            assert!(!plan.steps.is_empty());
        }
        assert!(super::plan("street").is_err());
    }
}
