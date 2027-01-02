// A calculator for existing VPW frames. A field is always derived, never a
// sensor definition, a new verified reading or an instruction to a controller.
import { channelByPid, fieldName, inspectVpw, type VpwFrame } from './vpw';
import type { Archive } from './frameArchive';

export interface FieldRule {
  start: number;
  bytes: number;
  little: boolean;
  lsb: number;
  bits: number;
  signed: boolean;
  mul: number;
  div: number;
  offset: number;
}
export interface Occurrence {
  index: number;
  hex: string;
  ms: number | null;
}
export interface FieldGroup {
  id: string;
  prefix: string;
  size: number;
  first: number;
  pid: number | null;
  name: string;
  rows: Occurrence[];
}
export interface Shortcut {
  name: string;
  unit: string;
  rule: FieldRule;
  unavailable?: number;
}
export function groupFields(archive: Archive) {
  const groups = new Map<string, FieldGroup>();
  let omitted = 0;
  for (const [i, row] of archive.frames.entries()) {
    if (row.kind !== 'reply' && row.kind !== 'unknown') {
      omitted++;
      continue;
    }
    // Re-read from the bytes, including CRC. No signal, address or unit is
    // trusted merely because it appeared in a derived export.
    let match: VpwFrame;
    try {
      match = inspectVpw(row.hex, row.ms, row.reported);
    } catch {
      omitted++;
      continue;
    }
    if (match.kind !== row.kind || match.expectedCrc === null) {
      omitted++;
      continue;
    }
    const b = match.hex.split(' '),
      size = b.length;
    if (size < 5) {
      omitted++;
      continue;
    }
    const obd = b[0] === '48' && b[1] === '6B' && b[2] !== 'F1';
    const service = obd ? b[3] : '';
    const first =
      service === '41'
        ? 5
        : service === '42'
          ? 6
          : service === '49'
            ? size === 11
              ? 6
              : 5
            : obd
              ? 4
              : 3;
    if (first >= size - 1) {
      omitted++;
      continue;
    }
    const pid = service === '41' && match.pid !== undefined ? match.pid : null;
    const prefix = b.slice(0, first).join(' ');
    const id = prefix + '/' + size;
    const name =
      pid === 0
        ? 'Support bitmap'
        : pid !== null
          ? (fieldName(pid) ?? 'Unmapped PID')
          : service === '42'
            ? 'Freeze data'
            : service === '43'
              ? 'Stored code slots'
              : service === '47'
                ? 'Pending code slots'
                : service === '49'
                  ? 'Information fragment'
                  : 'Unmapped bytes';
    const group = groups.get(id) ?? { id, prefix, size, first, pid, name, rows: [] };
    group.rows.push({ index: i + 1, hex: match.hex, ms: row.ms });
    groups.set(id, group);
  }
  return { groups: [...groups.values()], omitted };
}

