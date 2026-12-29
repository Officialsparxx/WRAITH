//! Shared validation for revision-bound edits to synthetic projects.
//! A proposal carries only cell changes and hashes, never files, commands,
//! map definitions, connection settings, or a replacement project.
use crate::project::{Project, ProjectError, MAX_PROJECT_BYTES};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use thiserror::Error;

pub const MAX_PATCH_CHANGES: usize = 4096;
pub const MAX_PROPOSAL_BYTES: usize = 1024 * 1024;

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CellChange {
    pub row: usize,
    pub col: usize,
    pub value: f64,
}

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Delta {
    pub row: usize,
    pub col: usize,
    pub previous: f64,
    pub value: f64,
}

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Proposal {
    pub schema_version: u8,
    pub artifact_type: String,
    pub provenance: String,
    pub original_project_sha256: String,
    pub project_sha256: String,
    pub map_id: String,
    #[serde(deserialize_with = "crate::json::objects")]
    pub changes: Vec<Delta>,
    pub vehicle_written: bool,
    pub applied: bool,
}

#[derive(Debug, Error)]
pub enum ProposalError {
    #[error("{0}")]
    Project(#[from] ProjectError),
    #[error("A project fingerprint must contain 64 hexadecimal characters")]
    BadHash,
    #[error(
        "The current project differs from the starting revision. Review the latest project first."
    )]
    Conflict,
    #[error("The project has no map with that ID")]
    NoMap,
    #[error("Provide 1 to 4096 distinct cell coordinates")]
    Changes,
    #[error("Cell ({row}, {col}) exceeds the table dimensions or its declared value limits")]
    Cell { row: usize, col: usize },
    #[error("Expected a WRAITH synthetic proposal with matching before and after values and fingerprints")]
    Inconsistent,
    #[error("Expected a proposal object of at most 1 MiB")]
    InvalidInput,
    #[error("Invalid proposal JSON: {0}")]
    Json(serde_json::Error),
}

impl ProposalError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Project(_) => "invalid_project",
            Self::BadHash | Self::Changes => "invalid_args",
            Self::NoMap => "map_not_found",
            Self::Conflict => "conflict",
            Self::Cell { .. } => "invalid_cell",
            _ => "invalid_proposal",
        }
    }
}

pub fn fingerprint(project: &Project) -> Result<String, ProjectError> {
    project.validate()?;
    let bytes = serde_json::to_vec(project).map_err(|e| ProjectError::Json(e.to_string()))?;
    if bytes.len() > MAX_PROJECT_BYTES {
        return Err(ProjectError::TooLarge);
    }
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

/// Consume an owned snapshot so no partial edits can escape on failure.
pub fn propose(
    mut project: Project,
    map_id: String,
    expected: Option<&str>,
    changes: Vec<CellChange>,
) -> Result<(Project, Proposal), ProposalError> {
    if !(1..=MAX_PATCH_CHANGES).contains(&changes.len()) {
        return Err(ProposalError::Changes);
    }
    let before = fingerprint(&project)?;
    if let Some(expected) = expected {
        if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(ProposalError::BadHash);
        }
        if !expected.eq_ignore_ascii_case(&before) {
            return Err(ProposalError::Conflict);
        }
    }
    let map = project
        .maps
        .iter_mut()
        .find(|map| map.id == map_id)
        .ok_or(ProposalError::NoMap)?;
    let mut coordinates = HashSet::with_capacity(changes.len());
    let mut deltas = Vec::with_capacity(changes.len());
    for CellChange { row, col, value } in changes {
        if !coordinates.insert((row, col)) {
            return Err(ProposalError::Changes);
        }
        let previous = *map
            .values
            .get(row)
            .and_then(|r| r.get(col))
            .filter(|_| value.is_finite() && value >= map.min && value <= map.max)
            .ok_or(ProposalError::Cell { row, col })?;
        deltas.push(Delta {
            row,
            col,
            previous,
            value,
        });
    }
    for change in &deltas {
        map.values[change.row][change.col] = change.value;
    }
    let after = fingerprint(&project)?;
    Ok((
        project,
        Proposal {
            schema_version: 1,
            artifact_type: "wraith-map-proposal".into(),
            provenance: "synthetic-demo".into(),
            original_project_sha256: before,
            project_sha256: after,
            map_id,
            changes: deltas,
            vehicle_written: false,
            applied: false,
        },
    ))
}

impl Proposal {
    pub fn parse(text: &str) -> Result<Self, ProposalError> {
        let body = text.strip_prefix('\u{feff}').unwrap_or(text).trim_start();
        if text.len() > MAX_PROPOSAL_BYTES || !body.starts_with('{') {
            return Err(ProposalError::InvalidInput);
        }
        serde_json::from_str(body).map_err(ProposalError::Json)
    }

    /// Return a freshly computed diff, with no privileged action on approval.
    /// Neither the stated old values nor the proposed hash are trusted.
    pub fn review(&self, project: Project) -> Result<Self, ProposalError> {
        if self.schema_version != 1
            || self.artifact_type != "wraith-map-proposal"
            || self.provenance != "synthetic-demo"
            || self.vehicle_written
            || self.applied
        {
            return Err(ProposalError::Inconsistent);
        }
        let changes = self
            .changes
            .iter()
            .map(|d| CellChange {
                row: d.row,
                col: d.col,
                value: d.value,
            })
            .collect();
        let (_, checked) = propose(
            project,
            self.map_id.clone(),
            Some(&self.original_project_sha256),
            changes,
        )?;
        if &checked != self {
            return Err(ProposalError::Inconsistent);
        }
        Ok(checked)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::demo;
    fn proposal() -> Proposal {
        let project = demo::project();
        let map_id = project.maps[0].id.clone();
        propose(
            project,
            map_id,
            None,
            vec![
                CellChange {
                    row: 0,
                    col: 0,
                    value: 51.248178375505404,
                },
                CellChange {
                    row: 1,
                    col: 2,
                    value: 50.25,
                },
            ],
        )
        .unwrap()
        .1
    }

    #[test]
    fn external_diff_is_rebuilt_from_the_users_project() {
        let p = proposal();
        let body = serde_json::to_string(&p).unwrap();
        assert_eq!(
            Proposal::parse(&body)
                .unwrap()
                .review(demo::project())
                .unwrap(),
            p
        );
        assert!(Proposal::parse(&body.replacen('{', r#"{"applied":true,"#, 1)).is_err());
        assert!(Proposal::parse(&body.replacen('{', r#"{"path":"unexpected","#, 1)).is_err());
        assert!(Proposal::parse(&" ".repeat(MAX_PROPOSAL_BYTES + 1)).is_err());
        let mut other = demo::project();
        other.name.push('!');
        assert!(matches!(p.review(other), Err(ProposalError::Conflict)));
    }
    #[test]
    fn altered_before_after_or_origin_is_rejected() {
        for mutate in [
            (|p: &mut Proposal| p.changes[0].previous += 1.) as fn(&mut Proposal),
            |p| p.changes[1].value += 1.,
            |p| p.applied = true,
            |p| p.vehicle_written = true,
            |p| p.changes.push(p.changes[0].clone()),
            |p| p.project_sha256 = "1".repeat(64),
            |p| p.provenance = "factory".into(),
            |p| p.artifact_type = "different".into(),
            |p| p.schema_version = 2,
        ] {
            let mut p = proposal();
            mutate(&mut p);
            assert!(p.review(demo::project()).is_err());
        }
    }
}
