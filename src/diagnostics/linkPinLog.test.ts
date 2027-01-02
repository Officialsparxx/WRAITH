import { describe, expect, it } from 'vitest';
import { inspectLog, openPinLog, pinCsv } from './linkPinLog';
import { decodeEdges } from './recordedEdges';
import { pinSamples as samples } from './recordingExamples';
const { short, prefix, codes, missing, echo, bad, source, negative } = samples;
const code = (raw: string) => inspectLog('codes', raw);
const scan = (raw: string) => inspectLog('snapshot', raw);
const file = (s: string, name = 'saved.codes.log') => new File([s], name);
const mutate = (s: string, from: string, to: string) => {
  const changed = s.replace(from, to);
  expect(changed).not.toBe(s);
  return changed;
};
describe('Link engineering log checks', () => {
  it('decodes both profiles from observed pin flags, not a saved answer', () => {
    const a = inspectLog('snapshot', short.raw, short.tsv);
    expect(a).toMatchObject({
      status: 'closed',
      limit: 3,
      origin: 'synthetic',
      aligned: 3,
      totalRows: 482,
      tableMatches: true,
      hardwareVerified: false,
    });
    const first = a.attempts[0];
    expect(first.pins.send.hex).toBe('68 6A F1 01 0C 8B');
    expect(first.pins.echo.hex).toBe(first.pins.send.hex);
    expect(first.pins.reply.hex).toBe('48 6B 10 41 0C 00 00 53');
    expect(first.summary).toContain('0 rpm');
    const b = inspectLog('codes', codes.raw, codes.tsv);
    expect(b).toMatchObject({
      limit: 1,
      aligned: 1,
      status: 'closed',
      totalRows: 174,
      tableMatches: true,
    });
    expect(b.attempts[0].summary).toContain('P0300 · U0123');
    expect(b.attempts[0].pins.reply.symbols.length).toEqual(89);
    expect(b.attempts[0].pins.reply.times.length).toEqual(90);
    expect(b.attempts[0].pins.gapUs).toBe(10889.75);
    expect(code(codes.raw).tableMatches).toBeNull();
  });
  it('separates a deliberate short run from a stopped prefix, missing DONE and incomplete edge records', () => {
    const p = inspectLog('snapshot', prefix.raw, prefix.tsv);
    expect(p).toMatchObject({
      status: 'stopped',
      limit: 17,
      aligned: 1,
      tableMatches: true,
      finalMarker: false,
    });
    expect(p.attempts[1].pins.finalFlags).toBe(1);
    expect(p.attempts[1].summary).toBeNull();
    expect(scan(short.raw.split('SNAP DONE')[0])).toMatchObject({
      status: 'unfinished',
      limit: 3,
      aligned: 3,
    });
    const raw = short.raw.split('SNAP END 1 FFFE4747 3')[0];
    const incomplete = scan(raw + 'SNAP EN');
    expect(incomplete).toMatchObject({ status: 'unfinished', aligned: 2, tailBytes: 7 });
    expect(incomplete.attempts.at(-1)?.blockClosed).toBe(false);
    expect(incomplete.attempts.at(-1)?.summary).toBeNull();
    expect(scan(short.raw.split('SNAP CHECK 1 FFFE4747 2')[0])).toMatchObject({
      status: 'unfinished',
      aligned: 1,
    });
    expect(code('CODES STOP startup\n')).toMatchObject({
      status: 'stopped',
      totalRows: 0,
      aligned: 0,
    });
  });
  it('never turns later activity into a reading from a failed request', () => {
    for (const sample of [missing, echo, source, bad, negative]) {
      const r = code(sample.raw);
      expect(r).toMatchObject({ status: 'stopped', aligned: 0, hardwareVerified: false });
      expect(r.attempts[0].summary).toBeNull();
    }
    expect(code(missing.raw).stop).toContain('No initial echo');
    expect(code(echo.raw).stop).toContain('Local echo only');
    expect(code(source.raw).attempts[0].pins.observation).toContain('Different source 0x18');
    expect(code(bad.raw).attempts[0].pins.observation).toContain('fail CRC');
    const later = code(negative.raw).attempts[0].pins;
    expect(later.reply.hex).toBe('48 6B 10 7F 03 11 D4');
    expect(later.observation).toContain('Negative response · service 0x03 · response byte 0x11');
  });
  it('rejects mixed tags, order changes, overflow, unknown states and timer profiles', () => {
    for (const [from, to] of [
      ['CODES READY', 'TIMER READY'],
      ['CODES CHECK 1 FFE0A1E0', 'CODES CHECK 1 ABCD0000'],
      ['CODES END', 'SNAP END'],
      ['E 0 80 1', 'E 0 80 4'],
      ['E 1 520 3', 'E 1 80 3'],
      ['E 1 520 3', 'E 1 520 1'],
      ['E 2 32040', 'E 8 32040'],
      ['160 174 0', '160 769 0'],
      ['160 174 0', '200 174 0'],
      [' 0\nCODES CHECK', ' 151\nCODES CHECK'],
    ])
      expect(() => code(mutate(codes.raw, from, to))).toThrow();
    for (const text of [
      '',
      'x'.repeat(32769),
      '\ufeff' + codes.raw,
      codes.raw + '\n',
      codes.raw + codes.raw,
      codes.raw + 'tail',
      codes.raw.replaceAll('\n', '\r\n'),
    ])
      expect(() => code(text)).toThrow();
    expect(() => scan(mutate(short.raw, ' 2 05 ', ' 2 0C '))).toThrow();
    expect(() => scan(short.raw + 'SNAP STOP exchange\n')).toThrow();
    expect(() => scan(prefix.raw + short.raw)).toThrow();
  });
  it('withholds every display value on a contradictory record or mismatched table', () => {
    for (const [from, to] of [
      [' 174 0\n', ' 174 1\n'],
      [' 4110 90 ', ' 4116 90 '],
      [' 4110 90 ', ' 4110 88 '],
      [' 15000 0 0 1 ', ' 15008 0 0 1 '],
      [' 15000 0 0 1 ', ' 15000 0 0 25 '],
      [' 21 42 ', ' 20 42 '],
      ['E 84 2400040', 'E 84 2402060'],
      ['E 2 32040', 'E 2 27600'],
      ['0000FA\n', '0000FF\n'],
      ['CODES END 1 FFE0A1E0 1', 'CODES END 1 FFE0A1E0 0'],
    ]) {
      const r = code(mutate(codes.raw, from, to));
      expect(r.status).toBe('disputed');
      expect(r.attempts[0].summary).toBeNull();
    }
    const badTable = inspectLog('snapshot', short.raw, short.tsv.replace('17612', '17613'));
    expect(badTable).toMatchObject({ status: 'disputed', aligned: 0, tableMatches: false });
    expect(badTable.attempts.every((a) => a.summary === null)).toBe(true);
    expect(scan(short.raw.replace('DONE 1 FFFE4747 3 1', 'DONE 1 FFFE4747 3 0')).status).toBe(
      'disputed',
    );
    expect(
      code(
        codes.raw.replace(/ 2 21 42 4110 90 15000 0 0 1 [0-9A-F]+/, ' -7 21 42 4110 0 0 0 0 1 -'),
      ).status,
    ).toBe('disputed');
  });
  it('checks both directions of each bit and never cuts a valid substring out of a larger sequence', () => {
    const p = code(codes.raw).attempts[0].pins;
    for (const f of [p.send, p.echo, p.reply]) {
      const bitstring = f.symbols
        .slice(1)
        .map((r) => r.bit)
        .join('');
      expect(bitstring.match(/.{8}/g)!.map((v) => parseInt(v, 2))).toEqual(
        f.hex!.split(' ').map((v) => parseInt(v, 16)),
      );
      expect(decodeEdges([0, ...f.times], p.rate).hex).toBeNull();
      expect(decodeEdges([...f.times, f.times.at(-1)! + 1], p.rate).hex).toBeNull();
    }
    for (const rate of [80, 160, 240]) {
      const scaled = p.reply.times.map((t) => Math.round((t * rate) / p.rate));
      expect(decodeEdges(scaled, rate).hex).toEqual(p.reply.hex);
    }
  });
  it('never accepts a positive code artifact at any earlier line ending', () => {
    const lines = codes.raw.trimEnd().split('\n');
    for (let i = 1; i < lines.length; i++) {
      const r = code(lines.slice(0, i).join('\n') + '\n');
      expect(r.aligned).toBe(0);
      expect(r.finalMarker).toEqual(false);
      expect(r.attempts.every((x) => x.summary === null)).toBe(true);
    }
    expect(code(codes.raw.trimEnd()).aligned).toBe(0);
  });
  it('reads only an explicit matching local pair, without discovering adjacent files', async () => {
    const a = file(codes.raw),
      b = file(codes.tsv, 'saved.codes.tsv');
    const loaded = await openPinLog([b, a]);
    expect(loaded.hashes.log).toMatch(/^[0-9a-f]{64}$/);
    expect(loaded.review.origin).toBe('synthetic');
    expect(loaded.review.tableMatches).toBe(true);
    expect((await openPinLog([a])).review.tableMatches).toBeNull();
    for (const bad of [
      [],
      [file('')],
      [a, a],
      [a, b, a],
      [b],
      [a, file(codes.tsv, 'other.codes.tsv')],
      [file(codes.raw, 'saved.timer.log')],
      [file(codes.raw, 'saved.snapshot.log')],
      [file('x'.repeat(32769))],
    ])
      await expect(openPinLog(bad)).rejects.toThrow();
  });
  it('returns the original ticks and states in CSV, including simultaneous transitions', () => {
    const csv = pinCsv(scan(short.raw)).trimEnd().split('\r\n');
    expect(csv).toHaveLength(483);
    const samples = short.raw
      .split('\n')
      .filter((l) => l.startsWith('E '))
      .map((l) => l.split(' ').slice(1).map(Number));
    for (const [i, row] of csv.slice(1).entries()) {
      const fields = row.split(',');
      const [index, tick, state] = samples[i];
      expect(fields.slice(0, 4)).toEqual(['snapshot', 'synthetic', 'false', 'closed']);
      expect(fields.slice(7, 13).map(Number)).toEqual([
        index,
        160,
        tick,
        state,
        state & 1 ? 0 : 1,
        state & 2 ? 1 : 0,
      ]);
    }
  });
});
