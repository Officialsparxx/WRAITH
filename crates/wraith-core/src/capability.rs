use serde::Serialize;

/// Evidence levels stay separate from a vehicle's marketing name or year.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Evidence {
    Unknown,
    Documented,
    BenchVerified,
    VehicleVerified,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub offline_map_editing: bool,
    pub offline_proposal_review: bool,
    pub diagnostic_discovery_comparison: bool,
    pub offline_backup_validation: bool,
    pub offline_image_comparison: bool,
    pub offline_table_preview: bool,
    pub diagnostic_replay: bool,
    pub diagnostic_log_review: bool,
    pub adapter_identity_check: bool,
    pub vpw_calibration_id_query: bool,
    pub emission_monitor_status: bool,
    pub vpw_confirmed_emission_codes: bool,
    pub serial_port_enumeration: bool,
    pub vehicle_diagnostics: bool,
    pub vehicle_logging: bool,
    pub hardware_verified: bool,
    pub ecu_read: bool,
    pub ecu_write: bool,
    pub ecu_identity: Evidence,
    pub adapter_protocol: Evidence,
    pub reason: &'static str,
}

/// Current implemented capabilities, not a roadmap or adapter promise.
pub fn current() -> Capabilities {
    Capabilities {
        offline_map_editing: true,
        offline_proposal_review:true,
        diagnostic_discovery_comparison:true,
        offline_backup_validation: true,
        offline_image_comparison:true,
        offline_table_preview: true,
        diagnostic_replay: true,
        diagnostic_log_review: true,
        adapter_identity_check: true,
        vpw_calibration_id_query: true,
        emission_monitor_status: true,
        vpw_confirmed_emission_codes: true,
        serial_port_enumeration: true,
        vehicle_diagnostics: true,
        vehicle_logging: true,
        hardware_verified: false,
        ecu_read: false,
        ecu_write: false,
        ecu_identity: Evidence::Unknown,
        adapter_protocol: Evidence::Unknown,
        reason: "Experimental ELM327 diagnostics include Mode 01 on J1850 VPW and single-frame CAN, plus optional VPW Mode 03 confirmed emissions codes and Mode 09 calibration IDs. No physical adapter or vehicle has been verified. ECU memory reading and programming remain unavailable. ecuRead refers to firmware memory.",
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn current_release_cannot_read_or_write_vehicle_memory() {
        let state = super::current();
        assert!(!state.ecu_read && !state.ecu_write && !state.hardware_verified);
        assert!(state.vehicle_diagnostics && state.vehicle_logging);
        assert_eq!(state.ecu_identity, super::Evidence::Unknown);
        assert_eq!(state.adapter_protocol, super::Evidence::Unknown);
    }
}
