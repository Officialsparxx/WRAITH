import { describe, expect, it } from 'vitest';
import { createDemoProject, type CalibrationMap } from '../domain';
import {
  applyOperation,
  changedCells,
  countChanged,
  formatClipboardBlock,
  formatValue,
  inferDecimals,
  parseClipboardBlock,
  rangeStats,
  roundTo,
  TableOperationError,
  withMapValues,
  type CellRange,
} from './tableOps';
import { moveSelection, selectAll, selectionRange, single } from './selection';

function grid(
  values: number[][],
  xs = values[0].map((_, i) => i * 10),
  ys = values.map((_, i) => i * 10),
): CalibrationMap {
  return {
    id: 'grid',
    name: 'Grid',
    category: 'fuel',
    description: 'Test grid',
    unit: '%',
    xAxis: { name: 'X', unit: 'x', values: xs },
    yAxis: { name: 'Y', unit: 'y', values: ys },
    values,
    min: -100,
    max: 100,
  };
}

const all = (map: CalibrationMap): CellRange => ({
  top: 0,
  left: 0,
  bottom: map.values.length - 1,
  right: map.xAxis.values.length - 1,
});

it('compares only tables with corresponding units, categories and breakpoints', () => {
  const current = grid([
    [1, 2],
    [3, 4],
  ]);
  const same = structuredClone(current);
  same.values[1][1] = 12;
  expect(countChanged(changedCells(current, same))).toBe(1);
  for (const other of [
    { ...same, id: 'other' },
    { ...same, unit: 'rpm' },
    { ...same, category: 'ignition' as const },
    { ...same, xAxis: { ...same.xAxis, values: [0, 11] } },
    { ...same, yAxis: { ...same.yAxis, unit: 'kPa' } },
  ])
    expect(changedCells(current, other)).toBeNull();
});

describe('rounding and precision', () => {
  it('rounds half away from zero without binary drift', () => {
    expect(roundTo(1.005, 2)).toBe(1.01);
    expect(roundTo(-2.5, 0)).toBe(-3);
    expect(roundTo(44.290000000000006, 1)).toBe(44.3);
    expect(roundTo(1e-7, 6)).toBe(0);
    expect(Object.is(roundTo(-0.04, 1), 0)).toBe(true);
    expect(roundTo(1e21, 2)).toBe(1e21);
  });
  it('infers the decimals a table needs, capped', () => {
    expect(inferDecimals([[43, 46.9]])).toBe(1);
    expect(inferDecimals([[0.988, 1]])).toBe(3);
    expect(inferDecimals([[1 / 3]])).toBe(6);
    expect(inferDecimals([[1 / 3]], 4)).toBe(4);
    expect(inferDecimals([[12, -4]])).toBe(0);
  });
  it('formats fixed decimals without a negative zero', () => {
    expect(formatValue(43, 1)).toBe('43.0');
    expect(formatValue(-0.04, 1)).toBe('0.0');
    expect(formatValue(-1.25, 1)).toBe('-1.3');
  });
});

