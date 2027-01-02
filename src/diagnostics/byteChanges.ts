import type { VpwFrame } from './vpw';

export interface Group {
  key: string;
  length: number;
  prefix: string;
  rows: VpwFrame[];
}

// A common prefix and length are ways of organizing observations. They
// do not establish address layout, controller identity or byte semantics.
export function groupBytes(frames: VpwFrame[], prefixLength: number) {
  const groups = new Map<string, Group>();
  let omitted = 0;
  for (const row of frames) {
    if (row.kind === 'damaged' || !row.expectedCrc || !row.hex.endsWith(' ' + row.expectedCrc))
      continue;
    const length = (row.hex.length + 1) / 3;
    const prefix = row.hex.slice(0, Math.max(0, Math.min(length - 1, prefixLength) * 3 - 1));
    const key = length + '/' + prefix;
    let group = groups.get(key);
    if (!group) {
      if (groups.size >= 512) {
        omitted++;
        continue;
      }
      group = { length, key, prefix, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return { groups: [...groups.values()].sort((a, b) => b.rows.length - a.rows.length), omitted };
}

const read = (row: VpwFrame, i: number) => parseInt(row.hex.slice(i * 3, i * 3 + 2), 16);

export function byteChanges({ rows, length }: Group) {
  return Array.from({ length: length - 1 }, (_, index) => {
    const first = read(rows[0], index);
    let last = first,
      min = first,
      max = first,
      mask = 0,
      changes = 0;
    for (let i = 1; i < rows.length; i++) {
      const n = read(rows[i], index);
      mask |= n ^ last;
      if (last !== n) changes++;
      min = Math.min(n, min);
      max = Math.max(n, max);
      last = n;
    }
    return { index, first, last, mask, changes, min, max };
  });
}

export const series = (group: Group, index: number) =>
  group.rows.slice(-256).map((row) => read(row, index));

export function groupCsv(group: Group, index: number, origin: string) {
  if (
    !/^[a-z-]{1,32}$/.test(origin) ||
    !Number.isInteger(index) ||
    index < 0 ||
    index >= group.length - 1
  )
    throw new Error('Unknown byte selection.');
  const lines = [
    'origin,hardware_verified,occurrence,host_or_recorded_ms,byte_position,decimal_octet,frame_hex',
  ];
  group.rows.forEach((r, i) =>
    lines.push([origin, false, i + 1, r.ms ?? '', index + 1, read(r, index), r.hex].join(',')),
  );
  return lines.join('\n') + '\n';
}
