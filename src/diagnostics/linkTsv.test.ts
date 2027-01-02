import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseSnapshot,
  readSnapshot,
  snapshotHeader,
  snapshotOrder,
  snapshotSamples,
} from './linkSnapshot';
import { parseCodes, readCodes, codesHeader, codesSamples } from './linkCodes';
import { snapshotReport, snapshotCsv } from './snapshotReport';
import { vpwCrc, hexText } from './vpw';
import { reviewVisit, visitCounts } from './visitReview';

const file = (name: string, text: string) => new File([text], name);
const lines = snapshotSamples.all.trimEnd().split('\n');
const prefix = (n: number) => lines.slice(0, n + 1).join('\n') + '\n';
const nominal = [
  5000, 4744, 4680, 4936, 5000, 4872, 4808, 4808, 4936, 4744, 4680, 4872, 4744, 4936, 4744, 4744,
  4936,
];
const wire = (...bytes: number[]) => hexText([...bytes, vpwCrc(bytes)]).replaceAll(' ', '');
function alter(s: string, row: number, col: number, value: string | number) {
  const v = s.split('\n'),
    parts = v[row].split('\t');
  parts[col] = String(value);
  v[row] = parts.join('\t');
  return v.join('\n');
}
// Cross-check with a string of bits, not the production transition loop.
function latest(rx: string, end: number) {
  const bits = Array.from(Buffer.from(rx, 'hex'))
    .map((x) => x.toString(2).padStart(8, '0'))
    .join('');
  const longs = Array.from(bits).filter((bit, i) => Number(bit) !== i % 2).length;
  return end - 164 - 35 * bits.length - 62 * longs - 240 - 1;
}
function checkTimes(
  s: string,
  row: number,
  rxIndex: number,
  t: number,
  accept: (text: string) => unknown,
) {
  const col = rxIndex + 1;
  const rx = s.split('\n')[row].split('\t')[rxIndex];
  const limit = latest(rx, t + 120000);
  const adjust = (j: number, n: number | string) => alter(s, row, j, n);
  const release = +s.split('\n')[row].split('\t')[col];
  for (const [field, n] of [
    [col, t],
    [col, t + 22],
    [col + 1, limit],
    [col + 1, release + 281],
    [col + 2, 1],
    [col + 2, 24],
  ]) {
    expect(() => accept(adjust(field, n))).not.toThrow();
  }
  for (const [field, n] of [
    [col, t - 1],
    [col, t + 23],
    [col + 1, limit + 1],
    [col + 1, release + 280],
    [col + 2, 0],
    [col + 2, 25],
  ]) {
    expect(() => accept(adjust(field, n))).toThrow(/timing|inconsistent/);
  }
  for (let j = col; j < col + 3; j++)
    for (const bad of ['01', '0e0', '1.0', '+7', '-7', ' 7', '7 ', '', '001000', '9999999']) {
      expect(() => accept(adjust(j, bad))).toThrow();
    }
}

