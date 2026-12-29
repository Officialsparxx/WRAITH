//! Experimental read-only diagnostics. Protocol fixtures are not hardware validation.
//! No API exposes raw adapter commands, DTC clearing, actuation, or ECU programming.
#![forbid(unsafe_code)]

pub mod calibration;
pub mod coverage;
pub mod discovery;
pub mod elm;
pub mod logging;
pub mod pid;
pub mod protocol;
pub mod replay;
pub mod review;
pub mod status;
pub mod transport;
