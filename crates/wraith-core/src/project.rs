use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use thiserror::Error;

pub const MAX_MAPS: usize = 32;
pub const MAX_AXIS_LENGTH: usize = 64;
pub const MAX_PROJECT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Project {
    pub schema_version: u32,
    pub name: String,
    #[serde(deserialize_with = "crate::json::named")]
    pub vehicle: Vehicle,
    pub provenance: String,
    #[serde(deserialize_with = "crate::json::objects")]
    pub maps: Vec<CalibrationMap>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Vehicle {
    pub year: u16,
    pub make: String,
    pub model: String,
    pub engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CalibrationMap {
    pub id: String,
    pub name: String,
    pub category: MapCategory,
    pub description: String,
    pub unit: String,
    #[serde(deserialize_with = "crate::json::named")]
    pub x_axis: Axis,
    #[serde(deserialize_with = "crate::json::named")]
    pub y_axis: Axis,
    pub values: Vec<Vec<f64>>,
    pub min: f64,
    pub max: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MapCategory {
    Fuel,
    Ignition,
    Airflow,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Axis {
    pub name: String,
    pub unit: String,
    pub values: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ValidationSummary {
    pub valid: bool,
    pub map_count: usize,
    pub cell_count: usize,
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum ProjectError {
    #[error("Project exceeds the 2 MiB size limit")]
    TooLarge,
    #[error("Invalid project JSON: {0}")]
    Json(String),
    #[error("Unsupported project version; expected schemaVersion 1")]
    Version,
    #[error("Only synthetic-demo projects are supported; this format is not an ECU image")]
    Provenance,
    #[error("Project and vehicle text fields must contain 1 to 256 characters")]
    Metadata,
    #[error("Vehicle year must be between 1886 and 2100")]
    Year,
    #[error("A project must contain 1 to 32 maps")]
    MapCount,
    #[error("Map IDs must be nonempty and unique")]
    MapId,
    #[error("Map '{0}': {1}")]
    Map(String, &'static str),
}

impl Project {
    /// Parse a bounded file and validate before it can enter an editor session.
    pub fn from_json(bytes: &[u8]) -> Result<Self, ProjectError> {
        if bytes.len() > MAX_PROJECT_BYTES {
            return Err(ProjectError::TooLarge);
        }
        let project: Self =
            crate::json::parse(bytes).map_err(|error| ProjectError::Json(error.to_string()))?;
        project.validate()?;
        Ok(project)
    }

    pub fn validate(&self) -> Result<ValidationSummary, ProjectError> {
        if self.schema_version != 1 {
            return Err(ProjectError::Version);
        }
        if self.provenance != "synthetic-demo" {
            return Err(ProjectError::Provenance);
        }
        if [
            &self.name,
            &self.vehicle.make,
            &self.vehicle.model,
            &self.vehicle.engine,
        ]
        .iter()
        .any(|text| !valid_text(text, 256))
        {
            return Err(ProjectError::Metadata);
        }
        if !(1886..=2100).contains(&self.vehicle.year) {
            return Err(ProjectError::Year);
        }
        if !(1..=MAX_MAPS).contains(&self.maps.len()) {
            return Err(ProjectError::MapCount);
        }
        let mut ids = HashSet::with_capacity(self.maps.len());
        let mut cell_count = 0;
        for map in &self.maps {
            if !valid_text(&map.id, 256) || !ids.insert(&map.id) {
                return Err(ProjectError::MapId);
            }
            map.validate()?;
            cell_count += map.x_axis.values.len() * map.y_axis.values.len();
        }
        Ok(ValidationSummary {
            valid: true,
            map_count: self.maps.len(),
            cell_count,
        })
    }
}

impl CalibrationMap {
    pub fn validate(&self) -> Result<(), ProjectError> {
        let error = |message| ProjectError::Map(self.id.clone(), message);
        if [&self.name, &self.unit]
            .iter()
            .any(|text| !valid_text(text, 256))
            || !valid_text(&self.description, 2048)
        {
            return Err(error("map metadata is empty or exceeds its length limit"));
        }
        if !self.min.is_finite()
            || !self.max.is_finite()
            || self.min >= self.max
            || self.min.abs() > 1e6
            || self.max.abs() > 1e6
        {
            return Err(error(
                "min and max must be finite, within +/-1,000,000, with min < max",
            ));
        }
        for axis in [&self.x_axis, &self.y_axis] {
            if !valid_text(&axis.name, 256) || !valid_text(&axis.unit, 256) {
                return Err(error("axis metadata must contain 1 to 256 characters"));
            }
            if !(2..=MAX_AXIS_LENGTH).contains(&axis.values.len()) {
                return Err(error("each axis must contain 2 to 64 values"));
            }
            if axis
                .values
                .iter()
                .any(|value| !value.is_finite() || value.abs() > 1e9)
                || axis.values.windows(2).any(|pair| pair[0] >= pair[1])
            {
                return Err(error(
                    "axis values must be finite, within +/-1,000,000,000, and strictly increasing",
                ));
            }
        }
        if self.values.len() != self.y_axis.values.len()
            || self
                .values
                .iter()
                .any(|row| row.len() != self.x_axis.values.len())
        {
            return Err(error("rows must match the Y axis and columns the X axis"));
        }
        if self
            .values
            .iter()
            .flatten()
            .any(|value| !value.is_finite() || *value < self.min || *value > self.max)
        {
            return Err(error(
                "cell values must be finite and within the declared range",
            ));
        }
        Ok(())
    }
}

// Match JavaScript String.trim() and UTF-16 length semantics. Rust's built-in
// trim differs for U+0085 and U+FEFF, so it is not interchangeable at this IPC
// boundary. ECMAScript defines trim as WhiteSpace + LineTerminator:
// https://tc39.es/ecma262/multipage/text-processing.html#sec-trimstring
pub(crate) fn valid_text(value: &str, limit: usize) -> bool {
    value.chars().any(|character| {
        !matches!(character,
            '\u{0009}'..='\u{000D}' | '\u{0020}' | '\u{00A0}' | '\u{1680}' |
            '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' |
            '\u{205F}' | '\u{3000}' | '\u{FEFF}')
    }) && value.encode_utf16().count() <= limit
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Project {
        Project {
            schema_version: 1,
            name: "Synthetic example".into(),
            vehicle: Vehicle {
                year: 1997,
                make: "Buick".into(),
                model: "Riviera".into(),
                engine: "Unverified".into(),
            },
            provenance: "synthetic-demo".into(),
            maps: vec![CalibrationMap {
                id: "demo-ve".into(),
                name: "Synthetic VE".into(),
                category: MapCategory::Fuel,
                description: "Not a vehicle calibration".into(),
                unit: "%".into(),
                x_axis: Axis {
                    name: "RPM".into(),
                    unit: "rpm".into(),
                    values: vec![1000.0, 2000.0],
                },
                y_axis: Axis {
                    name: "Load".into(),
                    unit: "kPa".into(),
                    values: vec![20.0, 40.0],
                },
                values: vec![vec![40.0, 50.0], vec![60.0, 70.0]],
                min: 0.0,
                max: 150.0,
            }],
        }
    }

    #[test]
    fn round_trip_retains_orientation_and_counts() {
        let original = project();
        let parsed = Project::from_json(&serde_json::to_vec(&original).unwrap()).unwrap();
        assert_eq!(parsed.maps[0].values[1][0], 60.0);
        assert_eq!(
            parsed.validate().unwrap(),
            ValidationSummary {
                valid: true,
                map_count: 1,
                cell_count: 4
            }
        );
    }

    #[test]
    fn rejects_wrong_provenance_and_future_versions() {
        let mut input = project();
        input.provenance = "stock-ecu".into();
        assert_eq!(input.validate(), Err(ProjectError::Provenance));
        input.provenance = "synthetic-demo".into();
        input.schema_version = 2;
        assert_eq!(input.validate(), Err(ProjectError::Version));
    }

    #[test]
    fn rejects_ragged_rows_duplicate_axes_and_duplicate_ids() {
        let mut input = project();
        input.maps[0].values[0].pop();
        assert!(input.validate().is_err());
        input = project();
        input.maps[0].x_axis.values[1] = 1000.0;
        assert!(input.validate().is_err());
        input = project();
        input.maps.push(input.maps[0].clone());
        assert_eq!(input.validate(), Err(ProjectError::MapId));
    }

    #[test]
    fn rejects_nonfinite_and_out_of_bounds_values() {
        for value in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.1, 150.1] {
            let mut input = project();
            input.maps[0].values[0][0] = value;
            assert!(input.validate().is_err());
        }
        let mut input = project();
        input.maps[0].min = 150.0;
        assert!(input.validate().is_err());
    }

    #[test]
    fn rejects_oversize_input_and_unknown_fields() {
        assert!(matches!(
            Project::from_json(&vec![b' '; MAX_PROJECT_BYTES + 1]),
            Err(ProjectError::TooLarge)
        ));
        let mut value = serde_json::to_value(project()).unwrap();
        value["flashAddress"] = serde_json::json!(0);
        assert!(matches!(
            Project::from_json(&serde_json::to_vec(&value).unwrap()),
            Err(ProjectError::Json(_))
        ));
    }

    #[test]
    fn rejects_metadata_and_numeric_limits_before_rendering() {
        let mut input = project();
        input.vehicle.year = 2101;
        assert_eq!(input.validate(), Err(ProjectError::Year));
        input = project();
        input.name = "x".repeat(257);
        assert_eq!(input.validate(), Err(ProjectError::Metadata));
        input = project();
        input.maps[0].x_axis.values[1] = 1e9 + 1.0;
        assert!(input.validate().is_err());
        input = project();
        input.maps[0].max = 1e6 + 1.0;
        assert!(input.validate().is_err());
        input = project();
        input.maps[0].unit = " ".into();
        assert!(input.validate().is_err());
    }

    #[test]
    fn metadata_matches_javascript_whitespace_and_utf16_limits() {
        let mut input = project();
        input.name = "\u{FEFF}".into();
        assert_eq!(input.validate(), Err(ProjectError::Metadata));
        input.name = "\u{0085}".into();
        assert!(input.validate().is_ok());
        input.name = "\u{1F698}".repeat(128);
        assert!(input.validate().is_ok());
        input.name.push('x');
        assert_eq!(input.validate(), Err(ProjectError::Metadata));
    }

    #[test]
    fn json_round_trip_preserves_full_calibration_precision() {
        let mut input = project();
        input.maps[0].values[0][0] = 51.248178375505404;
        let parsed = Project::from_json(&serde_json::to_vec(&input).unwrap()).unwrap();
        assert_eq!(
            parsed.maps[0].values[0][0].to_bits(),
            input.maps[0].values[0][0].to_bits()
        );
    }
}
