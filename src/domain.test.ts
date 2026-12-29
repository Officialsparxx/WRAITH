import { describe, expect, it } from 'vitest';
import {
  createDemoProject,
  parseProject,
  serializeProject,
  updateCell,
  validateProject,
} from './domain';

describe('project trust boundary', () => {
  it('rejects unknown fields at every level just like native validation', () => {
    for (const target of ['project', 'vehicle', 'map', 'axis']) {
      const p = createDemoProject();
      const level = { project: p, vehicle: p.vehicle, map: p.maps[0], axis: p.maps[0].xAxis }[
        target
      ]!;
      Object.assign(level, { unexpected: true });
      expect(() => validateProject(p)).toThrow(/unsupported fields/);
    }
  });
  it('round trips all original synthetic maps', () => {
    const p = createDemoProject();
    expect(parseProject(JSON.stringify(p))).toEqual(p);
    expect(parseProject(serializeProject(p))).toEqual(p);
    expect(p.maps).toHaveLength(4);
  });
  it('rejects unsupported schema and provenance', () => {
    expect(() => validateProject({ ...createDemoProject(), schemaVersion: 2 })).toThrow(/version/);
    expect(() => validateProject({ ...createDemoProject(), provenance: 'vehicle-read' })).toThrow(
      /synthetic/,
    );
  });
  it('rejects ragged maps, unsorted axes, and duplicate IDs', () => {
    const p = createDemoProject();
    p.maps[0].values[1].pop();
    expect(() => validateProject(p)).toThrow(/X axis/);
    const p2 = createDemoProject();
    p2.maps[0].xAxis.values[1] = p2.maps[0].xAxis.values[0];
    expect(() => validateProject(p2)).toThrow(/increasing/);
    const p3 = createDemoProject();
    p3.maps[1].id = p3.maps[0].id;
    expect(() => validateProject(p3)).toThrow(/Duplicate/);
  });
  it('rejects overflow numbers, out of range values, and oversized files', () => {
    const p = createDemoProject();
    p.maps[0].values[0][0] = Infinity;
    expect(() => validateProject(p)).toThrow(/finite/);
    p.maps[0].values[0][0] = 151;
    expect(() => validateProject(p)).toThrow(/between/);
    expect(() => parseProject(' '.repeat(2 * 1024 * 1024 + 1))).toThrow(/2 MiB/);
  });
  it('rejects an unsupported capability flag before a file can be edited or re-exported', () => {
    const input = JSON.stringify({ ...createDemoProject(), flashEnabled: true });
    expect(() => parseProject(input)).toThrow(/unsupported fields/);
  });
  it('keeps Unicode text compatible with the Rust boundary', () => {
    expect(() => validateProject({ ...createDemoProject(), name: '\ud800' })).toThrow(/Unicode/);
    expect(() => validateProject({ ...createDemoProject(), name: '\ufeff' })).toThrow(/characters/);
    expect(validateProject({ ...createDemoProject(), name: '\u0085' }).name).toBe('\u0085');
    expect(() => validateProject({ ...createDemoProject(), name: '😀'.repeat(128) })).not.toThrow();
    expect(() => validateProject({ ...createDemoProject(), name: '😀'.repeat(129) })).toThrow(
      /characters/,
    );
  });
});
describe('immutable map edits', () => {
  it('changes exactly one cell without corrupting undo snapshots', () => {
    const original = createDemoProject();
    const previous = original.maps[0].values[2][3];
    const edited = updateCell(original, 've-primary', 2, 3, 77.25);
    expect(edited.maps[0].values[2][3]).toBe(77.25);
    expect(original.maps[0].values[2][3]).toBe(previous);
    expect(edited.maps[1]).toBe(original.maps[1]);
    expect(edited.maps[0].values[1]).toBe(original.maps[0].values[1]);
  });
  it('rejects invalid indices and values rather than clamping silently', () => {
    const p = createDemoProject();
    for (const [r, c, v] of [
      [-1, 0, 70],
      [0, 50, 70],
      [0.5, 0, 70],
      [0, 0, NaN],
      [0, 0, 151],
    ]) {
      expect(() => updateCell(p, 've-primary', r, c, v)).toThrow();
    }
  });
});
