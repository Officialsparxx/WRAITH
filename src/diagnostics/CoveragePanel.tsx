import { useState } from 'react';
import { Grid3X3 } from 'lucide-react';
import { heatColor, heatText } from '../ui/palette';
import type { Report, Coverage } from './types';

type Bin = Coverage['occupied'][number];
function range(edges: number[], low: number) {
  const high = edges[edges.indexOf(low) + 1];
  return high === undefined ? low + '+' : low + ' – <' + high;
}

function visible(edges: number[], used: number[], all: boolean) {
  if (all) return edges;
  const start = Math.max(0, edges.indexOf(Math.min(...used)) - 1);
  return edges.slice(start, Math.max(start + 5, edges.indexOf(Math.max(...used)) + 2));
}

export default function CoveragePanel({ report }: { report: Report }) {
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState<Bin>();
  const c = report.coverage;
  if (!c || !c.pairs)
    return (
      <section className="panel diag-panel">
        <div className="panel-head">
          <h2>
            <Grid3X3 size={17} />
            RPM and pressure coverage
          </h2>
          <span className="tag">Unavailable</span>
        </div>
        <p className="panel-intro">
          Coverage requires both engine speed and manifold absolute pressure in a complete polling
          cycle.{' '}
          {c
            ? 'No complete cycle had both valid readings.'
            : 'This log did not include both channels.'}
        </p>
      </section>
    );
  const cols = visible(
    c.rpmLowerBounds,
    c.occupied.map((b) => b.rpmLower),
    all,
  );
  const rows = visible(
    c.mapKpaLowerBounds,
    c.occupied.map((b) => b.mapKpaLower),
    all,
  ).reverse();
  const peak = Math.max(...c.occupied.map((b) => b.count));
  const focus = selected ?? c.occupied.find((b) => b.count === peak)!;
  const gap =
    c.minSeparationMs === c.maxSeparationMs
      ? c.maxSeparationMs
      : c.minSeparationMs + '–' + c.maxSeparationMs;
  const label = (b: Bin) =>
    range(c.rpmLowerBounds, b.rpmLower) +
    ' rpm · ' +
    range(c.mapKpaLowerBounds, b.mapKpaLower) +
    ' kPa';
  return (
    <section className="panel diag-panel coverage-panel">
      <div className="panel-head">
        <h2>
          <Grid3X3 size={17} />
          RPM and pressure coverage{' '}
          <span className="tag">
            {report.provenance === 'scripted-replay' ? 'Rehearsal' : 'Diagnostic log'}
          </span>
        </h2>
        <label>
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          Show full range
        </label>
      </div>
      <div className="diag-meta">
        <span>{c.pairs} paired cycles</span>
        <span>{c.cyclesMissingPair} missing pairs</span>
        <span>Readings received {gap} ms apart</span>
        {c.partialCycleExcluded && <span>Partial cycle excluded</span>}
      </div>
      <div className="coverage-layout">
        <div className="coverage-scroll">
          <table aria-label="Cycles by engine speed and manifold absolute pressure">
            <thead>
              <tr>
                <th scope="col">kPa ↓ / rpm →</th>
                {cols.map((col) => (
                  <th key={col} scope="col">
                    {col}+
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row}>
                  <th scope="row">{row}+</th>
                  {cols.map((col) => {
                    const bin = c.occupied.find((b) => b.rpmLower === col && b.mapKpaLower === row);
                    if (!bin)
                      return (
                        <td key={col} className="coverage-empty">
                          <span className="visually-hidden">No pair</span>
                        </td>
                      );
                    const level = bin.count / peak;
                    return (
                      <td key={col}>
                        <button
                          type="button"
                          style={{ background: heatColor(level), color: heatText(level) }}
                          aria-label={label(bin) + ' · ' + bin.count + ' cycles'}
                          aria-pressed={bin === focus}
                          onClick={() => setSelected(bin)}
                          title={label(bin)}
                        >
                          {bin.count}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="coverage-readout" role="status">
          <span className="eyebrow">Selected range</span>
          <strong>{label(focus)}</strong>
          <p>
            {focus.count} {focus.count === 1 ? 'pair' : 'pairs'} ·{' '}
            {focus.firstCycle === focus.lastCycle
              ? 'cycle ' + focus.firstCycle
              : 'first cycle ' + focus.firstCycle + ' · last cycle ' + focus.lastCycle}
          </p>
          <p>Largest separation · {focus.maxSeparationMs} ms</p>
          <p className="fine-print">
            Each number counts complete cycles with both readings. Blank ranges have no pairs. Axis
            labels mark the lower edge of each range.
          </p>
        </div>
      </div>
      <p className="fine-print">
        The adapter reads these channels separately. Conditions can change between replies. These
        ranges describe the log only and cannot verify any calibration cell.
      </p>
    </section>
  );
}
