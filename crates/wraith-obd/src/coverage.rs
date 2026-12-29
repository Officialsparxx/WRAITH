//! A histogram of sequential RPM and manifold pressure readings. These
//! bins are display ranges, unrelated to any real or synthetic map axes.
//! Only called after the session has passed the full log review.
use crate::logging::SessionLog;
use serde::Serialize;
use std::collections::BTreeMap;

const RPM: &[u16] = &[
    0, 500, 750, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 6000, 7000,
];
const MAP_KPA: &[u16] = &[0, 20, 30, 40, 50, 65, 80, 95, 110, 130, 150, 175, 200, 225];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bin {
    pub rpm_lower: u16,
    pub map_kpa_lower: u16,
    pub count: u32,
    pub first_cycle: u32,
    pub last_cycle: u32,
    pub max_separation_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub rpm_lower_bounds: &'static [u16],
    pub map_kpa_lower_bounds: &'static [u16],
    pub pairs: u32,
    pub cycles_missing_pair: u32,
    pub partial_cycle_excluded: bool,
    pub min_separation_ms: Option<u64>,
    pub max_separation_ms: Option<u64>,
    pub occupied: Vec<Bin>,
    pub basis: &'static str,
}

fn lower(edges: &[u16], value: f64) -> u16 {
    let index = edges.partition_point(|edge| f64::from(*edge) <= value);
    edges[index.saturating_sub(1)]
}

pub(crate) fn summarize(log: &SessionLog) -> Option<Coverage> {
    let pids = &log.header.active_pids;
    let rpm = pids.iter().position(|&pid| pid == 12)?;
    let map = pids.iter().position(|&pid| pid == 11)?;
    let mut cycles = log.observations.chunks_exact(pids.len());
    let mut bins = BTreeMap::new();
    let mut pairs = 0;
    let mut min_separation = None;
    let mut max_separation = None;
    for observations in &mut cycles {
        let speed = &observations[rpm];
        let pressure = &observations[map];
        let (Some(x), Some(y)) = (speed.value, pressure.value) else {
            continue;
        };
        let separation = speed.elapsed_ms.abs_diff(pressure.elapsed_ms);
        let col = lower(RPM, x);
        let row = lower(MAP_KPA, y);
        let bin = bins.entry((row, col)).or_insert(Bin {
            rpm_lower: col,
            map_kpa_lower: row,
            first_cycle: speed.cycle,
            last_cycle: speed.cycle,
            count: 0,
            max_separation_ms: 0,
        });
        bin.count += 1;
        bin.last_cycle = speed.cycle;
        bin.max_separation_ms = bin.max_separation_ms.max(separation);
        min_separation = Some(separation.min(min_separation.unwrap_or(separation)));
        max_separation = Some(separation.max(max_separation.unwrap_or(separation)));
        pairs += 1;
    }
    Some(Coverage {
        rpm_lower_bounds:RPM,
        map_kpa_lower_bounds:MAP_KPA,
        pairs,
        cycles_missing_pair:log.summary.completed_cycles-pairs,
        partial_cycle_excluded:!cycles.remainder().is_empty(),
        min_separation_ms:min_separation,
        max_separation_ms:max_separation,
        occupied:bins.into_values().collect(),
        basis: "Sequential PID 12 (rpm) and PID 11 (kPa absolute) in complete cycles. Separation uses elapsed receipt times. Lower bounds are inclusive. Counts describe this log only and cannot validate calibration cells.",
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{replay::ReplayRequest, review::review};
    use serde_json::json;
    use std::sync::atomic::AtomicBool;

    fn log(scenario: &str, pids: &[u8]) -> SessionLog {
        let request: ReplayRequest = serde_json::from_value(json!({
            "scenario":scenario,"config":{"cycles":12,"pids":pids}
        }))
        .unwrap();
        request.collect(&AtomicBool::new(false)).unwrap()
    }

    #[test]
    fn edges_accept_zero_and_last_bucket_and_assign_exact_boundaries() {
        assert_eq!(lower(RPM, 0.), 0);
        assert_eq!(lower(RPM, 749.75), 500);
        assert_eq!(lower(RPM, 750.), 750);
        assert_eq!(lower(RPM, 16383.75), 7000);
        assert_eq!(lower(MAP_KPA, 255.), 225);
        let coverage = review(&log("vpw-key-on", &[11, 12]))
            .unwrap()
            .coverage
            .unwrap();
        assert_eq!(coverage.pairs, 12);
        assert_eq!(coverage.occupied.len(), 1);
        assert_eq!(coverage.occupied[0].rpm_lower, 0);
        assert_eq!(coverage.occupied[0].map_kpa_lower, 95);
        assert_eq!(coverage.occupied[0].count, 12);
        assert_eq!(coverage.occupied[0].first_cycle, 1);
        assert_eq!(coverage.occupied[0].last_cycle, 12);
    }

    #[test]
    fn pairs_only_within_complete_cycles_with_both_readings() {
        assert!(review(&log("vpw", &[12, 5])).unwrap().coverage.is_none());
        let log = log("vpw-missing", &[11, 5, 12, 6, 17]);
        let stats = review(&log).unwrap().coverage.unwrap();
        let (cycles, remainder) = log.observations.as_chunks::<5>();
        assert!(remainder.is_empty());
        let accepted: Vec<_> = cycles
            .iter()
            .filter(|row| row[0].value.is_some() && row[2].value.is_some())
            .collect();
        assert_eq!(stats.pairs as usize, accepted.len());
        assert!(stats.cycles_missing_pair > 0);
        assert_eq!(stats.pairs + stats.cycles_missing_pair, 12);
        assert_eq!(
            stats.occupied.iter().map(|b| b.count).sum::<u32>(),
            stats.pairs
        );
        assert_eq!(
            stats.max_separation_ms,
            accepted
                .iter()
                .map(|row| row[2].elapsed_ms - row[0].elapsed_ms)
                .max()
        );
        let partial = review(&self::log("vpw-corrupt", &[12, 11, 5, 6]))
            .unwrap()
            .coverage
            .unwrap();
        assert_eq!(partial.pairs, 0);
        assert!(partial.partial_cycle_excluded);
        assert_eq!(partial.max_separation_ms, None);
    }
}
