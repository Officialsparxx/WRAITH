//! Read-only interpretation of one supplied table. File offsets are zero-based
//! byte positions in a specific image. There are no ECU addresses, automatic
//! searches, expressions, loaders, or encoders in this module.
use crate::{
    firmware::{self, FirmwareError, MAX_FIRMWARE_BYTES},
    project::{valid_text, Axis, CalibrationMap, MapCategory, ProjectError, MAX_AXIS_LENGTH},
};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    U8,
    I8,
    U16Le,
    U16Be,
    I16Le,
    I16Be,
    U32Le,
    U32Be,
    I32Le,
    I32Be,
}

impl Format {
    fn width(self) -> usize {
        match self {
            Self::U8 | Self::I8 => 1,
            Self::U16Le | Self::U16Be | Self::I16Le | Self::I16Be => 2,
            _ => 4,
        }
    }

    // The caller passes exactly width() bytes from a validated row.
    fn value(self, bytes: &[u8]) -> f64 {
        match self {
            Self::U8 => f64::from(bytes[0]),
            Self::I8 => f64::from(bytes[0] as i8),
            Self::U16Le => f64::from(u16::from_le_bytes([bytes[0], bytes[1]])),
            Self::U16Be => f64::from(u16::from_be_bytes([bytes[0], bytes[1]])),
            Self::I16Le => f64::from(i16::from_le_bytes([bytes[0], bytes[1]])),
            Self::I16Be => f64::from(i16::from_be_bytes([bytes[0], bytes[1]])),
            Self::U32Le => f64::from(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])),
            Self::U32Be => f64::from(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])),
            Self::I32Le => f64::from(i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])),
            Self::I32Be => f64::from(i32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])),
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source {
    SyntheticFixture,
    UserSupplied,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TableDefinition {
    pub schema_version: u32,
    pub artifact_type: String,
    pub source: Source,
    pub reference: String,
    pub image_sha256: String,
    pub image_size_bytes: usize,
    pub id: String,
    pub name: String,
    pub category: MapCategory,
    pub description: String,
    pub unit: String,
    pub min: f64,
    pub max: f64,
    #[serde(deserialize_with = "crate::json::named")]
    pub x_axis: Axis,
    #[serde(deserialize_with = "crate::json::named")]
    pub y_axis: Axis,
    pub file_offset: usize,
    pub row_stride_bytes: usize,
    pub format: Format,
    pub scale: f64,
    pub offset: f64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub schema_version: u32,
    pub artifact_type: &'static str,
    pub source: Source,
    pub reference: String,
    pub image_sha256: String,
    pub image_size_bytes: usize,
    pub file_offset: usize,
    pub end_offset_exclusive: usize,
    pub row_stride_bytes: usize,
    pub bytes_per_cell: usize,
    pub format: Format,
    pub scale: f64,
    pub offset: f64,
    pub map: CalibrationMap,
    pub definition_verified: bool,
    pub write_supported: bool,
}

#[derive(Debug, Error)]
pub enum DecodeError {
    #[error(transparent)]
    Image(#[from] FirmwareError),
    #[error("Invalid table definition: {0}")]
    Invalid(&'static str),
    #[error("The image size or SHA-256 differs from the definition. Choose the exact file.")]
    ImageMismatch,
    #[error("The declared rows overlap or extend outside this image")]
    Coverage,
    #[error(transparent)]
    Map(#[from] ProjectError),
}

impl DecodeError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Image(_) => "firmware_error",
            Self::ImageMismatch => "image_mismatch",
            Self::Coverage => "invalid_table_coverage",
            Self::Invalid(_) | Self::Map(_) => "invalid_table_definition",
        }
    }
}

/// The hash binds the definition to these bytes only. All labels, declared
/// units, axes and scaling remain unauthenticated user assertions.
pub fn decode(def: TableDefinition, bytes: &[u8]) -> Result<Preview, DecodeError> {
    if def.schema_version != 1
        || def.artifact_type != "wraith-table-definition"
        || !valid_text(&def.reference, 2048)
        || !valid_text(&def.id, 256)
    {
        return Err(DecodeError::Invalid(
            "expected a version 1 definition, reference and ID",
        ));
    }
    if def.image_sha256.len() != 64
        || !def.image_sha256.bytes().all(|b| b.is_ascii_hexdigit())
        || !(1..=MAX_FIRMWARE_BYTES).contains(&def.image_size_bytes)
    {
        return Err(DecodeError::Invalid(
            "expected a SHA-256 and image size between 1 byte and 4 MiB",
        ));
    }
    if !def.offset.is_finite() || !def.scale.is_finite() || def.scale == 0.0 {
        return Err(DecodeError::Invalid(
            "use a finite nonzero scale and finite offset",
        ));
    }
    let image = firmware::inspect(String::new(), bytes)?;
    if image.size_bytes != def.image_size_bytes
        || !image.sha256.eq_ignore_ascii_case(&def.image_sha256)
    {
        return Err(DecodeError::ImageMismatch);
    }
    let rows = def.y_axis.values.len();
    let cols = def.x_axis.values.len();
    if !(2..=MAX_AXIS_LENGTH).contains(&rows) || !(2..=MAX_AXIS_LENGTH).contains(&cols) {
        return Err(DecodeError::Invalid("each axis needs 2 to 64 breakpoints"));
    }
    let width = def.format.width();
    let row_bytes = width * cols;
    let stride = def.row_stride_bytes;
    let end = stride
        .checked_mul(rows - 1)
        .and_then(|n| n.checked_add(def.file_offset))
        .and_then(|n| n.checked_add(row_bytes))
        .ok_or(DecodeError::Coverage)?;
    if stride < row_bytes || end > bytes.len() {
        return Err(DecodeError::Coverage);
    }
    let mut values = Vec::with_capacity(rows);
    for row in 0..rows {
        let start = def.file_offset + row * stride;
        let cells = bytes[start..start + row_bytes]
            .chunks_exact(width)
            .map(|cell| def.format.value(cell) * def.scale + def.offset)
            .collect();
        values.push(cells);
    }
    let map = CalibrationMap {
        id: def.id,
        name: def.name,
        description: def.description,
        category: def.category,
        unit: def.unit,
        min: def.min,
        max: def.max,
        x_axis: def.x_axis,
        y_axis: def.y_axis,
        values,
    };
    map.validate()?;
    Ok(Preview {
        schema_version: 1,
        artifact_type: "wraith-table-preview",
        source: def.source,
        reference: def.reference,
        image_sha256: image.sha256,
        image_size_bytes: image.size_bytes,
        file_offset: def.file_offset,
        end_offset_exclusive: end,
        row_stride_bytes: stride,
        bytes_per_cell: width,
        format: def.format,
        scale: def.scale,
        offset: def.offset,
        map,
        definition_verified: false,
        write_supported: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const DATA: &[u8] = &[0xa5, 0xff, 0xfe, 0, 10, 0xbb, 0, 20, 0, 30];
    fn definition() -> TableDefinition {
        let axis = Axis {
            name: "Test".into(),
            unit: "%".into(),
            values: vec![1.0, 2.0],
        };
        TableDefinition {
            schema_version: 1,
            artifact_type: "wraith-table-definition".into(),
            source: Source::SyntheticFixture,
            reference: "Unit fixture".into(),
            image_size_bytes: DATA.len(),
            image_sha256: firmware::inspect(String::new(), DATA).unwrap().sha256,
            id: "test".into(),
            name: "Test".into(),
            description: "Synthetic".into(),
            unit: "%".into(),
            category: MapCategory::Fuel,
            min: -10.,
            max: 20.,
            x_axis: axis.clone(),
            y_axis: axis,
            file_offset: 1,
            row_stride_bytes: 5,
            format: Format::I16Be,
            scale: 0.5,
            offset: -1.,
        }
    }
    #[test]
    fn uses_exact_hash_signed_values_scaling_and_stride() {
        let preview = decode(definition(), DATA).unwrap();
        assert_eq!(preview.map.values, vec![vec![-2., 4.], vec![9., 14.]]);
        assert_eq!(preview.end_offset_exclusive, 10);
        assert!(!preview.write_supported && !preview.definition_verified);
        let mut different = DATA.to_vec();
        different[0] ^= 1;
        assert!(matches!(
            decode(definition(), &different),
            Err(DecodeError::ImageMismatch)
        ));
    }
    #[test]
    fn scalar_formats_are_explicit() {
        use Format::*;
        let bytes = [255, 254, 253, 252];
        for (format, expected) in [
            (U8, 255.),
            (I8, -1.),
            (U16Le, 65279.),
            (U16Be, 65534.),
            (I16Be, -2.),
            (I16Le, -257.),
            (U32Le, 4244504319.),
            (U32Be, 4294901244.),
            (I32Le, -50462977.),
            (I32Be, -66052.),
        ] {
            assert_eq!(
                format.value(&bytes[..format.width()]),
                expected,
                "{format:?}"
            );
        }
    }
    #[test]
    fn rejects_overflow_truncation_and_bad_metadata() {
        let base = definition();
        for bad in [
            TableDefinition {
                file_offset: usize::MAX,
                ..base.clone()
            },
            TableDefinition {
                row_stride_bytes: usize::MAX,
                ..base.clone()
            },
            TableDefinition {
                row_stride_bytes: 3,
                ..base.clone()
            },
            TableDefinition {
                file_offset: 2,
                ..base.clone()
            },
            TableDefinition {
                max: 1.,
                ..base.clone()
            },
            TableDefinition {
                scale: 0.,
                ..base.clone()
            },
            TableDefinition {
                scale: f64::MAX,
                ..base.clone()
            },
            TableDefinition {
                reference: String::new(),
                ..base.clone()
            },
            TableDefinition {
                image_sha256: "0".repeat(63),
                ..base.clone()
            },
        ] {
            assert!(decode(bad, DATA).is_err());
        }
        let mut bad = base;
        bad.x_axis.values[0] = 2.;
        assert!(decode(bad, DATA).is_err());
    }
}
