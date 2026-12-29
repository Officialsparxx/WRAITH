//! Original synthetic fixtures shared with the desktop editor's demonstration.

use crate::project::{Axis, CalibrationMap, MapCategory, Project, Vehicle};

pub fn project() -> Project {
    let definitions: [(&str, &str, MapCategory, &str, f64, f64); 4] = [
        (
            "ve-primary",
            "Volumetric efficiency",
            MapCategory::Fuel,
            "%",
            0.0,
            150.0,
        ),
        (
            "spark-primary",
            "Ignition advance",
            MapCategory::Ignition,
            "°",
            -10.0,
            60.0,
        ),
        (
            "lambda-target",
            "Target lambda",
            MapCategory::Fuel,
            "λ",
            0.65,
            1.3,
        ),
        (
            "airflow-model",
            "Airflow model",
            MapCategory::Airflow,
            "g/s",
            0.0,
            300.0,
        ),
    ];
    let maps = definitions.into_iter().enumerate().map(|(index, (id, name, category, unit, min, max))| {
        let values = (0..8).map(|row| (0..12).map(|col| {
            let r = f64::from(row);
            let c = f64::from(col);
            let value = match index {
                0 => 43.0 + r * 4.7 + (c / 11.0 * std::f64::consts::PI).sin() * (13.0 + r * 1.1) + c * 0.25,
                1 => 18.0 + c * 1.8 - r * 1.9 + (c / 11.0 * std::f64::consts::PI).sin() * 5.0,
                2 => 1.0 - (r - 3.0).max(0.0) * 0.025 - (c - 7.0).max(0.0) * 0.006,
                _ => 4.0 + (c + 1.0) * (r + 1.0) * 2.15,
            };
            let precision = if unit == "λ" { 1000.0 } else { 10.0 };
            (value * precision).round() / precision
        }).collect()).collect();
        CalibrationMap {
            id: id.into(), name: name.into(), category, unit: unit.into(), min, max,
            description: "Original synthetic data for exploring the editor. Not read from a vehicle and not suitable for programming an ECU.".into(),
            x_axis: Axis { name: "Engine speed".into(), unit: "rpm".into(), values: vec![600.0, 1000.0, 1400.0, 1800.0, 2200.0, 2600.0, 3000.0, 3400.0, 3800.0, 4200.0, 4600.0, 5000.0] },
            y_axis: Axis { name: "Manifold pressure".into(), unit: "kPa".into(), values: vec![20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0] },
            values,
        }
    }).collect();
    Project {
        schema_version: 1,
        name: "Riviera · Exploration".into(),
        vehicle: Vehicle {
            year: 1997,
            make: "Buick".into(),
            model: "Riviera".into(),
            engine: "3.8 L supercharged · expected L67".into(),
        },
        provenance: "synthetic-demo".into(),
        maps,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn synthetic_fixture_is_valid_and_has_no_hardware_provenance() {
        let sample = super::project();
        let summary = sample.validate().unwrap();
        assert_eq!(summary.map_count, 4);
        assert_eq!(summary.cell_count, 384);
        assert_eq!(sample.provenance, "synthetic-demo");
    }
}
