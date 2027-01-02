import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { it, describe, expect } from 'vitest';
import { digitalCsv, parseDigital, readDigital } from './digitalTrace';

// Independent ideal timing vector, used only in tests. The actual Link traces
// use variable widths, sub-microsecond ticks and simultaneous transitions.
const result =
  'PROBE READY 1 1234ABCD 0\nPROBE RESULT 1 1234ABCD 2 25 50 4744 82 6000 0 0 1 486B10410008108000BB\n';
const request = '686AF1010017';
const reply = '486B10410008108000BB';
function points(bytes: string, start: number, bit: number) {
  const binary = Array.from(bytes, (ch) => parseInt(ch, 16).toString(2).padStart(4, '0')).join('');
  const points = [
    [start, bit],
    [(start += 200), 0],
  ];
  for (let i = 0; i < binary.length; i++) {
    const nextActive = i % 2 === 0;
    start += (binary[i] === '1') !== nextActive ? 64 : 128;
    points.push([start, nextActive ? bit : 0]);
  }
  return points;
}
function synthetic(input = result, query = request, response = reply, start = 6000, clock = 160) {
  const p = [...points(query, 0, 3), ...points(response, start, 2)];
  const [a, b] = input.trim().split('\n');
  return [
    a,
    'PROBE CHECK 1 1234ABCD FEDCBA90 0',
    b,
    'PROBE TRACE 1 1234ABCD ' + clock + ' ' + p.length + ' 0',
    ...p.map(([t, f], i) => 'E ' + i + ' ' + t * clock + ' ' + f),
    'PROBE END 1 1234ABCD 1',
    '',
  ].join('\n');
}
const good = synthetic();
describe('separate, digital-only first-read traces', () => {
  it('pairs the raw result, checks independent frames and preserves native time and channel polarity', () => {
    for (const rate of [80, 160, 240]) {
      const r = parseDigital(
        'PROBE',
        result,
        synthetic(result, request, reply, 6000, rate).replaceAll('\n', '\r\n'),
      );
      expect(r.rate).toEqual(rate);
      expect(r.send).toMatchObject({
        hex: '68 6A F1 01 00 17',
        crc: true,
        nominal: true,
        worstUs: 0,
      });
      expect(r.echo).toEqual(r.send);
      expect(r.send.intervals).toHaveLength(49);
      expect(r.send.intervals[0]).toMatchObject({
        bit: 'SOF',
        ticks: 200 * rate,
        active: true,
        inScreen: true,
      });
      expect(r.echo.edges.at(-1)).toEqual(4744 * rate);
      expect(r.lagUs).toEqual(Array(50).fill(0));
      expect(r.later[0]).toMatchObject({ hex: '48 6B 10 41 00 08 10 80 00 BB', crc: true });
      expect(r.later[0].intervals).toHaveLength(81);
      expect(r).toMatchObject({
        laterEdges: 82,
        requestAgrees: true,
        replyAgrees: true,
        gapUs: 1256,
        warnings: [],
      });
      const csv = digitalCsv(r).trim().split('\n');
      expect(csv).toHaveLength(133);
      expect(csv[1]).toBe('PROBE,false,0,' + rate + ',0,0.000000,0,1');
      expect(csv[2]).toMatch(/,200\.000000,1,0$/);
      expect(csv[51]).toMatch(/,6000\.000000,1,1$/);
    }
  });
  it('rejects malformed, incomplete, unsafe-to-combine or timer-only evidence', async () => {
    for (const [before, after] of [
      ['PROBE CHECK', 'FIXTURE CHECK'],
      ['PROBE TRACE', 'PROBE TRACE 1'],
      ['PROBE END', 'TIMER END'],
      ['ABCD 1\n', 'ABCD 0\n'],
      ['PROBE RESULT', 'FIXTURE RESULT'],
      ['READY 1 1234', 'READY 1 5432'],
      ['FEDCBA90 0', 'FEDCBA90 151'],
      ['FEDCBA90', 'fedcba90'],
      [' 160 132 0', ' 60 132 0'],
      [' 160 132 0', ' 160 132 1'],
      [' 160 132 0', ' 160 133 0'],
      ['E 0 0 3', 'E 0 0 4'],
      ['E 0 0 3', 'E 0 0 0'],
      ['E 1 32000 0', 'E 1 0 0'],
      ['E 1 32000 0', 'E 1 32000 3'],
      ['E 1 32000 0', 'E 2 32000 0'],
      ['E 0 0 3', 'E 0 0 3\r\r'],
      ['E 0 0 3', 'E 0 0 3\u0000'],
      ['ABCD 1\n', 'ABCD 1\n\n'],
      [' 6000 0', ' 6001 0'],
    ]) {
      const changed = good.replace(before, after);
      expect(changed, before).not.toEqual(good);
      expect(() => parseDigital('PROBE', result, changed), before).toThrow();
    }
    expect(() => parseDigital('PROBE', result, good.replaceAll('PROBE', 'TIMER'))).toThrow();
    expect(() => parseDigital('FIXTURE', result, good)).toThrow();
    for (const name of ['one.timer.log', 'one.fixture.log', 'one.probe.log.txt', 'one.log'])
      await expect(readDigital('PROBE', result, new File([good], name))).rejects.toThrow();
    for (const invalid of ['', good.repeat(40), '\uFEFF' + good, new Uint8Array([0xff])])
      await expect(
        readDigital('PROBE', result, new File([invalid], 'one.probe.log')),
      ).rejects.toThrow();
  });
  it('can show conflicting evidence without certifying a reported reply', () => {
    for (const log of [
      synthetic(result, request, '486B10410008108000BA'),
      synthetic(result, '686AF1010016'),
      synthetic(result, request, reply, 6004),
      good.replace('E 1 32000 0', 'E 1 35000 0'),
      good.replace('E 0 0 3', 'E 0 5000 3'),
    ]) {
      const r = parseDigital('PROBE', result, log);
      expect(r.replyAgrees).toBe(false);
      expect(r.warnings).toContain(
        'The edge trace does not corroborate the reply claimed in the two-line result.',
      );
    }
    // Gradually remove an initial offset. Every individual width remains
    // within limits, so the first edge and total-count guards are isolated.
    const delayed = good.replace(
      /^E (\d+) (\d+) ([03])$/gm,
      (_, idx, tick, flags) =>
        'E ' + idx + ' ' + (Number(tick) + 160 * Math.max(0, 23 - 4 * Number(idx))) + ' ' + flags,
    );
    const lateStart = parseDigital('PROBE', result, delayed);
    expect(lateStart.send.nominal && lateStart.echo.nominal).toBe(true);
    expect(lateStart.disputed).toBe(true);
    expect(lateStart.warnings.join(' ')).toMatch(/first SEND/);
    const edgeOnly = result.replace(
      '2 25 50 4744 82 6000 0 0 1 486B10410008108000BB',
      '-7 25 50 4744 0 0 0 0 1 -',
    );
    const extra = parseDigital('PROBE', edgeOnly, synthetic(edgeOnly));
    expect(extra).toMatchObject({
      requestAgrees: false,
      replyAgrees: false,
      disputed: true,
      laterEdges: 82,
    });
    expect(extra.warnings.join(' ')).toMatch(/later transitions/);
    const late = result.replace('6000', '118000');
    const longFrame = parseDigital('PROBE', late, synthetic(late, request, reply, 118000));
    expect(longFrame.replyAgrees).toBe(false);
    expect(longFrame.warnings.join(' ')).toMatch(/receive deadline/);
    const early = result.replace('6000', '5025');
    const r = parseDigital('PROBE', early, synthetic(early, request, reply, 5024));
    expect(r).toMatchObject({ gapUs: 280, requestAgrees: true, replyAgrees: false });
    expect(r.later[0].crc).toBe(true);
  });
  it('keeps data from an overflowing buffer for inspection without promoting it', () => {
    const fill = Array.from(
      { length: 636 },
      (_, i) => 'E ' + (132 + i) + ' ' + (3000000 + i * 80) + ' ' + (i % 2 === 0 ? 2 : 0),
    );
    const log = good
      .replace('132 0\nE 0', '768 5\nE 0')
      .replace('PROBE END', fill.join('\n') + '\nPROBE END');
    const r = parseDigital('PROBE', result, log);
    expect(r).toMatchObject({ dropped: 5, requestAgrees: false, replyAgrees: false });
    expect(r.samples).toHaveLength(768);
  });
});
async function pair(path: string) {
  const name = path.replace(/\.txt$/, '.log');
  return readDigital(
    name.endsWith('.probe.log') ? 'PROBE' : 'FIXTURE',
    readFileSync(path, 'utf8'),
    new File([readFileSync(name, 'utf8')], basename(name)),
  );
}
if (process.env.WRAITH_TRACE_PAIRS) {
  it('agrees with all compiled Link specimen pairs without promoting quiet, early or corrupted traffic', async () => {
    const dir = process.env.WRAITH_TRACE_PAIRS!;
    const files = readdirSync(dir).filter((n) => /^synthetic-.*\.(probe|fixture)\.txt$/.test(n));
    expect(files.length).toBeGreaterThanOrEqual(18);
    for (const file of files) {
      const r = await pair(join(dir, file));
      const scenario = file.slice('synthetic-'.length).split('.')[0];
      expect(r.requestAgrees, file).toBe(['quiet', 'early', 'crc', 'match'].includes(scenario));
      expect(r.replyAgrees, file).toBe(scenario === 'match');
      if (scenario === 'early') {
        expect(r.gapUs).toEqual(279.75);
        expect(r.later[0].crc).toBe(true);
      }
      if (scenario === 'crc') expect(r.later[0].crc).toBe(false);
      if (scenario === 'no_echo') expect(r.echo.edges).toEqual([]);
    }
  });
}
if (process.env.WRAITH_TIMER_TRACE && process.env.WRAITH_DESK_FIXTURE) {
  it('refuses the original internal timer log even with a digital extension', async () => {
    const buffer = readFileSync(process.env.WRAITH_TIMER_TRACE!, 'utf8');
    const desk = readFileSync(process.env.WRAITH_DESK_FIXTURE!, 'utf8');
    for (const name of ['session.timer.log', 'session.fixture.log'])
      await expect(readDigital('FIXTURE', desk, new File([buffer], name))).rejects.toThrow();
  });
}
if (process.env.WRAITH_DESK_FIXTURE) {
  it('decodes the independently captured isolated echo on both digital pins', async () => {
    const r = await pair(process.env.WRAITH_DESK_FIXTURE!);
    expect(r.samples).toHaveLength(77);
    expect(r.send.edges).toHaveLength(50);
    expect(r.echo.edges).toHaveLength(50);
    expect(r.send.hex).toBe('68 6A F1 01 00 17');
    expect(r.echo.hex).toBe(r.send.hex);
    expect(r.echo.edges[49] / r.rate).toBeCloseTo(4749.7375);
    expect(r).toMatchObject({ requestAgrees: true, replyAgrees: false, later: [], warnings: [] });
  });
}

