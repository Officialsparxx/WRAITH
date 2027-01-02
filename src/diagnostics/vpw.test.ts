import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  channelByPid,
  decodeScalar,
  hexText,
  inspectVpw,
  pid00Request,
  vpwCrc,
  vpwSummary,
} from './vpw';
import { countsOnly, decodePair, example, scenarios } from './linkReview';
import { parseLinkFixture } from './linkFixture';
import catalog from './catalog.json';

const valid = '48 6B 10 41 00 08 10 80 00 BB';
const sample =
  'FIXTURE READY 1 1234ABCD 0\nFIXTURE RESULT 1 1234ABCD 2 25 50 4750 82 6000 0 0 1 486B10410008108000BB\n';
const health =
  '# rev-c\t2027-01-01T12:00:00-06:00\t' +
  'a'.repeat(64) +
  '\trest_mV=0\nesp_seconds\tedges\thigh_ms\tdropped_total\n';
const messages = 'milliseconds\tbytes\tresult\n';
const frame = (...bytes: number[]) => inspectVpw(hexText([...bytes, vpwCrc(bytes)]), 5, 'good');
const response = (...payload: number[]) => frame(0x48, 0x6b, 0x10, ...payload);

describe('VPW frame review', () => {
  it('uses independent SAE-J1850 CRC vectors and recognizes complete discovery only', () => {
    expect(vpwCrc([0, 255, 0x55, 0x11])).toBe(0xb8);
    expect(vpwCrc([...new TextEncoder().encode('123456789')])).toBe(0x4b);
    expect(inspectVpw(pid00Request, 52, 'good')).toMatchObject({
      kind: 'request',
      source: 'F1',
      expectedCrc: '17',
    });
    expect(inspectVpw(valid, 52, 'good')).toMatchObject({
      kind: 'reply',
      source: '10',
      supported: [5, 12, 17],
    });
    expect(response(0x41, 0x20, 0x80, 0, 0, 1).supported).toEqual([0x21, 0x40]);
    expect(response(0x41, 0x00, 0, 0, 0, 0).supported).toEqual([]);
    expect(response(0x41, 0, 1, 2, 3).kind).toBe('damaged');
    expect(frame(0x28, 0x6b, 0x10, 0x41, 0, 0, 0, 0, 0).kind).toBe('unknown');
    expect(frame(0x48, 0x6b, 0xf1, 0x41, 0, 0, 0, 0, 0).kind).toBe('unknown');
    expect(response(0x7f, 1, 0x11)).toMatchObject({ kind: 'negative', source: '10' });
    expect(response(0x7f, 1, 0x11, 0).kind).toBe('damaged');
    expect(response(0x62, 0x41, 0x0c, 0, 0).kind).toBe('unknown');
    expect(response(0x41, 0xf3, 0xaa, 0x1b).detail).toContain('AA 1B');
  });
  it('retains damaged and unfamiliar traffic without trusting embedded values', () => {
    for (const reported of ['long', 'broken', 'crc'] as const) {
      const record = inspectVpw(valid, 57, reported);
      expect(record).toMatchObject({ kind: 'damaged', hex: valid, reported });
      expect(record.supported).toBeUndefined();
    }
    const bytes = valid.split(' ').map((x) => parseInt(x, 16));
    for (let i = 0; i < 80; i++) {
      const changed = bytes.slice();
      changed[i >> 3] ^= 1 << (i % 8);
      expect(inspectVpw(hexText(changed), 0, 'good').kind).toBe('damaged');
    }
    expect(inspectVpw('41', 0, 'broken').kind).toBe('damaged');
    for (const input of ['', '00 01 G0', '01 10\nAA', 'AA '.repeat(32) + 'FF'])
      expect(() => inspectVpw(input, 1, 'good')).toThrow();
  });
  it('uses the Rust catalog lengths, scales, signedness and true zero', () => {
    expect(channelByPid.size).toBe(75);
    for (const { pid, dataBytes, name, unit } of catalog.filter((s) => s.unit !== 'bitmap')) {
      const data = [...Array<number>(dataBytes)].fill(0);
      expect(decodeScalar(pid, data)).toMatchObject({ name, unit });
      expect(decodeScalar(pid, data.slice(1))).toBeUndefined();
      expect(decodeScalar(pid, [...data, 0])).toBeUndefined();
      expect(Number.isFinite(decodeScalar(pid, data.fill(255))?.value)).toBe(true);
    }
    expect(response(0x41, 12, 0, 0).reading?.value).toBe(0);
    expect(response(0x41, 12, 0x0f, 0xa0).reading?.value).toBe(1000);
    expect(response(0x41, 0x14, 0xbe, 255).detail).toContain('0.95 V · trim unavailable');
    expect(response(0x41, 0x34, 0x80, 0, 0x80, 0).detail).toContain('1 ratio · 0 mA');
    expect(response(0x41, 0x32, 0xff, 0xff).reading?.value).toBe(-0.25);
    expect(response(0x41, 12, 0).reading).toBeUndefined();
    expect(response(0x41, 3, 2, 0).detail).toContain('closed loop');
    expect(response(0x41, 1, 0x82, 0, 0, 0).detail).toContain(
      'MIL commanded on · confirmed count 2',
    );
    expect(response(0x43, 1, 0x33, 0x41, 0x01, 0, 0).detail).toContain('P0133 C0101');
    expect(response(0x47, 0, 0, 0, 1, 0, 0).kind).toBe('damaged');
    expect(response(0x49, 4, 1, 0x41, 0x42, 0x43, 0x44).detail).toContain('partial only');
    expect(response(0x42, 12, 0, 0x0f, 0xa0).detail).toContain('Freeze frame 00');
    expect(response(0x42, 12, 0, 0x0f, 0xa0).reading).toBeUndefined();
  });
  it('separates sources, raw, echoes, corruption and aggregate-only export', () => {
    const review = example('traffic');
    const summary = vpwSummary(review.frames);
    expect(summary.discovery).toEqual(['10', '18']);
    const values = summary.latest.filter((f) => f.pid === 12);
    expect(values.map((v) => [v.source, v.reading?.value])).toEqual([
      ['10', 0],
      ['18', 1000],
    ]);
    expect(summary.counts).toEqual({ request: 2, reply: 6, negative: 1, damaged: 1, unknown: 1 });
    expect(JSON.stringify(countsOnly(review))).not.toMatch(
      /48 6B|F1|Engine|header|ABC|source"|1000|value/,
    );
  });
  it('follows appended files only and preserves privacy of an ordinary summary', () => {
    const h = health + '1\t50\t0\t0\n';
    const a = decodePair(h, messages + '994\t' + pid00Request + '\tgood\n');
    const b = decodePair(h + '2\t82\t1\t0\n', a.data + '1012\t' + valid + '\tgood\n', a);
    expect(b.review.frames[0]).toBe(a.review.frames[0]);
    expect(b.review.frames[1].supported).toEqual([5, 12, 17]);
    expect(JSON.stringify(b.review.summary)).not.toContain('48 6B');
    expect(decodePair(b.health, b.data, b)).toBe(b);
    expect(() => decodePair(h, a.data, b)).toThrow(/restarted/);
    expect(() => decodePair(h.replace('12:00', '13:00'), a.data, a)).toThrow(/restarted/);
    expect(() => decodePair(h, a.data + '1\tAA\tgo', a)).toThrow(/Malformed/);
    expect(a.review.frames.length).toBe(1);
  });
});

