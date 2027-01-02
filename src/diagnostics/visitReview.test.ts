import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { reviewVisit, visitCounts, compareInventory } from './visitReview';
import { traceExample } from './serialTrace';
import { scopeExample } from './linkScope';
import { frameBlob, manualFrames } from './frameArchive';
const file = (name: string, data: unknown) =>
  new File([typeof data === 'string' ? data : JSON.stringify(data)], name);
const header = 'listen-20261125-192715-112234';
const health = file(
  header + '.health.tsv',
  '# rev-c\t2026-11-25T19:27:15-06:00\t' +
    'a'.repeat(64) +
    '\trest_mV=0\nesp_seconds\tedges\thigh_ms\tdropped_total\n1\t4\t3\t0\n2\t0\t0\t0\n3\t0\t0\t0\n# stopped\tframes=1\tinvalid_serial=0\tmissing_ticks=0\n',
);
const frames = file(
  header + '.txt',
  'milliseconds\tbytes\tresult\n1000\t48 6B 10 41 00 08 10 80 00 BB\tgood\n',
);
const privateNote = file('secret-VIN-notes.json', {
  schemaVersion: 1,
  artifactType: 'wraith-visit-notes',
  hardwareVerified: false,
  provenance: 'operator-notes',
  marks: [
    { hostUnixMs: 41374010000, elapsedMs: 0, event: 'Key on', note: 'My private observation.' },
  ],
});
const stored = (dir: string, pattern: RegExp) =>
  readdirSync(dir)
    .filter((s) => pattern.test(s))
    .map((name) => new File([readFileSync(join(dir, name))], name));

describe('Independent visit evidence', () => {
  it('pairs by exact original name and reports each finding separately', async () => {
    const r = await reviewVisit([
      frames,
      privateNote,
      file('example.elm.json', traceExample('matching')),
      health,
      file('no.elm.json', traceExample('noData')),
      file('local.scope.txt', scopeExample('quiet')),
    ]);
    expect(r.entries.map((e) => e.finding)).toEqual([
      'support',
      'manual',
      'support',
      'no-response',
      'quiet',
    ]);
    expect(r.entries[0].files).toHaveLength(2);
    expect(r.entries[0].counts?.reply).toBe(1);
    expect(r.entries[2].description).toContain('1 complete diagnostic command');
    expect(r.entries[3].description).toContain('NO DATA');
    expect(r.entries[3].problem).toBe(true);
    expect(r.entries[4].description).toContain('2,343,750');
    expect(JSON.stringify(r)).not.toContain('My private observation');
    const counts = visitCounts(r);
    expect(counts).toMatchObject({
      flagged: 1,
      entries: 5,
      declaredExamples: 2,
      types: { listener: 1, notes: 1, elm: 2, scope: 1 },
      outcomes: { support: 2 },
    });
    expect(JSON.stringify(counts)).not.toMatch(
      /VIN|2026|192715|secret|notes\.json|41 00|48 6B|[0-9a-f]{64}|sha256|ticks/,
    );
  });
  it('compares file bytes and names only, never trusted claims about earlier checks', async () => {
    const prior = await reviewVisit([frames, health, privateNote]);
    const same = await reviewVisit([privateNote, health, frames]);
    prior.entries[0].description = 'not evidence';
    expect(compareInventory(same, prior)).toEqual({
      matches: 3,
      changed: [],
      missing: [],
      added: [],
    });
    expect(same.entries[1].description).not.toContain('not evidence');
    const revised = await reviewVisit([
      health,
      file(frames.name, 'changed'),
      file('extra.json', {}),
    ]);
    expect(compareInventory(revised, prior)).toEqual({
      matches: 1,
      changed: [frames.name],
      missing: [privateNote.name],
      added: ['extra.json'],
    });
    expect(() => compareInventory(revised, { ...prior, hardwareVerified: true })).toThrow();
    prior.entries[0].files[0].sha256 = null;
    expect(() => compareInventory(revised, prior)).toThrow();
  });
  it('keeps malformed files local to one result, rejects ambiguous pairs and guards cancellation', async () => {
    const r = await reviewVisit([
      health,
      file(header, 'bad'),
      file('bad.json', '{'),
      file('unknown.json', {}),
      file('bad.scope.txt', 'SCOPE READY'),
      file('only.elm.json', traceExample('silent')),
    ]);
    expect(r.entries.map((e) => e.finding)).toEqual([
      'missing-pair',
      'unknown',
      'invalid',
      'unknown',
      'invalid',
      'no-response',
    ]);
    await expect(reviewVisit([frames, frames])).rejects.toThrow('Duplicate');
    await expect(reviewVisit([frames, health], () => false)).rejects.toThrow('Cancelled');
    await expect(reviewVisit([frames, file(frames.name.toUpperCase(), 'x')])).rejects.toThrow(
      'Duplicate',
    );
    await expect(reviewVisit(new Array(65).fill(frames))).rejects.toThrow('64');
  });
  it('distinguishes nonresponsive adapter setup, response bytes, errors and timeouts', async () => {
    const only = traceExample('silent');
    only.exchanges.pop();
    const missing = structuredClone(only);
    missing.exchanges[0].receivedBytes = 0;
    missing.exchanges[0].lastByteMs = null;
    const r = await reviewVisit([
      file('setup.json', only),
      file('missing.json', missing),
      file('badcrc.json', traceExample('damaged')),
      file('partial.json', traceExample('incomplete')),
      file('busy.json', traceExample('busy')),
      file('echo.json', traceExample('echo')),
      new File([frameBlob(manualFrames('686AF1010017'))], 'private.ndjson'),
    ]);
    expect(r.entries.map((e) => e.finding)).toEqual([
      'setup',
      'adapter-stop',
      'no-response',
      'no-response',
      'adapter-stop',
      'no-response',
      'request',
    ]);
    expect(r.entries[2].description).toContain('Damaged');
    expect(r.entries[3].description).toContain('prompt');
    expect(r.entries[5].description).toContain('echo');
  });
  it('does not infer voltage or success from the label alone', async () => {
    const input = {
      source: 'USB-only Rev C RX VBAT-SIM',
      client: 'python-OBD 0.7.3',
      voltageIsSimulated: true,
      blocked0100BeforeWrite: true,
      transactions: [['AT RV\r', '12.6V\r>']],
    };
    expect((await reviewVisit([file('partial.json', input)])).entries[0].finding).toBe('invalid');
  });
});

