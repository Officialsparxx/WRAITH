/**
 * Pure calibration-table transforms used by the editor.
 *
 * Semantics (also the reference for CLI transforms):
 * - A range is an inclusive rectangle of cells: `values[row][col]`, rows follow the Y axis and
 *   columns the X axis.
 * - `set` and `paste` store the entered numbers exactly. Computed operations (`offset`, `scale`,
 *   `interpolate`, `smooth`) round results to `decimals` places (half away from zero). `offset`
 *   rounds to at least the delta's own decimal places, so a step is never lost to rounding.
 * - Interpolation uses the axis breakpoint values, not cell indices, so nonuniform axes produce
 *   physically linear results. Endpoints (or corners, for bilinear) keep their values.
 * - `smooth` replaces each selected cell with a 3×3 weighted mean (center 4, edges 2, corners 1)
 *   of the original values. Neighbors outside the selection participate; neighbors outside the
 *   table are skipped and the weights renormalized.
 * - Every result must be finite and within the map's declared [min, max]. Otherwise the whole
 *   operation is rejected and nothing changes. Values are never clamped silently.
 */
import { validateProject, type CalibrationMap, type Project } from '../domain';

export interface Cell {
  row: number;
  col: number;
}

/** Inclusive cell rectangle. */
export interface CellRange {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export type InterpolationDirection = 'horizontal' | 'vertical' | 'bilinear';

export type TableOperation =
  | { kind: 'set'; value: number }
  | { kind: 'offset'; delta: number }
  | { kind: 'scale'; percent: number }
  | { kind: 'interpolate'; direction: InterpolationDirection }
  | { kind: 'smooth' }
  | { kind: 'paste'; block: number[][] }
  | { kind: 'revert'; baseline: number[][] };

export interface OperationResult {
  values: number[][];
  /** Cells whose stored value differs from before the operation. */
  changed: number;
  /** The rectangle the operation wrote to. */
  range: CellRange;
}

export class TableOperationError extends Error {}

export const MAX_DECIMALS = 6;

export function rangeFrom(a: Cell, b: Cell): CellRange {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

export function rangeRows(range: CellRange): number {
  return range.bottom - range.top + 1;
}

export function rangeCols(range: CellRange): number {
  return range.right - range.left + 1;
}

export function rangeCount(range: CellRange): number {
  return rangeRows(range) * rangeCols(range);
}

export function inRange(range: CellRange, row: number, col: number): boolean {
  return row >= range.top && row <= range.bottom && col >= range.left && col <= range.right;
}

function assertRange(map: CalibrationMap, range: CellRange) {
  const rows = map.values.length;
  const cols = map.xAxis.values.length;
  const valid =
    [range.top, range.left, range.bottom, range.right].every(Number.isInteger) &&
    range.top >= 0 &&
    range.left >= 0 &&
    range.top <= range.bottom &&
    range.left <= range.right &&
    range.bottom < rows &&
    range.right < cols;
  if (!valid) throw new TableOperationError('The selection is outside the table.');
}

/** Round half away from zero using decimal exponent notation, which avoids binary drift. */
export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const places = Math.max(0, Math.min(MAX_DECIMALS, Math.trunc(decimals)));
  const shift = (input: number, by: number) => {
    const [mantissa, exponent = '0'] = String(input).split('e');
    return Number(`${mantissa}e${Number(exponent) + by}`);
  };
  const rounded = Math.sign(value) * shift(Math.round(shift(Math.abs(value), places)), -places);
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Smallest number of decimal places, up to `cap`, that represents every value. */
export function inferDecimals(values: readonly (readonly number[])[], cap = MAX_DECIMALS): number {
  let decimals = 0;
  for (const row of values) {
    for (const value of row) {
      while (
        decimals < cap &&
        Math.abs(roundTo(value, decimals) - value) > 1e-9 * Math.max(1, Math.abs(value))
      )
        decimals += 1;
    }
  }
  return decimals;
}

export function decimalsOf(value: number): number {
  return inferDecimals([[value]]);
}

/** Fixed-decimal display text that never shows a negative zero. */
export function formatValue(value: number, decimals: number): string {
  const text = value.toFixed(Math.max(0, Math.min(MAX_DECIMALS, decimals)));
  return /^-0(\.0+)?$/.test(text) ? text.slice(1) : text;
}

export function rangeStats(map: CalibrationMap, range: CellRange) {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (let r = range.top; r <= range.bottom; r++) {
    for (let c = range.left; c <= range.right; c++) {
      const value = map.values[r][c];
      min = Math.min(min, value);
      max = Math.max(max, value);
      sum += value;
    }
  }
  const count = rangeCount(range);
  return { count, min, max, mean: sum / count };
}

function requireFinite(value: number, label: string) {
  if (!Number.isFinite(value)) throw new TableOperationError(`${label} must be a finite number.`);
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

/** Apply one operation to a range. Throws `TableOperationError` without changing anything. */
export function applyOperation(
  map: CalibrationMap,
  range: CellRange,
  operation: TableOperation,
  decimals: number,
): OperationResult {
  assertRange(map, range);
  const source = map.values;
  const next = source.map((row) => row.slice());
  const xs = map.xAxis.values;
  const ys = map.yAxis.values;
  let target = range;

  const each = (fn: (row: number, col: number) => number) => {
    for (let r = target.top; r <= target.bottom; r++) {
      for (let c = target.left; c <= target.right; c++) next[r][c] = fn(r, c);
    }
  };

  switch (operation.kind) {
    case 'set':
      requireFinite(operation.value, 'The value');
      each(() => operation.value);
      break;
    case 'offset': {
      requireFinite(operation.delta, 'The offset');
      const places = Math.max(decimals, decimalsOf(operation.delta));
      each((r, c) => roundTo(source[r][c] + operation.delta, places));
      break;
    }
    case 'scale': {
      requireFinite(operation.percent, 'The percentage');
      if (operation.percent <= -100)
        throw new TableOperationError('The percentage must be greater than -100%.');
      const factor = 1 + operation.percent / 100;
      each((r, c) => roundTo(source[r][c] * factor, decimals));
      break;
    }
    case 'interpolate': {
      const rows = rangeRows(range);
      const cols = rangeCols(range);
      const direction =
        operation.direction === 'bilinear' && rows === 1
          ? 'horizontal'
          : operation.direction === 'bilinear' && cols === 1
            ? 'vertical'
            : operation.direction;
      if (direction === 'horizontal') {
        if (cols < 3)
          throw new TableOperationError('Select at least three columns to interpolate across.');
        const x0 = xs[range.left];
        const span = xs[range.right] - x0;
        each((r, c) =>
          c === range.left || c === range.right
            ? source[r][c]
            : roundTo(
                lerp(source[r][range.left], source[r][range.right], (xs[c] - x0) / span),
                decimals,
              ),
        );
      } else if (direction === 'vertical') {
        if (rows < 3)
          throw new TableOperationError('Select at least three rows to interpolate down.');
        const y0 = ys[range.top];
        const span = ys[range.bottom] - y0;
        each((r, c) =>
          r === range.top || r === range.bottom
            ? source[r][c]
            : roundTo(
                lerp(source[range.top][c], source[range.bottom][c], (ys[r] - y0) / span),
                decimals,
              ),
        );
      } else {
        if (rows < 3 && cols < 3)
          throw new TableOperationError('Select a block larger than 2 × 2 to interpolate.');
        const x0 = xs[range.left];
        const xSpan = xs[range.right] - x0;
        const y0 = ys[range.top];
        const ySpan = ys[range.bottom] - y0;
        const q00 = source[range.top][range.left];
        const q01 = source[range.top][range.right];
        const q10 = source[range.bottom][range.left];
        const q11 = source[range.bottom][range.right];
        each((r, c) => {
          const corner =
            (r === range.top || r === range.bottom) && (c === range.left || c === range.right);
          if (corner) return source[r][c];
          const tx = (xs[c] - x0) / xSpan;
          const ty = (ys[r] - y0) / ySpan;
          return roundTo(lerp(lerp(q00, q01, tx), lerp(q10, q11, tx), ty), decimals);
        });
      }
      break;
    }
    case 'smooth': {
      const rows = source.length;
      const cols = xs.length;
      each((r, c) => {
        let weighted = 0;
        let weights = 0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
            const weight = dr === 0 && dc === 0 ? 4 : dr === 0 || dc === 0 ? 2 : 1;
            weighted += source[rr][cc] * weight;
            weights += weight;
          }
        }
        return roundTo(weighted / weights, decimals);
      });
      break;
    }
    case 'paste': {
      const block = operation.block;
      if (!block.length || !block[0].length)
        throw new TableOperationError('The clipboard does not contain any values.');
      if (block.some((row) => row.length !== block[0].length))
        throw new TableOperationError('The pasted rows have different lengths.');
      block.flat().forEach((value) => requireFinite(value, 'Each pasted value'));
      if (block.length === 1 && block[0].length === 1) {
        each(() => block[0][0]);
        break;
      }
      target = {
        top: range.top,
        left: range.left,
        bottom: range.top + block.length - 1,
        right: range.left + block[0].length - 1,
      };
      if (target.bottom >= source.length || target.right >= xs.length)
        throw new TableOperationError(
          `The pasted ${block[0].length} × ${block.length} block does not fit from column ${range.left + 1}, row ${range.top + 1}.`,
        );
      each((r, c) => block[r - target.top][c - target.left]);
      break;
    }
    case 'revert': {
      const baseline = operation.baseline;
      if (baseline.length !== source.length || baseline.some((row) => row.length !== xs.length))
        throw new TableOperationError('The original table has different dimensions.');
      each((r, c) => baseline[r][c]);
      break;
    }
  }

  let changed = 0;
  let outside = 0;
  for (let r = target.top; r <= target.bottom; r++) {
    for (let c = target.left; c <= target.right; c++) {
      const value = next[r][c];
      if (!Number.isFinite(value) || value < map.min || value > map.max) outside += 1;
      if (!Object.is(value, source[r][c])) changed += 1;
    }
  }
  if (outside)
    throw new TableOperationError(
      `${outside} cell${outside === 1 ? '' : 's'} would fall outside this table's limits (${map.min} to ${map.max} ${map.unit}). Nothing was changed.`,
    );
  return { values: next, changed, range: target };
}

/** Parse spreadsheet clipboard text (tab, comma, or space separated) into numbers. */
export function parseClipboardBlock(text: string, maxSize = 64): number[][] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  if (!lines.length || (lines.length === 1 && !lines[0].trim()))
    throw new TableOperationError('The clipboard does not contain any values.');
  const separator = text.includes('\t') ? /\t/ : text.includes(',') ? /,/ : /\s+/;
  const block = lines.map((line, row) =>
    line
      .trim()
      .split(separator)
      .map((cell, col) => {
        const trimmed = cell.trim();
        const value = trimmed === '' ? NaN : Number(trimmed);
        if (!Number.isFinite(value))
          throw new TableOperationError(
            `Clipboard row ${row + 1}, column ${col + 1} is not a number.`,
          );
        return value;
      }),
  );
  if (block.length > maxSize || block.some((row) => row.length > maxSize))
    throw new TableOperationError(`The clipboard block exceeds ${maxSize} × ${maxSize} cells.`);
  if (block.some((row) => row.length !== block[0].length))
    throw new TableOperationError('The clipboard rows have different lengths.');
  return block;
}

