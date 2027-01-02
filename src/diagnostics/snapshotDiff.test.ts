import { nativeTable as nativeSample } from './recordingExamples';
import { it, describe, expect } from 'vitest';
import { snapshotSamples, snapshotOrder } from './linkSnapshot';
import { vpwCrc, octet } from './vpw';
import {
  comparisonCsv,
  deltaText,
  differenceText,
  diffSnapshots,
  openForComparison,
  selectSnapshot,
  valueText,
  trimText,
} from './snapshotDiff';
const { all, short, status } = snapshotSamples;
const sample = (s: string) => selectSnapshot(s, null, 'Private file name', true);
const diff = (a: string, b: string) => diffSnapshots(sample(a), sample(b));
const prefix = (s: string, n: number) =>
  s
    .split('\n')
    .slice(0, n + 1)
    .join('\n') + '\n';
const later = all.replace('17814', '17914');
const file = (v: string, n = 'capture.snapshot.tsv') => new File([v], n);
function data(pid: number, fields: number[], original = all) {
  const bytes = [0x48, 0x6b, 0x10, 0x41, pid, ...fields];
  const response = [...bytes, vpwCrc(bytes)].map(octet).join('');
  return original.replace(new RegExp('486B1041' + octet(pid) + '[A-F0-9]+'), response);
}
describe('snapshot comparison', () => {
  it('checks the original data, excludes same-file repeats and transport timing from the value delta', () => {
    const a = diff(all, all),
      t = diff(all, later);
    expect(a).toMatchObject({
      paired: 17,
      changed: 0,
      unchanged: 17,
      missing: 0,
      sameFile: true,
      origin: 'synthetic',
      hardwareVerified: false,
    });
    expect(t).toMatchObject({ paired: 17, changed: 0, unchanged: 17, missing: 0, sameFile: false });
    expect(t.rows[0].after?.turnaroundUs).toEqual(t.rows[0].before!.turnaroundUs + 100);
    expect(t.rows[0].change).toEqual(0);
    expect(deltaText(t.rows[0])).toBe('Unchanged');
    expect(JSON.stringify(t)).not.toContain('Private file name');
    expect(JSON.stringify(t)).not.toContain('index\\tpid\\t');
  });
  it('compares every one of 289 valid prefix-length combinations without filling gaps', () => {
    const files = snapshotOrder.map((_, i) => sample(prefix(all, i + 1)));
    for (const [i, a] of files.entries())
      for (const [j, b] of files.entries()) {
        const d = diffSnapshots(a, b);
        const m = 1 + Math.min(i, j);
        expect(d).toMatchObject({
          paired: m,
          unchanged: m,
          missing: 17 - m,
          changed: 0,
          sameFile: i === j,
        });
        expect(d.monitors === null).toBe(m < 17);
        expect(
          d.rows.filter(
            (r) =>
              r.result === 'missing' && !r.paired && r.change === null && r.trimChange === null,
          ),
        ).toHaveLength(17 - m);
      }
    const d = diff(short, all);
    expect(deltaText(d.rows[3])).toEqual('No pair');
    expect(d.rows[3].after?.value).toBe(99);
    expect(d.rows[3].before).toBeNull();
  });
  it('distinguishes readiness, status, trim and secondary oxygen voltage', () => {
    const d = diff(all, status);
    expect(d.rows.filter((x) => x.result === 'changed').map((r) => r.id)).toEqual([
      '14',
      '15',
      '1C',
      '01',
    ]);
    expect(d.monitors?.filter((m) => m.changed)).toEqual([
      { name: 'Oxygen sensor', before: 'complete', after: 'incomplete', changed: true },
      { name: 'EGR', before: 'unsupported', after: 'complete', changed: true },
    ]);
    expect(d.rows[16].change).toBeNull();
    expect(valueText(d.rows[16].after!)).toBe('MIL on · 2 confirmed');
    expect(valueText(d.rows[12].before!)).toBe('B1S1 · B1S2');
    expect(deltaText(d.rows[15])).toBe('Status changed');
    expect(deltaText(d.rows[13])).toBe('-0.235 V');
    expect(deltaText(d.rows[14])).toBe('+0.54 V');
    expect(d.rows[14].after?.trimPercent).toEqual(25);
    expect(d.rows[14].trimChange).toBeNull();
  });
  it('retains unavailable oxygen trim separately from a valid zero at the same voltage', () => {
    const supplied = data(0x15, [0x58, 0x80]);
    const d = diff(all, supplied);
    expect(d.changed).toBe(1);
    expect(d.rows[14]).toMatchObject({
      availabilityChanged: true,
      trimChange: null,
      result: 'changed',
      change: 0,
    });
    expect(trimText(d.rows[14].before!)).toBe('Trim unavailable');
    expect(trimText(d.rows[14].after!)).toBe('Trim 0%');
    expect(deltaText(d.rows[14])).toBe('Voltage unchanged');
    const other = diff(supplied, data(0x15, [0x58, 0x7f]));
    expect(other.rows[14]).toMatchObject({
      availabilityChanged: false,
      trimChange: -0.78125,
      change: 0,
    });
    expect(deltaText(other.rows[14])).toBe('Voltage unchanged');
    expect(diff(supplied, all).rows[14].trimChange).toBeNull();
  });
  it('detects a change isolated to lamp state without inventing codes or different monitors', () => {
    const d = diff(all, data(1, [0x80, 7, 0x65, 0]));
    expect(d.changed).toBe(1);
    expect(d.monitors?.every((m) => !m.changed)).toBe(true);
    expect(d.rows[16].after?.readiness).toMatchObject({ mil: true, confirmedCount: 0 });
    expect(diff(all, data(1, [1, 15, 0x65, 0])).monitors).toBeNull();
  });
  it('uses B minus A and points for percentages, keeps both sets of raw data in exports', () => {
    const b = data(0x11, [0]);
    const d = diff(all, b);
    expect(d.rows[2].deltaUnit).toBe('percentage points');
    expect(deltaText(d.rows[2])).toBe('-9.0196 pp');
    expect(deltaText(diff(b, all).rows[2])).toBe('+9.0196 pp');
    expect(differenceText(-0.00000001, 'V')).toBe('0 V');
    const csv = comparisonCsv(diff(all, short));
    const [header, ...lines] = csv.trimEnd().split('\r\n');
    expect(lines).toHaveLength(17);
    for (const key of [
      'reference_rx_hex',
      'reference_tx_hex',
      'comparison_rx_hex',
      'comparison_tx_hex',
      'comparison_mil_on',
      'reference_trim_available',
      'same_file',
      'difference_unit',
    ])
      expect(header.split(',')).toContain(key);
    expect(lines[0]).toContain('"same","true","true","0","0","rpm","0"');
    expect(lines[3]).toContain('"missing","true","false","99","","kPa","",""');
    expect(lines[3]).toContain('"48 6B 10 41 0B 63 CC",""');
    expect(lines.every((s) => s.startsWith('"synthetic","false","10",'))).toBe(true);
    expect(csv).not.toContain('Private file name');
  });
  it('keeps renamed examples and their valid prefixes synthetic and rejects mixed origins', async () => {
    const a = await openForComparison(file(all));
    const b = await openForComparison(file(prefix(all, 1)));
    const c = await openForComparison(file(later));
    expect(a.report.origin).toBe('synthetic');
    expect(b.report.origin).toBe('synthetic');
    for (const n of [1, 3, 17])
      expect((await openForComparison(file(prefix(nativeSample, n)))).report.origin).toBe(
        'synthetic',
      );
    expect(c.report.origin).toBe('unverified-file');
    expect(c.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await openForComparison(file(later, 'practice-alt.snapshot.tsv'))).report.origin).toBe(
      'synthetic',
    );
    expect(() => diffSnapshots(a, c)).toThrow(/Mixed origins/);
    expect(() => diffSnapshots(c, b)).toThrow(/Mixed origins/);
    expect(diffSnapshots(c, c).sameFile).toBe(true);
  });
  it('rejects incorrect size, type, source, timing, order, encoding or checksum atomically', async () => {
    const invalid = [
      file('', 'missing.snapshot.tsv'),
      file(all, 'wrong.codes.tsv'),
      file('0'.repeat(4097)),
      file('\ufeff' + all),
      file(all.trimEnd()),
      file(all.replace('0C8B', '0C80')),
      file(all.replace('486B10', '486B11')),
      file(all.replace('17814', '5010')),
      file(all.replace('2\t05', '2\t06')),
      file(all.replaceAll('\n', '\r\n')),
    ];
    for (const f of invalid) await expect(openForComparison(f)).rejects.toThrow();
  });
});