describe('Closed Link Mode 01 snapshot', () => {
  it('accepts all and only complete ordered prefixes and keeps zeros distinct from missing rows', () => {
    expect(snapshotOrder.map((n) => n.toString(16).padStart(2, '0')).join(' ')).toBe(
      '0c 05 11 0b 0f 10 04 0d 0e 06 07 03 13 14 15 1c 01',
    );
    for (let n = 1; n <= 17; n++) {
      const snap = parseSnapshot(prefix(n));
      const report = snapshotReport(snap);
      expect(report).toMatchObject({
        recorded: n,
        complete: n === 17,
        expected: 17,
        origin: 'synthetic',
        hardwareVerified: false,
      });
      expect(snap.remaining).toEqual(snapshotOrder.slice(n));
      expect(report.readings.map((r) => r.pid)).toEqual(snapshotOrder.slice(0, n));
      expect(report.readings[0].value).toBe(0);
      const csv = snapshotCsv(report).trimEnd().split('\r\n');
      expect(csv).toHaveLength(18);
      expect(csv[1]).toContain('"true","0","rpm"');
      for (const row of csv.slice(1 + n)) {
        expect(row).toContain('"synthetic","false","partial"');
        expect(row).toContain('"false","",');
        expect(row).not.toContain('48 6B');
      }
    }
  });
  it('checks physical timing bounds for every index and frame size', () => {
    nominal.forEach((t, i) => checkTimes(prefix(i + 1), i + 1, 3, t, parseSnapshot));
  });
  it('validates both CRCs, actual request PID, response source, service, data width and order', () => {
    for (let i = 1; i <= 17; i++) {
      const s = prefix(i),
        fields = lines[i].split('\t');
      const data = Array.from(Buffer.from(fields[3], 'hex')).slice(0, -1);
      const badSource = data.slice();
      badSource[2] = 0x18;
      const wrongPid = data.slice();
      wrongPid[4] ^= 1;
      const freeze = data.slice();
      freeze[3] = 0x42;
      const tx = Array.from(Buffer.from(fields[2], 'hex')).slice(0, -1);
      tx[4] ^= 1;
      for (const [col, v] of [
        [0, '0' + i],
        [1, '00'],
        [2, wire(...tx)],
        [3, wire(...badSource)],
        [3, wire(...wrongPid)],
        [3, wire(...freeze)],
        [3, wire(...data, 0)],
        [3, wire(...data.slice(0, -1))],
        [2, fields[2].toLowerCase()],
        [3, fields[3].toLowerCase()],
      ] as const)
        expect(() => parseSnapshot(alter(s, i, col, v))).toThrow();
      for (const c of [2, 3]) {
        const bytes = Buffer.from(fields[c], 'hex');
        for (let j = 0; j < bytes.length * 8; j++) {
          const bad = Buffer.from(bytes);
          bad[j >> 3] ^= 1 << (j % 8);
          expect(() => parseSnapshot(alter(s, i, c, bad.toString('hex').toUpperCase()))).toThrow();
        }
      }
    }
  });
  it('rejects mixed records and malformed rows, including a broken tail after valid readings', () => {
    const s = snapshotSamples.short;
    for (const bad of [
      '',
      snapshotHeader + '\n',
      s + '\n',
      s.slice(0, -1),
      s.split('\n').slice(1).join('\n'),
      '\ufeff' + s,
      s.replaceAll('\n', '\r\n'),
      s.replaceAll('\t', ' '),
      s + '\0',
      s + 'X'.repeat(4097),
      s.replace('index', 'Index'),
      s + lines[4] + '\tX\n',
      s + lines[4].slice(0, -3) + '\n',
      s + lines[1] + '\n',
      s + codesSamples.one,
      s + lines[5] + '\n',
      snapshotSamples.all + lines[17] + '\n',
    ])
      expect(() => parseSnapshot(bad)).toThrow();
  });
  it('keeps status separate from measured values, secondary oxygen trim and unsupported monitors', () => {
    const a = snapshotReport(parseSnapshot(snapshotSamples.all)),
      b = snapshotReport(parseSnapshot(snapshotSamples.status));
    expect(a.readings.map((d) => d.value)).toEqual([
      0,
      21,
      (23 * 100) / 255,
      99,
      20,
      0,
      0,
      0,
      0,
      -2.34375,
      2.34375,
      null,
      null,
      0.45,
      0.44,
      null,
      null,
    ]);
    expect(a.readings[11].fuel).toEqual(['open loop, warm-up', 'no status']);
    expect(a.readings[12].sensors?.filter((x) => x.present).map((x) => x.label)).toEqual([
      'B1S1',
      'B1S2',
    ]);
    expect(a.readings[13]).toMatchObject({ unit: 'V', trimPercent: null, trimAvailable: false });
    expect(b.readings[13]).toMatchObject({
      unit: 'V',
      trimPercent: 0,
      trimAvailable: true,
      value: 0.215,
    });
    expect(b.readings[14]).toMatchObject({ trimPercent: 25, value: 0.98 });
    expect(a.readings[15].standard).toContain('California');
    expect(b.readings[15].standard).toContain('Federal');
    expect(b.readings[16].readiness).toMatchObject({ mil: true, confirmedCount: 2 });
    expect(
      b.readings[16].readiness?.monitors
        ?.filter((m) => m.status === 'incomplete')
        .map((m) => m.name),
    ).toEqual(['Oxygen sensor']);
    expect(
      a.readings[16].readiness?.monitors?.filter((m) => m.status === 'unsupported'),
    ).toHaveLength(4);
    const changed = (d: number[]) =>
      snapshotReport(
        parseSnapshot(alter(snapshotSamples.all, 17, 3, wire(0x48, 0x6b, 16, 65, 1, ...d))),
      ).readings[16];
    expect(
      changed([0x80, 0x71, 0, 0xff]).readiness?.monitors?.filter((m) => m.status === 'incomplete'),
    ).toHaveLength(1);
    expect(changed([0, 8, 0, 0]).readiness?.monitors).toBeNull();
    expect(snapshotCsv(b)).toContain('"true","0"');
  });
  it('keeps sample labels on renamed files, refuses BOM or a log, and never promotes an unknown file', async () => {
    expect((await readSnapshot(file('a.SNAPSHOT.TSV', snapshotSamples.all))).synthetic).toBe(true);
    const altered = alter(prefix(1), 1, 6, 12);
    expect((await readSnapshot(file('test.snapshot.tsv', altered))).synthetic).toBe(false);
    expect((await readSnapshot(file('rehearsal.snapshot.tsv', altered))).synthetic).toBe(true);
    expect(snapshotReport(parseSnapshot(altered))).toMatchObject({
      origin: 'unverified-file',
      hardwareVerified: false,
    });
    await expect(readSnapshot(file('file.snapshot.log', prefix(1)))).rejects.toThrow();
    await expect(readSnapshot(file('file.snapshot.tsv', '\ufeff' + prefix(1)))).rejects.toThrow();
    await expect(readSnapshot(file('file.snapshot.tsv', 'X'.repeat(4097)))).rejects.toThrow();
  });
});