if (
  process.env.WRAITH_OBSERVATIONS &&
  process.env.WRAITH_CLIENT_CHECKS &&
  process.env.WRAITH_DETACHED_SCOPE
) {
  it('keeps four original listener pairs, the three detached receivers and voltage checks distinct', async () => {
    const serial = process.env.WRAITH_CLIENT_CHECKS!;
    const selected = process.env
      .WRAITH_OBSERVATIONS!.split(';')
      .flatMap((d) => stored(d, /^listen-.*\.(tsv|txt)$/));
    selected.push(
      ...stored(
        serial,
        /^(usb-only-rx-20270102-02(0350|0958|1659)|voltage-precheck-20270102-02(0947|1656)|voltage-emulated-20270102-021616)\.json$/,
      ),
    );
    selected.push(
      file('input.scope.txt', readFileSync(process.env.WRAITH_DETACHED_SCOPE!, 'utf8')),
    );
    const report = await reviewVisit(selected);
    expect(report.entries).toHaveLength(11);
    expect(visitCounts(report)).toMatchObject({
      flagged: 1,
      declaredExamples: 0,
      types: { listener: 4, scope: 1, receiver: 3, start: 3 },
      outcomes: { quiet: 8, 'voltage-unavailable': 2, simulated: 1 },
    });
    expect(
      report.entries
        .filter((e) => e.kind === 'receiver')
        .every((e) => e.description.startsWith('0 serial bytes before stop · 9 closing bytes')),
    ).toBe(true);
    expect(
      report.entries.filter((e) => e.kind === 'listener').map((e) => e.description.split(' ')[0]),
    ).toEqual(['101', '383', '207', '348']);
    expect(report.entries[2].description).toContain('No closing');
    expect(report.entries.flatMap((e) => e.files).every((f) => f.sha256?.length === 64)).toBe(true);
  });
}