describe('isolated PID 00 result v1', () => {
  it('retains the exact bench verdict and never promotes an output count to a reply', () => {
    for (const key of Object.keys(scenarios) as Array<keyof typeof scenarios>) {
      const trial = example(key);
      expect(trial.origin).toBe('example');
      if (key !== 'traffic') expect(!!trial.fixture?.reply).toBe(key === 'match');
    }
    expect(parseLinkFixture(sample.replaceAll('\n', '\r\n')).reply?.supported).toEqual([5, 12, 17]);
    expect(parseLinkFixture(sample.replace('6000', '5031')).startUs).toBe(5031);
    expect(() => parseLinkFixture(sample.replace('6000', '5030'))).toThrow();
    for (const [before, after] of [
      ['READY 1', 'READY 2'],
      ['RESULT 1 1234ABCD', 'RESULT 1 1234ABCE'],
      ['ABCD 0\n', 'ABCD 151\n'],
      ['2 25', '2 24'],
      ['2 25', '-8 25'],
      ['50 4750', '49 4750'],
      ['50 4750', '50 4767'],
      [' 82 ', ' 81 '],
      ['6000', '124743'],
      [' 0 0 1 486', ' 0 1 1 486'],
      [' 0 0 1 486', ' 0 0 25 486'],
      ['486B10', '486B18'],
      ['00BB', '00BA'],
      ['486B10410008108000BB', '-'],
      ['RESULT 1', 'STOP unarmed\nFIXTURE RESULT 1'],
    ])
      expect(() => parseLinkFixture(sample.replace(before, after)), before).toThrow();
    for (const text of [
      sample + sample,
      sample + '\n',
      sample.slice(0, -4),
      'FIXTURE STOP preflight\n',
      sample.replace(' 0\n', ' 0\r\r\n'),
      'X'.repeat(513),
    ])
      expect(() => parseLinkFixture(text)).toThrow();
  });
});

// Optional cross-project acceptance check. The regular suite is self-contained.
if (process.env.WRAITH_LINK_SAMPLES) {
  it('accepts every supplied WRAITH-Link synthetic specimen and matches the published verdicts', () => {
    const root = process.env.WRAITH_LINK_SAMPLES!;
    const results: Record<string, number> = {};
    for (const file of readdirSync(root).filter((x) => x.endsWith('.fixture.txt'))) {
      results[file.split('.')[0]] = parseLinkFixture(readFileSync(join(root, file), 'utf8')).code;
    }
    expect(results).toMatchObject({
      'match-281': 2,
      busy: -1,
      'no-echo': -2,
      'echo-only': -7,
      'crc-error': -9,
      match: 2,
    });
  });
}
if (process.env.WRAITH_OBSERVATIONS) {
  it('audits the four original local recordings without changing them', () => {
    const roots = process.env.WRAITH_OBSERVATIONS!.split(';');
    const audits = roots.flatMap((root) =>
      readdirSync(root)
        .filter((f) => f.endsWith('.health.tsv'))
        .sort()
        .map((f) => {
          const get = (name: string) => readFileSync(join(root, name), 'utf8');
          const snapshot = decodePair(get(f), get(f.replace('.health.tsv', '.txt')));
          const { ticks, status, edges, frames } = snapshot.review.summary!;
          return [ticks, status, edges, frames];
        }),
    );
    expect(audits).toEqual([
      [101, 'stopped', 0, 0],
      [383, 'stopped', 0, 0],
      [207, 'unconfirmed', 0, 0],
      [348, 'stopped', 0, 0],
    ]);
  });
}
