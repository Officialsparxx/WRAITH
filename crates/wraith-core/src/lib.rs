//! Hardware-independent data validation and diagnostics for WRAITH.
//!
//! This crate contains no transport or ECU write implementation. A validated
//! demonstration project is never evidence that a calibration is safe to flash.

#![forbid(unsafe_code)]

pub mod backup;
pub mod capability;
pub mod definition;
pub mod demo;
pub mod firmware;
pub mod json;
pub mod obd;
pub mod project;
pub mod proposal;
pub mod read_plan;
pub mod session;
