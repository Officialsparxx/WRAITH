// Intentionally a closed, in-memory exercise. No device APIs, supplied
// images, vehicle addresses, wire messages or translations into commands.
export const exercises = {
  clear: 'Clear diagnostic information',
  control: 'Temporary indicator control',
  setting: 'Change a configuration value',
  calibration: 'Replace a calibration block',
  program: 'Replace a simulated image',
};
export const faults = {
  none: 'Normal completion',
  identity: 'Wrong controller identity',
  power: 'Unstable supply',
  backup: 'Two baseline reads disagree',
  refused: 'Controller refuses the change',
  timeout: 'Reply lost after the change',
  interrupted: 'Interrupted partway through',
  mismatch: 'Acknowledged, different result',
  restore: 'Restoration fails verification',
};
export type Exercise = keyof typeof exercises;
export type Fault = keyof typeof faults;
type Phase =
  | 'start'
  | 'blocked'
  | 'ready'
  | 'uncertain'
  | 'sent'
  | 'refused'
  | 'observed'
  | 'mismatch'
  | 'restoring'
  | 'recovered'
  | 'failed'
  | 'cleared';
interface Model {
  id: string;
  codes: string[];
  freeze: string | null;
  monitors: 'complete' | 'incomplete';
  indicator: boolean;
  setting: string;
  cells: number[];
}
export interface Trial {
  exercise: Exercise;
  fault: Fault;
  phase: Phase;
  baseline: Model;
  proposed: Model;
  observed: Model | null;
  actual: Model;
  trustedCopy: Model | null;
  journal: string[];
}
export const phases: Record<Phase, string> = {
  start: 'Ready for simulation',
  blocked: 'Blocked before change',
  ready: 'Two matching baseline reads',
  uncertain: 'Unknown outcome · do not repeat',
  sent: 'Acknowledged · readback required',
  refused: 'Refused · no retry',
  observed: 'Matched · reversal pending',
  mismatch: 'Readback mismatch',
  restoring: 'Reversal pending verification',
  recovered: 'Original state verified in simulation',
  failed: 'Verification failed · stop',
  cleared: 'Reset observed · history cannot be restored',
};
export function availableFaults(exercise: Exercise) {
  return (Object.keys(faults) as Fault[]).filter((f) => {
    if (f === 'interrupted') return exercise === 'program' || exercise === 'calibration';
    if (f === 'restore') return exercise !== 'clear';
    return true;
  });
}

function updated(base: Model, action: Exercise): Model {
  const value = structuredClone(base);
  switch (action) {
    case 'clear':
      value.codes = [];
      value.freeze = null;
      value.monitors = 'incomplete';
      break;
    case 'control':
      value.indicator = true;
      break;
    case 'setting':
      value.setting = 'B';
      break;
    case 'program':
      value.cells = [17, 65, 34, 2, 48, 5, 6, 201];
      break;
    case 'calibration':
      value.cells.splice(4, 2, 48, 5);
      break;
  }
  return value;
}

export function trial(exercise: Exercise = 'clear', fault: Fault = 'none'): Trial {
  if (!availableFaults(exercise).includes(fault))
    throw new Error('Fault does not apply to this exercise.');
  const baseline: Model = {
    id: 'MOCK-7',
    codes: ['P0300'],
    freeze: 'Example snapshot · 860 rpm',
    monitors: 'complete',
    indicator: false,
    setting: 'A',
    cells: [12, 25, 34, 2, 32, 4, 6, 200],
  };
  return {
    exercise,
    fault,
    baseline,
    proposed: updated(baseline, exercise),
    observed: null,
    trustedCopy: null,
    actual: structuredClone(baseline),
    phase: 'start',
    journal: [],
  };
}