/** Exact values as tab-separated text that spreadsheets and other tools can paste. */
export function formatClipboardBlock(map: CalibrationMap, range: CellRange): string {
  const lines: string[] = [];
  for (let r = range.top; r <= range.bottom; r++)
    lines.push(
      map.values[r]
        .slice(range.left, range.right + 1)
        .map(String)
        .join('\t'),
    );
  return lines.join('\n');
}

/** Equal dimensions alone do not place two values at the same operating point. */
export function canCompare(
  current: CalibrationMap,
  baseline?: CalibrationMap,
): baseline is CalibrationMap {
  if (
    !baseline ||
    current.id !== baseline.id ||
    current.category !== baseline.category ||
    current.unit !== baseline.unit
  )
    return false;
  return (['xAxis', 'yAxis'] as const).every((key) => {
    const a = current[key],
      b = baseline[key];
    return (
      a.name === b.name &&
      a.unit === b.unit &&
      a.values.length === b.values.length &&
      a.values.every((v, i) => v === b.values[i])
    );
  });
}

/** Per-cell flags for changes at identical axis positions and units. */
export function changedCells(
  current: CalibrationMap,
  baseline: CalibrationMap | undefined,
): boolean[][] | null {
  if (!canCompare(current, baseline)) return null;
  return current.values.map((row, r) => row.map((value, c) => value !== baseline.values[r][c]));
}

export function countChanged(flags: boolean[][] | null): number {
  return flags ? flags.reduce((sum, row) => sum + row.filter(Boolean).length, 0) : 0;
}

/** Replace one map's values and validate the whole project before it can enter history. */
export function withMapValues(project: Project, mapId: string, values: number[][]): Project {
  const next: Project = {
    ...project,
    maps: project.maps.map((map) => (map.id === mapId ? { ...map, values } : map)),
  };
  validateProject(next);
  return next;
}
