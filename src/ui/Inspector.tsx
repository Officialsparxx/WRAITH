import { memo, useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpDown,
  Blend,
  Grid3x3,
  Minus,
  Percent,
  Plus,
  RotateCcw,
  Waves,
} from 'lucide-react';
import type { CalibrationMap } from '../domain';
import {
  formatValue,
  rangeCols,
  rangeCount,
  rangeRows,
  rangeStats,
  type TableOperation,
} from '../editor/tableOps';
import { selectionRange, type Selection } from '../editor/selection';

interface Props {
  map: CalibrationMap;
  baseline?: CalibrationMap;
  changed: boolean[][] | null;
  selection: Selection;
  decimals: number;
  step: number;
  onStepChange: (step: number) => void;
  onApply: (operation: TableOperation, label: string) => void;
  onError: (message: string) => void;
  /** Baseline is another project file rather than the loaded project. */
  comparing?: boolean;
}

function numberFrom(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? NaN : Number(trimmed.replace(/^([-+]?\d*),(\d+)$/, '$1.$2'));
}

function Inspector({
  map,
  baseline,
  changed,
  selection,
  decimals,
  step,
  onStepChange,
  onApply,
  onError,
  comparing = false,
}: Props) {
  const range = selectionRange(selection);
  const { focus } = selection;
  const count = rangeCount(range);
  const value = map.values[focus.row][focus.col];
  const original = changed?.[focus.row]?.[focus.col]
    ? baseline?.values[focus.row][focus.col]
    : undefined;
  const stats = count > 1 ? rangeStats(map, range) : null;
  let changedInRange = 0;
  if (changed)
    for (let r = range.top; r <= range.bottom; r++)
      for (let c = range.left; c <= range.right; c++) if (changed[r][c]) changedInRange += 1;

  const [setDraft, setSetDraft] = useState(String(value));
  const [stepDraft, setStepDraft] = useState(String(step));
  const [percent, setPercent] = useState('2');
  useEffect(() => setSetDraft(String(value)), [value, map.id, focus.row, focus.col]);
  useEffect(() => setStepDraft(String(step)), [step]);

  const target = count > 1 ? `${count} cells` : 'cell';
  const commitStep = () => {
    const next = numberFrom(stepDraft);
    if (Number.isFinite(next) && next > 0) onStepChange(next);
    else {
      setStepDraft(String(step));
      onError('The step must be a number greater than zero.');
    }
  };
  const run = (operation: TableOperation, label: string) => onApply(operation, label);
  // Mouse clicks on operation buttons leave keyboard focus in the table; Tab still reaches them.
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();

  return (
    <aside className="panel inspector" aria-label="Cell inspector and table operations">
      <section className="inspector-section">
        <div className="panel-head">
          <h2>Selection</h2>
          <span className="tag">
            {count > 1 ? `${rangeCols(range)} × ${rangeRows(range)}` : '1 cell'}
          </span>
        </div>
        <div className="active-value">
          <strong>{formatValue(value, decimals)}</strong>
          <span>{map.unit}</span>
        </div>
        <dl className="coords">
          <div>
            <dt>{map.xAxis.name}</dt>
            <dd>
              {map.xAxis.values[focus.col].toLocaleString()} <small>{map.xAxis.unit}</small>
            </dd>
          </div>
          <div>
            <dt>{map.yAxis.name}</dt>
            <dd>
              {map.yAxis.values[focus.row].toLocaleString()} <small>{map.yAxis.unit}</small>
            </dd>
          </div>
          {original !== undefined && (
            <div className="was">
              <dt>{comparing ? 'Comparison' : 'Original'}</dt>
              <dd>
                {formatValue(original, decimals)}{' '}
                <small>
                  ({value - original > 0 ? '+' : '−'}
                  {formatValue(Math.abs(value - original), decimals)})
                </small>
              </dd>
            </div>
          )}
        </dl>
        {stats && (
          <dl className="stats">
            <div>
              <dt>Min</dt>
              <dd>{formatValue(stats.min, decimals)}</dd>
            </div>
            <div>
              <dt>Mean</dt>
              <dd>{formatValue(stats.mean, decimals)}</dd>
            </div>
            <div>
              <dt>Max</dt>
              <dd>{formatValue(stats.max, decimals)}</dd>
            </div>
          </dl>
        )}
      </section>

      <section className="inspector-section">
        <div className="panel-head">
          <h2>Edit</h2>
          <span className="hint">Applies to {target}</span>
        </div>
        <form
          className="op-row"
          onSubmit={(event) => {
            event.preventDefault();
            const next = numberFrom(setDraft);
            if (!Number.isFinite(next)) onError('Enter a number to set.');
            else run({ kind: 'set', value: next }, count > 1 ? `Set ${count} cells` : 'Set cell');
          }}
        >
          <label htmlFor="op-set">Set</label>
          <div className="field-with-unit">
            <input
              id="op-set"
              inputMode="decimal"
              value={setDraft}
              onChange={(event) => setSetDraft(event.target.value)}
              aria-describedby="op-limits"
            />
            <span>{map.unit}</span>
          </div>
          <button type="submit" className="button small primary">
            Apply
          </button>
        </form>
        <div className="op-row">
          <label htmlFor="op-step">Step</label>
          <div className="stepper">
            <button
              type="button"
              className="icon-button"
              onMouseDown={keepFocus}
              aria-label={`Lower ${target} by ${step}`}
              title="Lower by step (−)"
              onClick={() => run({ kind: 'offset', delta: -step }, `Lowered by ${step}`)}
            >
              <Minus size={15} />
            </button>
            <input
              id="op-step"
              inputMode="decimal"
              value={stepDraft}
              onChange={(event) => setStepDraft(event.target.value)}
              onBlur={commitStep}
              onKeyDown={(event) => {
                if (event.key === 'Enter') commitStep();
              }}
            />
            <button
              type="button"
              className="icon-button"
              onMouseDown={keepFocus}
              aria-label={`Raise ${target} by ${step}`}
              title="Raise by step (+)"
              onClick={() => run({ kind: 'offset', delta: step }, `Raised by ${step}`)}
            >
              <Plus size={15} />
            </button>
          </div>
        </div>
        <form
          className="op-row"
          onSubmit={(event) => {
            event.preventDefault();
            const next = numberFrom(percent);
            if (!Number.isFinite(next)) onError('Enter a percentage, such as 2 or -1.5.');
            else run({ kind: 'scale', percent: next }, `Scaled ${next > 0 ? '+' : ''}${next}%`);
          }}
        >
          <label htmlFor="op-scale">Scale</label>
          <div className="field-with-unit">
            <input
              id="op-scale"
              inputMode="decimal"
              value={percent}
              onChange={(event) => setPercent(event.target.value)}
            />
            <Percent size={13} aria-hidden="true" />
          </div>
          <button type="submit" className="button small">
            Apply
          </button>
        </form>
        <div className="op-grid" role="group" aria-label="Interpolate and smooth">
          <button
            type="button"
            className="op-button"
            onMouseDown={keepFocus}
            disabled={rangeCols(range) < 3}
            title="Linear between the left and right columns, using X breakpoints"
            onClick={() =>
              run({ kind: 'interpolate', direction: 'horizontal' }, 'Interpolated horizontally')
            }
          >
            <ArrowLeftRight size={15} />
            Horizontal
          </button>
          <button
            type="button"
            className="op-button"
            onMouseDown={keepFocus}
            disabled={rangeRows(range) < 3}
            title="Linear between the top and bottom rows, using Y breakpoints"
            onClick={() =>
              run({ kind: 'interpolate', direction: 'vertical' }, 'Interpolated vertically')
            }
          >
            <ArrowUpDown size={15} />
            Vertical
          </button>
          <button
            type="button"
            className="op-button"
            onMouseDown={keepFocus}
            disabled={rangeRows(range) < 3 && rangeCols(range) < 3}
            title="Bilinear from the four corner cells"
            onClick={() =>
              run({ kind: 'interpolate', direction: 'bilinear' }, 'Interpolated in 2D')
            }
          >
            <Grid3x3 size={15} />
            2D
          </button>
          <button
            type="button"
            className="op-button"
            onMouseDown={keepFocus}
            title="3 × 3 weighted average of each selected cell"
            onClick={() => run({ kind: 'smooth' }, 'Smoothed')}
          >
            <Waves size={15} />
            Smooth
          </button>
          <button
            type="button"
            className="op-button wide"
            onMouseDown={keepFocus}
            disabled={!changedInRange || !baseline}
            title={
              comparing
                ? "Copy the comparison file's values into the selected cells"
                : 'Restore the selected cells to their values when the project was loaded'
            }
            onClick={() =>
              baseline &&
              run(
                { kind: 'revert', baseline: baseline.values },
                comparing ? 'Copied from comparison' : 'Restored originals',
              )
            }
          >
            <RotateCcw size={15} />
            {comparing
              ? changedInRange
                ? `Use ${changedInRange} from comparison`
                : 'Use comparison values'
              : changedInRange
                ? `Revert ${changedInRange} changed`
                : 'Revert selection'}
          </button>
        </div>
        <p className="op-limits" id="op-limits">
          <Blend size={13} aria-hidden="true" />
          Limits {map.min} to {map.max} {map.unit}. Results outside them are rejected, never
          clamped.
        </p>
      </section>

      <details className="inspector-section shortcuts">
        <summary>Keyboard</summary>
        <dl>
          <div>
            <dt>
              <kbd>←</kbd>
              <kbd>→</kbd>
              <kbd>↑</kbd>
              <kbd>↓</kbd>
            </dt>
            <dd>Move · Shift extends · Ctrl jumps</dd>
          </div>
          <div>
            <dt>
              <kbd>0–9</kbd> <kbd>Enter</kbd>
            </dt>
            <dd>Type a value · Enter applies to selection</dd>
          </div>
          <div>
            <dt>
              <kbd>+</kbd> <kbd>−</kbd>
            </dt>
            <dd>Step selection up or down</dd>
          </div>
          <div>
            <dt>
              <kbd>Ctrl</kbd> <kbd>C</kbd> / <kbd>V</kbd>
            </dt>
            <dd>Copy or paste with spreadsheets</dd>
          </div>
          <div>
            <dt>
              <kbd>Ctrl</kbd> <kbd>Z</kbd> / <kbd>Y</kbd>
            </dt>
            <dd>Undo or redo</dd>
          </div>
          <div>
            <dt>
              <kbd>F2</kbd>
            </dt>
            <dd>Edit, including negative values</dd>
          </div>
          <div>
            <dt>
              <kbd>Shift</kbd>/<kbd>Ctrl</kbd> <kbd>Space</kbd>
            </dt>
            <dd>Select whole rows or columns</dd>
          </div>
        </dl>
      </details>
    </aside>
  );
}

export default memo(Inspector);
