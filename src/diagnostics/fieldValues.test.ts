import { it, describe, expect } from 'vitest';
import {
  byteField,
  fieldSeries,
  fieldCsv,
  groupFields,
  standardFields,
  validateRule,
  type FieldRule,
} from './fieldValues';
import { inspectVpw, vpwCrc, hexText, channelByPid } from './vpw';
import { manualFrames } from './frameArchive';
import { snapshotSamples } from './linkSnapshot';

const frame = (b: number[]) => hexText([...b, vpwCrc(b)]);
const rows = (...values: number[][]) => manualFrames(values.map(frame).join('\n'));
const other = [0x45, 0xab, 0x22];
const sample = groupFields(
  rows(
    [...other, 0x03, 0x80, 0xff, 0xff, 0xfe],
    [...other, 0x02, 0x7f, 0, 0, 0],
    [...other, 0x03, 0xff, 0xff, 0xff, 0xff],
  ),
).groups[0];
const word: FieldRule = {
  start: 4,
  bytes: 4,
  little: false,
  signed: false,
  bits: 32,
  lsb: 0,
  mul: 1,
  div: 1,
  offset: 0,
};
describe('passive field calculations', () => {
  it('isolates source, service, PID, frame size and freeze index, omitting all invalid and negative frames', () => {
    const a = [0x48, 0x6b, 0x10];
    const inputs = rows(
      [...a, 0x41, 5, 0x61],
      [...a, 0x41, 5, 0x60],
      [0x48, 0x6b, 0x18, 0x41, 5, 0x61],
      [...a, 0x42, 5, 0, 0x61],
      [...a, 0x42, 5, 1, 0x61],
      [...a, 0x41, 0xf5, 0x61],
      [...a, 0x41, 0xf5, 3, 6],
      [...a, 0x7f, 1, 0x11],
      [0x68, 0x6a, 0xf1, 1, 5],
      [...a, 0x41, 5, 1, 3],
      [0x68],
    );
    inputs.frames.push({ ...inputs.frames[0], expectedCrc: '00', hex: '48 6B 10 41 05 61 00' });
    inputs.frames.push({ ...inputs.frames[0], reported: 'broken' });
    const index = groupFields(inputs);
    expect(index.omitted).toBe(6);
    expect(index.groups.length).toBe(6);
    expect(index.groups[0].rows).toHaveLength(2);
    expect(index.groups[0].prefix).toEqual('48 6B 10 41 05');
    expect(index.groups[2].prefix).toEqual('48 6B 10 42 05 00');
    expect(index.groups[4].name).toEqual('Unmapped PID');
    expect(index.groups[4].size).not.toEqual(index.groups[5].size);
  });
  it('recognizes every supported scalar conversion and keeps raw observations separate', () => {
    const width: Record<string, number> = { u8: 1, u16: 2, i16: 2, 'u8-pair': 2, 'u16-pair': 4 };
    for (const [pid, info] of channelByPid)
      for (const data of [
        [0, 0, 0, 0],
        [0x80, 0x5a, 0xee, 0xff],
        [255, 255, 255, 255],
      ]) {
        const raw = frame([0x48, 0x6b, 0x10, 0x41, pid, ...data.slice(0, width[info.raw])]);
        const ordinary = inspectVpw(raw, null, 'manual');
        const group = groupFields(manualFrames(raw)).groups[0];
        expect(ordinary.reading).toBeDefined();
        const calc = fieldSeries(group, standardFields(group)[0].rule);
        expect(calc.unit).toBe(ordinary.reading!.unit);
        expect(calc.samples[0].value).toEqual(ordinary.reading!.value);
      }
  });
  it('uses exact unsigned 32-bit arithmetic, sign extension and either byte order', () => {
    expect(byteField(sample.rows[0].hex, word)).toMatchObject({
      word: 0x80fffffe,
      unsigned: 0x80fffffe,
    });
    expect(byteField(sample.rows[0].hex, { ...word, little: true }).word).toBe(0xfeffff80);
    expect(byteField(sample.rows[0].hex, { ...word, signed: true }).integer).toBe(
      0x80fffffe - 2 ** 32,
    );
    expect(byteField(sample.rows[2].hex, { ...word, signed: true }).integer).toBe(-1);
    expect(
      fieldSeries(sample, { ...word, signed: true, mul: 3, div: 2, offset: 1 }).samples[2].value,
    ).toBe(-0.5);
    for (let size = 1; size <= 4; size++)
      for (const little of [true, false])
        for (const s of sample.rows) {
          const data = s.hex
            .split(' ')
            .slice(4, 4 + size)
            .map((x) => parseInt(x, 16).toString(2).padStart(8, '0'));
          const str = (little ? data.reverse() : data).join('');
          for (let lsb = 0; lsb < 8 * size; lsb++)
            for (let bits = 1; bits <= 8 * size - lsb; bits++) {
              const v = byteField(s.hex, { ...word, little, signed: true, bytes: size, bits, lsb });
              const token = str.slice(str.length - lsb - bits, str.length - lsb);
              const raw = parseInt(token, 2);
              expect(v.integer).toBe(token[0] === '1' ? raw - 2 ** bits : raw);
            }
        }
  });
  it('narrows a group by extra leading bytes, never guesses a unit or invents a time', () => {
    const d = fieldSeries(sample, word, 1);
    expect(d.prefix).toBe('45 AB 22 03');
    expect(d.samples.map((r) => r.index)).toEqual([1, 3]);
    expect(d.samples.every((r) => r.ms === null)).toBe(true);
    expect(d.meaning).toBeNull();
    expect(d.unit).toBe('');
    expect(d.range).toEqual({ low: 0x80fffffe, high: 0xffffffff });
    expect(fieldSeries(sample, word, 1, 1).samples.map((r) => r.index)).toEqual([2]);
    const csv = fieldCsv(d, 'raw-input');
    expect(csv.trimEnd().split('\n')).toHaveLength(3);
    expect(csv).toContain('"raw-input","false","true","3","","45 AB 22 03"');
    expect(() => fieldCsv(d, '=BAD')).toThrow();
  });
  it('does not assign physical meaning to the unavailable trim value, requests or corrupt frames', () => {
    const archive = manualFrames(
      snapshotSamples.all
        .trimEnd()
        .split('\n')
        .slice(1)
        .map((s) => s.split('\t')[3])
        .join('\n'),
    );
    const groups = groupFields(archive).groups;
    const o = groups.find((g) => g.pid === 0x15)!;
    const t = fieldSeries(o, standardFields(o)[1].rule);
    expect(t.samples[0].value).toBeNull();
    expect(t.range).toBeNull();
    expect(t.available).toBe(0);
    const s = groupFields(rows([0x48, 0x6b, 0x10, 0x41, 1, 0x82, 7, 0x65, 0])).groups[0];
    const [count, lamp] = standardFields(s);
    expect(fieldSeries(s, count.rule).samples[0].value).toBe(2);
    expect(fieldSeries(s, lamp.rule).samples[0].value).toBe(1);
  });
  it('withholds invalid operations and prevents field overlap with a header or CRC', () => {
    for (const change of [
      { start: 0 },
      { start: 8 },
      { bytes: 0 },
      { bytes: 5 },
      { bytes: 2.5 },
      { lsb: -1 },
      { bits: 0 },
      { bits: 33 },
      { lsb: 31, bits: 2 },
      { mul: Infinity },
      { offset: Number.NaN },
      { div: 0 },
      { div: 1e-15 },
    ]) {
      expect(() => validateRule(sample, { ...word, ...change })).toThrow();
    }
    expect(() => fieldSeries(sample, word, 2)).toThrow();
    expect(() => fieldSeries(sample, word, 1, 12)).toThrow();
  });
});