// The displayed values represent reads. Internal simulated state is hidden
// while an acknowledgement, independent read or reversal is outstanding.
export function fields(model: Model) {
  return {
    Target: model.id,
    Codes: model.codes.join(', ') || 'None',
    'Freeze frame': model.freeze ?? 'Absent',
    Monitors: model.monitors,
    Indicator: model.indicator ? 'On' : 'Off',
    Setting: model.setting,
    'Toy bytes': model.cells.map((n) => n.toString(16).toUpperCase().padStart(2, '0')).join(' '),
  };
}
function same(a: Model, b: Model) {
  return (
    a.id === b.id &&
    a.setting === b.setting &&
    a.monitors === b.monitors &&
    a.indicator === b.indicator &&
    a.freeze === b.freeze &&
    a.codes.length === b.codes.length &&
    a.codes.every((item, i) => item === b.codes[i]) &&
    a.cells.length === b.cells.length &&
    a.cells.every((n, i) => n === b.cells[i])
  );
}
export function nextLabel({ phase, exercise }: Trial) {
  switch (phase) {
    case 'start':
      return 'Check mock baseline';
    case 'ready':
      return 'Apply in simulation';
    case 'uncertain':
    case 'sent':
      return 'Read mock state';
    case 'mismatch':
    case 'observed':
      return exercise === 'control' ? 'Expire simulated timer' : 'Restore mock baseline';
    case 'restoring':
      return 'Verify reversal';
    default:
      return null;
  }
}
export function advance(t: Trial): Trial {
  const { phase, exercise, fault, baseline, proposed, actual } = t;
  const next = (phase: Phase, message: string, changes: Partial<Trial> = {}): Trial => ({
    ...t,
    ...changes,
    phase,
    journal: [...t.journal, message],
  });
  switch (phase) {
    case 'start': {
      const first = structuredClone(actual);
      const second = structuredClone(actual);
      if (fault === 'identity') second.id = 'MOCK-8';
      if (fault === 'backup') second.cells[2]++;
      if (first.id !== baseline.id || second.id !== baseline.id)
        return next('blocked', 'Target changed between reads. No simulated change.');
      if (fault === 'power') return next('blocked', 'Supply check failed. No simulated change.');
      if (!same(first, second) || !same(first, baseline))
        return next('blocked', 'Baseline reads differ. Evidence rejected.');
      return next(
        'ready',
        'Target and supply checks passed. Two matching copies retained in memory.',
        { observed: second, trustedCopy: first },
      );
    }
    case 'ready': {
      if (
        !t.trustedCopy ||
        !same(t.trustedCopy, baseline) ||
        !same(actual, baseline) ||
        !same(proposed, updated(baseline, exercise))
      )
        return next('blocked', 'State or plan changed after preflight.');
      if (fault === 'refused') return next('refused', 'Mock refused. No automatic retry.');
      const changed = structuredClone(proposed);
      if (fault === 'interrupted') {
        const position = changed.cells.findIndex((v, i) => v !== baseline.cells[i]);
        const partial = structuredClone(baseline);
        partial.cells[position] = changed.cells[position];
        return next('uncertain', 'Connection lost during the change. A fresh read is required.', {
          actual: partial,
          observed: null,
        });
      }
      if (fault === 'mismatch') {
        if (exercise === 'clear') changed.codes = ['P0300'];
        else if (exercise === 'control') changed.indicator = false;
        else if (exercise === 'setting') changed.setting = 'C';
        else changed.cells[0] ^= 1;
      }
      const lost = fault === 'timeout';
      return next(
        lost ? 'uncertain' : 'sent',
        lost
          ? 'No reply. Do not repeat the operation.'
          : 'Acknowledged. An independent comparison is still required.',
        { actual: changed, observed: null },
      );
    }
    case 'sent':
    case 'uncertain': {
      const observed = structuredClone(actual);
      if (observed.id !== baseline.id)
        return next('failed', 'Readback has a different identity. Stop.', { observed });
      const match = same(observed, proposed);
      if (exercise === 'clear')
        return next(
          match ? 'cleared' : 'failed',
          (match ? 'Reset observed.' : 'Reset result differs.') +
            ' The saved history is evidence only. It cannot restore monitor status or a freeze frame.',
          { observed },
        );
      return next(
        match ? 'observed' : 'mismatch',
        match
          ? 'All fields match, including unchanged bytes.'
          : 'The readback differs. Retain the baseline and stop further changes.',
        { observed },
      );
    }
    case 'mismatch':
    case 'observed': {
      if (
        !t.observed ||
        !same(t.observed, actual) ||
        !t.trustedCopy ||
        !same(baseline, t.trustedCopy)
      )
        return next('failed', 'Mock changed before reversal. Stop.');
      const restored =
        exercise === 'control'
          ? { ...structuredClone(actual), indicator: false }
          : structuredClone(baseline);
      if (fault === 'restore') {
        if (exercise === 'control') restored.indicator = true;
        else if (exercise === 'setting') restored.setting = 'B';
        else restored.cells[5]++;
      }
      return next(
        'restoring',
        exercise === 'control'
          ? 'The simulated one-step timer expired. Check indicator release.'
          : 'A mock reversal was attempted. A final read is required.',
        { actual: restored, observed: null },
      );
    }
    case 'restoring': {
      const observed = structuredClone(actual);
      const match = same(observed, baseline);
      return next(
        match ? 'recovered' : 'failed',
        match
          ? 'All original fields match after reversal.'
          : 'Reversal did not match the baseline. Stop here and preserve both copies.',
        { observed },
      );
    }
    default:
      return t;
  }
}

export function report({ exercise, fault, phase, journal, baseline, proposed, observed }: Trial) {
  return {
    schemaVersion: 1,
    artifactType: 'wraith-write-rehearsal',
    provenance: 'synthetic',
    hardwareVerified: false,
    vehicleCommandsSent: 0,
    exercise,
    fault,
    phase,
    journal,
    baseline,
    proposed,
    observed,
  };
}
