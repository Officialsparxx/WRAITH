import { useState } from 'react';
import { ArrowDownToLine, ChevronDown, FlaskConical, Play, RotateCcw } from 'lucide-react';
import { downloadFile } from '../ui/download';
import {
  advance,
  availableFaults,
  exercises,
  faults,
  fields,
  nextLabel,
  phases,
  report,
  trial,
  type Exercise,
  type Fault,
} from './writeLab';

const help: Record<Exercise, string> = {
  clear:
    'Clearing diagnostic information can erase freeze frames and reset readiness monitors. Saving a report preserves evidence only.',
  control:
    'A virtual indicator runs for one simulated step. Check that it releases after the timer expires.',
  setting:
    'Change a fictional option from A to B. Check all adjacent values and reverse the change.',
  calibration:
    'Change two bytes inside an eight-byte toy image. Check both the intended changes and the untouched bytes.',
  program:
    'Compare a complete eight-byte toy image before and after a simulated replacement. Practice recovery after an interrupted change.',
};

export default function WriteLab({ busy = false }: { busy?: boolean }) {
  const [t, set] = useState(() => trial());
  const before = fields(t.baseline);
  const target = fields(t.proposed);
  const after = t.observed ? fields(t.observed) : null;
  const next = nextLabel(t);
  return (
    <details className="saved-evidence link-review">
      <summary>
        <FlaskConical size={15} /> Write rehearsal <span className="tag">Simulation only</span>
        <ChevronDown size={14} />
      </summary>
      <section className="diag-panel" aria-label="Write simulation">
        <p>
          Everything here runs in memory on a fictional controller. No port, vehicle data or
          firmware files are used. Changing either selection starts a fresh example.
        </p>
        <div className="diag-row">
          <label className="diag-field grow">
            Exercise
            <select
              value={t.exercise}
              disabled={busy}
              onChange={(e) => set(trial(e.target.value as Exercise))}
            >
              {Object.entries(exercises).map(([id, label]) => (
                <option value={id} key={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="diag-field grow">
            Simulated outcome
            <select
              value={t.fault}
              disabled={busy}
              onChange={(e) => set(trial(t.exercise, e.target.value as Fault))}
            >
              {availableFaults(t.exercise).map((f) => (
                <option value={f} key={f}>
                  {faults[f]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="diag-caution">{help[t.exercise]}</p>
        <div className="diag-evidence">
          <div className="diag-meta">
            <span className="tag">Synthetic</span>
            <span>0 vehicle commands</span>
          </div>
          <p role="status">
            <strong>{phases[t.phase]}</strong>
          </p>
          <div
            className="vpw-stream lab-table"
            tabIndex={0}
            role="region"
            aria-label="Mock comparison"
          >
            <table>
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Baseline</th>
                  <th>Proposed</th>
                  <th>Last observation</th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(before) as (keyof typeof before)[]).map((k) => (
                  <tr key={k}>
                    <td>{k}</td>
                    <td>{before[k]}</td>
                    <td className={target[k] !== before[k] ? 'lab-changed' : undefined}>
                      {target[k]}
                    </td>
                    <td className={after && after[k] !== before[k] ? 'lab-changed' : undefined}>
                      {after?.[k] ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!!t.journal.length && (
            <ol className="lab-journal">
              {t.journal.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          )}
          <div className="diag-row">
            {next && (
              <button
                className="button primary"
                type="button"
                disabled={busy}
                onClick={() => set(advance(t))}
              >
                <Play size={14} /> {next}
              </button>
            )}
            <button
              className="button small"
              type="button"
              disabled={busy}
              onClick={() => set(trial(t.exercise, t.fault))}
            >
              <RotateCcw size={14} /> Reset example
            </button>
            <button
              className="button small"
              type="button"
              disabled={busy || !t.journal.length}
              onClick={() =>
                downloadFile(
                  'wraith-synthetic-' + t.exercise + '-' + t.fault + '.json',
                  JSON.stringify(report(t), null, 2) + '\n',
                  'application/json',
                )
              }
            >
              <ArrowDownToLine size={14} /> Save rehearsal
            </button>
          </div>
        </div>
        <p className="fine-print">
          The comparison and reversal apply only to this mock. Actual controller identification,
          backup, programming and recovery remain unverified.
        </p>
      </section>
    </details>
  );
}