describe('Single Mode 03 fragment', () => {
  it('decodes three slots with SAE families, zero padding and no completeness claim', async () => {
    for (const [s, expected] of [
      [codesSamples.empty, []],
      [codesSamples.one, ['P0300']],
      [codesSamples.two, ['P1234', 'U0123']],
      [codesSamples.three, ['C0002', 'B255A', 'P0026']],
    ] as const) {
      const r = await readCodes(file('renamed.codes.tsv', s));
      expect(r).toMatchObject({
        origin: 'synthetic',
        hardwareVerified: false,
        completeListVerified: false,
        codes: expected,
        gapUs: 11711,
      });
      expect(r.slots.slice(expected.length)).toEqual(Array(3 - expected.length).fill(null));
    }
  });
  it('strictly checks nominal times, both frame checksums, one row, source, padding and distinct entries', () => {
    const s = codesSamples.one;
    checkTimes(s, 1, 2, 4104, parseCodes);
    for (const bad of [
      s.replace('CD', 'CE'),
      s.replace('7A', '7B'),
      s.replace('1\t', '01\t'),
      codesHeader + '\n',
      s.slice(0, -1),
      s + s.split('\n')[1] + '\n',
      s.replaceAll('\n', '\r\n'),
      s.replaceAll('A', 'a'),
      '\ufeff' + s,
      snapshotSamples.short,
      'X'.repeat(512) + '\n',
      s.replace('686A', '686B'),
      s.replace('03CD', '07CD'),
      s.replace('\t7\n', '\t7\t\n'),
    ])
      expect(() => parseCodes(bad)).toThrow();
    for (const bytes of [
      [0x48, 0x6b, 0x10, 0x43, 1, 2, 1, 2, 0, 0],
      [0x48, 0x6b, 0x10, 0x43, 1, 2, 0, 0, 3, 4],
      [0x48, 0x6b, 0x10, 0x43, 0, 0, 0, 1, 0, 0],
      [0x48, 0x6b, 0x10, 0x43, 0, 1, 0, 2, 0, 1],
      [0x48, 0x6b, 0x18, 0x43, 1, 2, 3, 4, 5, 6],
      [0x48, 0x6b, 0x10, 0x47, 1, 2, 3, 4, 5, 6],
      [0x48, 0x6b, 0x10, 0x43, 1, 2, 3, 4],
      [0x48, 0x6b, 0x10, 0x43, 1, 1, 2, 3, 4, 5, 6],
    ])
      expect(() => parseCodes(alter(s, 1, 2, wire(...bytes)))).toThrow();
    const changed = alter(s, 1, 5, 9);
    expect(parseCodes(changed)).toMatchObject({
      origin: 'unverified-file',
      completeListVerified: false,
    });
    expect(parseCodes(changed, true).origin).toBe('synthetic');
  });
  it('does not mix the PID 01 count with a separate observation or reveal codes in counts', async () => {
    const r = await reviewVisit([
      file('synthetic.snapshot.tsv', snapshotSamples.status),
      file('x.codes.tsv', codesSamples.one),
      file('short.snapshot.tsv', snapshotSamples.short),
      file('bad.codes.tsv', snapshotSamples.all),
      file('zero.codes.tsv', codesSamples.empty),
    ]);
    expect(r.entries.map((x) => x.finding)).toEqual([
      'snapshot',
      'codes',
      'incomplete',
      'invalid',
      'codes',
    ]);
    expect(r.entries[0].counts).toMatchObject({ request: 17, reply: 17 });
    expect(r.entries[4].description).toContain('0 non-padding');
    expect(visitCounts(r)).toMatchObject({
      flagged: 2,
      declaredExamples: 4,
      entries: 5,
      types: { snapshot: 2, codes: 3 },
    });
    expect(JSON.stringify(visitCounts(r))).not.toMatch(/P0300|\.tsv|486B|raw/i);
    await expect(readCodes(file('wrong.snapshot.tsv', codesSamples.one))).rejects.toThrow();
    await expect(readCodes(file('empty.codes.tsv', ''))).rejects.toThrow();
  });
});
const samples = process.env.WRAITH_TSV_SAMPLES;
it.skipIf(!samples)('matches the exact Link-generated TSVs in a separate local checkout', () => {
  for (const [kind, table] of [
    ['codes', codesSamples],
    ['snapshot', snapshotSamples],
  ] as const) {
    for (const [k, v] of Object.entries(table)) {
      expect(
        readFileSync(
          join(samples!, kind, 'synthetic', 'synthetic-' + k + '.' + kind + '.tsv'),
          'utf8',
        ),
      ).toBe(v);
    }
  }
});