const direct = (start: number): FieldRule => ({
  start,
  bytes: 1,
  little: false,
  lsb: 0,
  bits: 8,
  signed: false,
  mul: 1,
  div: 1,
  offset: 0,
});
export function standardFields(group: FieldGroup): Shortcut[] {
  const { pid, first } = group;
  const base = direct(first);
  const result: Shortcut[] = [];
  if (pid === 1) {
    result.push(
      { name: 'Confirmed code count', unit: '', rule: { ...base, bits: 7 } },
      { name: 'Lamp requested', unit: '', rule: { ...base, lsb: 7, bits: 1 } },
    );
  }
  if (pid === 0x13) {
    for (let i = 0; i < 8; i++)
      result.push({
        name: 'B' + (1 + Math.floor(i / 4)) + 'S' + ((i % 4) + 1) + ' present',
        unit: '',
        rule: { ...base, lsb: i, bits: 1 },
      });
  }
  const entry = pid === null ? undefined : channelByPid.get(pid);
  if (entry) {
    const bytes = entry.raw.startsWith('u8') ? 1 : 2;
    result.push({
      name: entry.name,
      unit: entry.unit,
      rule: {
        ...base,
        bytes,
        bits: bytes * 8,
        signed: entry.raw === 'i16',
        mul: entry.mul,
        div: entry.div,
        offset: entry.offset,
      },
    });
    if (pid !== null && pid >= 0x14 && pid <= 0x1b)
      result.push({
        name: 'Oxygen sensor trim',
        unit: '%',
        unavailable: 255,
        rule: { ...base, start: first + 1, mul: 100, div: 128, offset: -100 },
      });
  }
  result.push({ name: 'Unsigned first byte', unit: '', rule: base });
  return result;
}
function check(cond: unknown, reason: string): asserts cond {
  if (!cond) throw new Error(reason);
}
export function validateRule(group: FieldGroup, rule: FieldRule) {
  const { start, bytes, bits, lsb, little, signed, mul, div, offset } = rule;
  check(
    [start, bytes, bits, lsb].every(Number.isInteger) &&
      typeof little === 'boolean' &&
      typeof signed === 'boolean',
    'Select whole bytes and bits.',
  );
  check(
    start >= group.first && bytes >= 1 && bytes <= 4 && start + bytes < group.size,
    'Keep the field inside the data, excluding the prefix and checksum.',
  );
  check(
    lsb >= 0 && bits >= 1 && lsb + bits <= bytes * 8,
    'The selected bits must fit inside these bytes.',
  );
  check(
    [mul, div, offset].every((n) => Number.isFinite(n) && Math.abs(n) <= 1e9) &&
      Math.abs(div) >= 1e-9,
    'Use finite numbers up to 1 billion and a nonzero divisor of at least 0.000000001 in magnitude.',
  );
}
export function byteField(hex: string, r: FieldRule) {
  let word = 0;
  for (let j = 0; j < r.bytes; j++) {
    const i = r.start + (r.little ? r.bytes - 1 - j : j);
    word = word * 256 + parseInt(hex.slice(3 * i, 3 * i + 2), 16);
  }
  const unsigned = Math.floor(word / 2 ** r.lsb) % 2 ** r.bits;
  const integer = r.signed && unsigned >= 2 ** (r.bits - 1) ? unsigned - 2 ** r.bits : unsigned;
  return { word, unsigned, integer };
}
export function fieldSeries(group: FieldGroup, rule: FieldRule, morePrefix = 0, reference = 0) {
  validateRule(group, rule);
  check(Number.isInteger(reference) && group.rows[reference], 'Select a matching reference row.');
  check(
    Number.isInteger(morePrefix) && morePrefix >= 0 && group.first + morePrefix <= rule.start,
    'The fixed prefix must come before the field.',
  );
  const prefix = group.rows[reference].hex.slice(0, 3 * (group.first + morePrefix) - 1);
  const known = standardFields(group).find((x) =>
    (Object.keys(x.rule) as (keyof FieldRule)[]).every((k) => x.rule[k] === rule[k]),
  );
  const samples = group.rows
    .filter((r) => r.hex.startsWith(prefix + ' '))
    .map((row) => {
      const raw = byteField(row.hex, rule);
      const value =
        known?.unavailable === raw.unsigned
          ? null
          : (raw.integer * rule.mul) / rule.div + rule.offset;
      return { ...row, ...raw, value };
    });
  const computed = samples.filter((s) => s.value !== null);
  const range = computed.length
    ? computed.reduce(
        (acc, s) => ({ low: Math.min(s.value!, acc.low), high: Math.max(s.value!, acc.high) }),
        { low: Infinity, high: -Infinity },
      )
    : null;
  return {
    prefix,
    size: group.size,
    rule,
    meaning: known?.name ?? null,
    unit: known?.unit ?? '',
    samples,
    range,
    available: computed.length,
  };
}
export type Series = ReturnType<typeof fieldSeries>;
export function fieldCsv(s: Series, origin: string) {
  check(/^[a-z-]{1,48}$/.test(origin), 'Unexpected origin.');
  const { start, bytes, little, lsb, bits, signed, mul, div, offset } = s.rule;
  const header =
    'origin,hardware_verified,derived_only,frame_number,recorded_ms,prefix_hex,frame_bytes,first_byte,byte_count,byte_order,lsb,bit_count,signed,multiplier,divisor,offset,raw_word,field_unsigned,field_integer,available,calculated,unit,frame_hex';
  const lines = s.samples.map((sample) =>
    [
      origin,
      false,
      true,
      sample.index,
      sample.ms,
      s.prefix,
      s.size,
      start + 1,
      bytes,
      little ? 'little' : 'big',
      lsb,
      bits,
      signed,
      mul,
      div,
      offset,
      sample.word,
      sample.unsigned,
      sample.integer,
      sample.value !== null,
      sample.value,
      s.unit,
      sample.hex,
    ]
      .map((v) => '"' + String(v ?? '').replaceAll('"', '""') + '"')
      .join(','),
  );
  return [header, ...lines].join('\r\n') + '\r\n';
}