describe('visit inventory keeps profiles and traces separate', () => {
  it('pairs by original stem and content, discloses disagreement and exports no raw file data', async () => {
    const { reviewVisit, visitCounts } = await import('./visitReview');
    const log = new File([good], 'session.probe.log');
    const record = new File([result], 'session.probe.txt');
    const r = await reviewVisit([log, record]);
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0].files).toHaveLength(2);
    expect(r.entries[0]).toMatchObject({ finding: 'support', problem: false, kind: 'probe' });
    expect(JSON.stringify(visitCounts(r))).not.toMatch(/session|ABCD|486B10|00BB|SHA/i);
    const split = await reviewVisit([record, new File([good], 'elsewhere.probe.log')]);
    expect(split.entries.map((e) => e.finding)).toEqual(['support', 'missing-result']);
    const conflict = await reviewVisit([
      record,
      new File([synthetic(result, request, reply, 6010)], log.name),
    ]);
    expect(conflict.entries[0]).toMatchObject({ finding: 'conflict', problem: true });
    expect(visitCounts(conflict).outcomes.support).toBeUndefined();
    for (const bad of [
      good.replace('E 0 0 3', 'E 0 0 4'),
      good.replace('READY 1 1234', 'READY 1 1235'),
      good.replaceAll('PROBE', 'FIXTURE'),
      '\uFEFF' + good,
    ])
      expect((await reviewVisit([record, new File([bad], log.name)])).entries[0].finding).toBe(
        'invalid',
      );
    expect((await reviewVisit([new File([result], 'session.timer.log')])).entries[0].finding).toBe(
      'unknown',
    );
    expect(
      (await reviewVisit([new File([result], 'session.fixture.txt')])).entries[0].finding,
    ).toBe('invalid');
  });
});