describe('table operations', () => {
  it('sets every selected cell exactly and leaves the source untouched', () => {
    const map = grid([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    const result = applyOperation(
      map,
      { top: 0, left: 1, bottom: 1, right: 2 },
      { kind: 'set', value: 7.125 },
      1,
    );
    expect(result.values).toEqual([
      [1, 7.125, 7.125],
      [4, 7.125, 7.125],
    ]);
    expect(result.changed).toBe(4);
    expect(map.values[0][1]).toBe(2);
  });

  it('rejects results outside the declared limits instead of clamping', () => {
    const map = grid([[95, 99]]);
    expect(() => applyOperation(map, all(map), { kind: 'offset', delta: 2 }, 1)).toThrow(
      /1 cell would fall outside/,
    );
    expect(() => applyOperation(map, all(map), { kind: 'set', value: NaN }, 1)).toThrow(
      TableOperationError,
    );
    expect(map.values).toEqual([[95, 99]]);
  });

  it('keeps an offset step that is finer than the table precision', () => {
    const map = grid([[43, 46.9]]);
    expect(applyOperation(map, all(map), { kind: 'offset', delta: 0.25 }, 1).values).toEqual([
      [43.25, 47.15],
    ]);
    expect(applyOperation(map, all(map), { kind: 'offset', delta: -1 }, 1).values).toEqual([
      [42, 45.9],
    ]);
  });

  it('scales by a percentage and rounds to the table precision', () => {
    const map = grid([[43, 50]]);
    expect(applyOperation(map, all(map), { kind: 'scale', percent: 3 }, 1).values).toEqual([
      [44.3, 51.5],
    ]);
    expect(() => applyOperation(map, all(map), { kind: 'scale', percent: -100 }, 1)).toThrow(
      /greater than -100/,
    );
  });

  it('interpolates along nonuniform breakpoints, not indices', () => {
    const map = grid([[0, 99, 30]], [0, 1, 3], [0]);
    const result = applyOperation(
      map,
      all(map),
      { kind: 'interpolate', direction: 'horizontal' },
      2,
    );
    expect(result.values).toEqual([[0, 10, 30]]);
    const column = grid([[0], [99], [99], [40]], [0], [0, 10, 20, 40]);
    expect(
      applyOperation(column, all(column), { kind: 'interpolate', direction: 'vertical' }, 1).values,
    ).toEqual([[0], [10], [20], [40]]);
  });

  it('interpolates a block bilinearly from its corners', () => {
    const map = grid([
      [0, 0, 20],
      [0, 0, 0],
      [40, 0, 80],
    ]);
    const result = applyOperation(map, all(map), { kind: 'interpolate', direction: 'bilinear' }, 1);
    expect(result.values).toEqual([
      [0, 10, 20],
      [20, 35, 50],
      [40, 60, 80],
    ]);
  });

  it('falls back to linear interpolation for one-row or one-column blocks', () => {
    const map = grid([[0, 5, 5, 30]]);
    expect(
      applyOperation(map, all(map), { kind: 'interpolate', direction: 'bilinear' }, 1).values,
    ).toEqual([[0, 10, 20, 30]]);
  });

  it('explains when a selection is too small to interpolate', () => {
    const map = grid([
      [1, 2],
      [3, 4],
    ]);
    expect(() =>
      applyOperation(map, all(map), { kind: 'interpolate', direction: 'horizontal' }, 1),
    ).toThrow(/three columns/);
    expect(() =>
      applyOperation(map, all(map), { kind: 'interpolate', direction: 'bilinear' }, 1),
    ).toThrow(/2 × 2/);
  });

  it('smooths with a renormalized 3×3 kernel that reads original values', () => {
    const flat = grid([
      [5, 5, 5],
      [5, 5, 5],
    ]);
    expect(applyOperation(flat, all(flat), { kind: 'smooth' }, 2).values).toEqual(flat.values);
    const spike = grid([
      [0, 0, 0],
      [0, 16, 0],
      [0, 0, 0],
    ]);
    const center = applyOperation(
      spike,
      { top: 1, left: 1, bottom: 1, right: 1 },
      { kind: 'smooth' },
      2,
    );
    expect(center.values[1][1]).toBe(4);
    expect(center.changed).toBe(1);
    const corner = applyOperation(
      spike,
      { top: 0, left: 0, bottom: 0, right: 0 },
      { kind: 'smooth' },
      2,
    );
    // Corner neighbors: itself (4), two edges (2 each), one diagonal (1) = 9.
    expect(corner.values[0][0]).toBe(roundTo(16 / 9, 2));
  });

  it('pastes a block at the selection origin or fills a selection with one value', () => {
    const map = grid([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    const block = applyOperation(
      map,
      { top: 0, left: 1, bottom: 0, right: 1 },
      {
        kind: 'paste',
        block: [
          [8, 9],
          [10, 11],
        ],
      },
      1,
    );
    expect(block.values).toEqual([
      [1, 8, 9],
      [4, 10, 11],
    ]);
    expect(block.range).toEqual({ top: 0, left: 1, bottom: 1, right: 2 });
    const fill = applyOperation(map, all(map), { kind: 'paste', block: [[7]] }, 1);
    expect(fill.values.flat()).toEqual([7, 7, 7, 7, 7, 7]);
    expect(() =>
      applyOperation(
        map,
        { top: 1, left: 2, bottom: 1, right: 2 },
        { kind: 'paste', block: [[1, 2]] },
        1,
      ),
    ).toThrow(/does not fit/);
  });

  it('reverts a range to the baseline and requires matching dimensions', () => {
    const baseline = grid([[1, 2, 3]]);
    const edited = grid([[9, 9, 9]]);
    expect(
      applyOperation(
        edited,
        { top: 0, left: 0, bottom: 0, right: 1 },
        { kind: 'revert', baseline: baseline.values },
        1,
      ).values,
    ).toEqual([[1, 2, 9]]);
    expect(() =>
      applyOperation(edited, all(edited), { kind: 'revert', baseline: [[1, 2]] }, 1),
    ).toThrow(/dimensions/);
  });

  it('rejects selections outside the table', () => {
    const map = grid([[1, 2]]);
    expect(() =>
      applyOperation(map, { top: 0, left: 0, bottom: 1, right: 0 }, { kind: 'smooth' }, 1),
    ).toThrow(/outside the table/);
  });

  it('summarizes a range', () => {
    const map = grid([
      [1, 2],
      [3, 6],
    ]);
    expect(rangeStats(map, all(map))).toEqual({ count: 4, min: 1, max: 6, mean: 3 });
  });
});

describe('clipboard blocks', () => {
  it('parses spreadsheet tab-separated text, CSV, and whitespace', () => {
    expect(parseClipboardBlock('1\t2\r\n3\t4\r\n')).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(parseClipboardBlock('1.5,2\n3,4')).toEqual([
      [1.5, 2],
      [3, 4],
    ]);
    expect(parseClipboardBlock(' 1  2 \n3 4')).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });
  it('rejects text, ragged rows, empty input, and oversized blocks', () => {
    expect(() => parseClipboardBlock('1\tabc')).toThrow(/row 1, column 2/);
    expect(() => parseClipboardBlock('1\t2\n3')).toThrow(/different lengths/);
    expect(() => parseClipboardBlock('\n')).toThrow(/any values/);
    expect(() => parseClipboardBlock('1\t\t2')).toThrow(/not a number/);
    expect(() => parseClipboardBlock(Array(65).fill('1').join('\n'))).toThrow(/exceeds/);
  });
  it('copies exact values that paste back identically', () => {
    const map = grid([
      [51.248178375505404, 2],
      [3, 4],
    ]);
    const text = formatClipboardBlock(map, all(map));
    expect(parseClipboardBlock(text)).toEqual(map.values);
  });
});

describe('baseline comparison and project integration', () => {
  it('flags changed cells only when shapes match', () => {
    const baseline = grid([[1, 2]]);
    const current = grid([[1, 3]]);
    expect(changedCells(current, baseline)).toEqual([[false, true]]);
    expect(countChanged(changedCells(current, baseline))).toBe(1);
    expect(changedCells(current, grid([[1, 2, 3]]))).toBeNull();
    expect(countChanged(null)).toBe(0);
  });
  it('validates the whole project and keeps unrelated maps shared', () => {
    const project = createDemoProject();
    const map = project.maps[0];
    const values = map.values.map((row) => row.slice());
    values[0][0] = 60;
    const next = withMapValues(project, map.id, values);
    expect(next.maps[0].values[0][0]).toBe(60);
    expect(next.maps[1]).toBe(project.maps[1]);
    values[0][0] = 151;
    expect(() => withMapValues(project, map.id, values)).toThrow(/between/);
  });
  it('round trips a demo map through every interpolation without leaving its limits', () => {
    const project = createDemoProject();
    for (const map of project.maps) {
      for (const direction of ['horizontal', 'vertical', 'bilinear'] as const) {
        const result = applyOperation(
          map,
          all(map),
          { kind: 'interpolate', direction },
          inferDecimals(map.values),
        );
        expect(result.values.flat().every((v) => v >= map.min && v <= map.max)).toBe(true);
      }
    }
  });
});

describe('selection model', () => {
  const size = { rows: 8, cols: 12 };
  it('moves, extends, jumps, and clamps', () => {
    const start = single(3, 4);
    expect(moveSelection(start, size, { rows: 0, cols: 1 })).toEqual(single(3, 5));
    const extended = moveSelection(start, size, { rows: 2, cols: 0 }, { extend: true });
    expect(selectionRange(extended)).toEqual({ top: 3, left: 4, bottom: 5, right: 4 });
    expect(moveSelection(start, size, { rows: 0, cols: -1 }, { jump: true })).toEqual(single(3, 0));
    expect(moveSelection(single(0, 0), size, { rows: -1, cols: -1 })).toEqual(single(0, 0));
    expect(selectionRange(selectAll(size))).toEqual({ top: 0, left: 0, bottom: 7, right: 11 });
  });
});
