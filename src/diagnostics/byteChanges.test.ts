import { expect, it } from 'vitest';
import { groupBytes, groupCsv, series, byteChanges } from './byteChanges';
import { example } from './linkReview';
import { inspectVpw } from './vpw';

it('groups identical lengths and prefixes and withholds damaged data', () => {
  const log = example('raw');
  const corrupt = inspectVpw('28 99 10 81 41 0C 00 00', 0, 'crc');
  const groups = groupBytes([...log.frames, corrupt], 3);
  expect(groups.groups).toHaveLength(1);
  const [group] = groups.groups;
  expect(group.rows).toHaveLength(90);
  expect(group.prefix).toBe('28 99 10');
  const changes = byteChanges(group);
  expect(changes).toHaveLength(7);
  expect(changes.slice(0, 4).every((c) => !c.changes)).toBe(true);
  expect(changes[5]).toMatchObject({ min: 2, max: 6, mask: 4, changes: 9, first: 2, last: 6 });
  expect(changes[6].mask).toBe(15);
  expect(series(group, 6).slice(14, 18)).toEqual([14, 15, 0, 1]);
  expect(groupCsv(group, 5, 'example').trim().split('\n')).toHaveLength(91);
  expect(() => groupCsv(group, 7, 'example')).toThrow();
  expect(() => groupCsv(group, 1, '=1')).toThrow();
  expect(groupBytes(log.frames, 5).groups.length).toBeGreaterThan(3);
  expect(groupBytes([corrupt], 0).groups).toHaveLength(0);
});

it('limits the chart to 256 while keeping every observation in the export', () => {
  const rows = example('raw').frames;
  const { groups } = groupBytes([...rows, ...rows, ...rows], 0);
  expect(series(groups[0], 4)).toHaveLength(256);
  expect(groupCsv(groups[0], 4, 'example').trim().split('\n')).toHaveLength(271);
});
