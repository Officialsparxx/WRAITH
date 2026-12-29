//! Research plans never authorize or execute a controller procedure.
use serde::Serialize;
use thiserror::Error;

pub const RIVIERA_TARGET: &str = "buick-riviera-1997-l67";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadPlan {
    pub schema_version: u32,
    pub target: &'static str,
    pub status: &'static str,
    pub live_read_supported: bool,
    pub vehicle: &'static str,
    pub controller_identified: bool,
    pub adapter_verified: bool,
    pub memory_layout: Option<Vec<super::backup::MemoryRegion>>,
    pub required_evidence: Vec<&'static str>,
    pub steps: Vec<&'static str>,
    pub procedure_effects_to_review: Vec<&'static str>,
    pub limitations: Vec<&'static str>,
    pub sources: Vec<&'static str>,
}

#[derive(Debug, Error)]
#[error("No researched read plan for this target; supported target: buick-riviera-1997-l67")]
pub struct UnknownTarget;

pub fn plan(target: &str) -> Result<ReadPlan, UnknownTarget> {
    if target != RIVIERA_TARGET {
        return Err(UnknownTarget);
    }
    Ok(ReadPlan {
        schema_version: 1,
        target: RIVIERA_TARGET,
        status: "research-only",
        live_read_supported: false,
        vehicle: "1997 Buick Riviera, 3.8L supercharged L67 (reported stock)",
        controller_identified: false,
        adapter_verified: false,
        memory_layout: None,
        required_evidence: vec![
            "PCM label/service number, hardware identifier, operating-system/calibration identifiers, and evidence of any replacement controller.",
            "Exact flash geometry and readable regions for that controller; model year alone does not establish 256 KiB versus 512 KiB.",
            "Adapter model/firmware, electrical VPW support, transfer-size limits and bus-speed behavior required by the chosen procedure.",
            "A reproducible, legally redistributable read procedure and any required PCM-executed loader/kernel.",
            "Bench evidence for supported operations, bounded failures, cleanup behavior and recovery before connecting an experimental procedure to this car.",
        ],
        steps: vec![
            "Record the current stock configuration and preserve identification evidence before installing modifications.",
            "Test GM Class 2 (J1850 VPW) first. Preserve the adapter check, selected ECU source, supported PIDs and a short stationary log. Save any optional Mode 09 calibration ID separately. Independently confirm the PCM service number and software.",
            "Review the exact controller's read procedure, expected memory coverage and operational effects; use a matching spare bench controller first.",
            "Acquire an unchanged original image with explicit region coverage and a transaction record. Never fill unread bytes with zeros or FF and call the result complete.",
            "Acquire a fresh second read and compare it against the first manifest. Retain both images and logs; matching hashes establish repeatability, not factory provenance.",
            "Preserve the original bytes and manifests separately from edited files. Identify excluded nonvolatile regions and verify a recovery procedure before claiming a restorable backup.",
        ],
        procedure_effects_to_review: vec![
            "A flash-memory read can upload and execute code in PCM RAM, change bus timing/mode, and restart the controller.",
            "Diagnostic trouble-code clearing must not be hidden in cleanup. Existing WRAITH diagnostics expose no such command.",
        ],
        limitations: vec![
            "This is an unexecuted research plan. It contains no executable addresses, security-access algorithm, kernel, flash command, or automatic connection.",
            "Parts catalogs suggest 16227797 and replacement 19109047 as label leads only. Verify the actual service number and OS independently. No profile or size is selected from a listing.",
            "Upstream P04_Early/P04 terminology and support do not identify this car. No memory size is selected.",
            "The reported CmeRto USB adapter advertises V1.5 and PIC18F25K80. Its serial settings, physical VPW support and suitability for firmware acquisition remain unverified.",
            "backup.manifest/verify/assemble validate supplied bytes and caller-declared coverage only. They do not acquire firmware or establish stock authenticity, ECU checksum validity, or recoverability.",
        ],
        sources: vec![
            "https://dezosmanuals.com/wp-content/uploads/2021/07/1997-Buick-Riviera.pdf",
            "https://charm.li/Buick/1997/Riviera%20V6-3.8L%20SC%20VIN%201/Repair%20and%20Diagnosis/Powertrain%20Management/Computers%20and%20Control%20Systems/Testing%20and%20Inspection/Component%20Tests%20and%20General%20Diagnostics/Data%20Link%20Connector%20Diagnosis/",
            "https://www.public.asu.edu/~pheanis/documents/VBI_CLASS2.pdf",
            "https://www.go-parts.com/hl-product.php?make=Buick&model=Riviera&sku=590-04482-3800122",
            "https://www.gmpartsgiant.com/parts/gm-module-19109047.html",
            "https://github.com/PcmHammer/PcmHammer/tree/ac45d15958cfd8591bf0c47ceae9040394e25e2b",
            "https://github.com/PcmHammer/PcmHammer/blob/ac45d15958cfd8591bf0c47ceae9040394e25e2b/LICENSE",
            "https://www.elmelectronics.com/wp-content/uploads/2020/05/ELM327DSL.pdf",
        ],
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn research_never_guesses_geometry_or_enables_live_operations() {
        let plan = super::plan(super::RIVIERA_TARGET).unwrap();
        assert_eq!(plan.status, "research-only");
        assert!(!plan.live_read_supported && !plan.controller_identified && !plan.adapter_verified);
        assert!(plan.memory_layout.is_none());
        assert!(super::plan("any-gm").is_err());
    }
}
