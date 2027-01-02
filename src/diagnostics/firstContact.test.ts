import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contactExample, cases, readFirstContact, singleFixture, singleJson } from './firstContact';
import { parseLinkFixture, parseLinkProbe } from './linkFixture';
import { reviewVisit } from './visitReview';
import { traceExample } from './serialTrace';

const original =
  'PROBE READY 1 1234ABCD 0\nPROBE RESULT 1 1234ABCD 2 25 50 4750 82 5031 0 0 1 486B10410008108000BB\n';
const file = (text: string, ext = 'probe') => new File([text], 'unit.' + ext + '.txt');
const saved = {
  schemaVersion: 1,
  artifactType: 'wraith-vpw-check',
  latencyMs: 87,
  hardwareVerified: false,
  replies: [{ source: '10', supportedPids: [5, 12, 17], frame: '48 6B 10 41 00 08 10 80 00 BB' }],
};
describe('01 00 outcome recording', () => {
  it('validates the independent reply and keeps measured timing and original raw lines', async () => {
    const result = await readFirstContact(file(original));
    expect(result.kind).toBe('probe');
    expect(result.heading).toMatch(/captured/);
    expect(result.raw).toBe(original);
    expect(result.frames[0]).toMatchObject({
      reported: 'probe',
      expectedCrc: 'BB',
      source: '10',
      supported: [5, 12, 17],
    });
    expect(result.fixture!.startUs - result.fixture!.lastEchoUs).toBe(281);
    expect(parseLinkProbe(original.replaceAll('\n', '\r\n')).reply).toEqual(result.frames[0]);
    expect((await reviewVisit([file(original)])).entries[0]).toMatchObject({
      kind: 'probe',
      finding: 'support',
    });
    expect(() => parseLinkFixture(original)).toThrow();
    expect(() => parseLinkProbe(original.replaceAll('PROBE', 'FIXTURE'))).toThrow();
    await expect(readFirstContact(file(original, 'fixture'))).rejects.toThrow();
    await expect(readFirstContact(file(original.replaceAll('PROBE', 'FIXTURE')))).rejects.toThrow();
  });
  it('never displays a reply from a mixed prefix, early, conflicting, overlimit or truncated record', async () => {
    for (const [before, after] of [
      ['PROBE RESULT', 'FIXTURE RESULT'],
      ['RESULT 1', 'RESULT 2'],
      ['5031', '5030'],
      ['4750', '4770'],
      ['2 25', '2 24'],
      [' 0\n', ' 151\n'],
      [' 82 ', ' 81 '],
      [' 50 ', ' 49 '],
      ['1 486B10', '1 486B18'],
      [' 0 0 1 ', ' 0 0 25 '],
      [' 5031 ', ' 124739 '],
      ['00BB', '00BA'],
      ['00BB', ''],
      ['RESULT 1 1234', 'RESULT 1 1235'],
      ['PROBE RESULT', 'PROBE STOP'],
      ['1234ABCD 0\n', '1234ABCD 0\r\r\n'],
      ['00BB', '00BB\n' + original],
    ]) {
      const text = original.replace(before, after);
      expect(() => parseLinkProbe(text), before).toThrow();
      const seen = singleFixture(text, 'PROBE');
      expect(seen.frames).toEqual([]);
      expect(seen.fixture).toBeUndefined();
      expect(seen.raw).toBe(text);
      expect((await reviewVisit([file(text)])).entries[0].finding).toBe('invalid');
    }
    expect(() => parseLinkFixture(original.replace('PROBE READY', 'FIXTURE READY'))).toThrow();
  });
  it('keeps local echo failures distinct when comparing visits', async () => {
    for (const [tail, finding] of [
      ['-1 0 0 0 0 0 0 0 0 -', 'busy-input'],
      ['-2 1 0 0 0 0 0 0 1 -', 'no-local-echo'],
      ['-7 25 50 4750 0 0 0 0 1 -', 'local-echo-only'],
      ['-8 25 50 4750 82 0 0 0 1 -', 'later-activity'],
      ['-9 25 50 4750 82 6000 1 1 1 -', 'crc-failure'],
    ]) {
      const text = original.split('2 25 50')[0] + tail + '\n';
      expect((await reviewVisit([file(text)])).entries[0].finding).toBe(finding);
    }
  });
  it('distinguishes the single-query cases and the serial and electrical echo domains', () => {
    for (const name of Object.keys(cases) as (keyof typeof cases)[]) {
      const result = contactExample(name);
      expect(result.example).toBe(true);
      expect(result.frames.length).toBe(['match', 'probe', 'matching'].includes(name) ? 1 : 0);
    }
    expect(contactExample('noEcho').heading).toContain('No electrical echo');
    expect(contactExample('echo').heading).toContain('Electrical echo only');
    expect(contactExample('textEcho').heading).toContain('echo or prompt');
    expect(contactExample('silent').timing).toContain('No RX timestamp');
    expect(contactExample('crc').heading).toContain('CRC');
    expect(contactExample('matching').timing).toContain('58 ms elapsed');
  });
  it('requires exactly one 0100 command or a consistent check result for the ELM view', () => {
    expect(singleJson(saved).frames[0].supported).toEqual([5, 12, 17]);
    expect(singleJson({ ok: true, protocolVersion: 1, result: saved }).timing).toContain('87 ms');
    for (const override of [
      { latencyMs: -1 },
      { hardwareVerified: true },
      { replies: [] },
      { replies: [...saved.replies, ...saved.replies] },
      { replies: [{ ...saved.replies[0], supportedPids: [1] }] },
      { replies: [{ ...saved.replies[0], source: '11' }] },
    ])
      expect(() => singleJson({ ...saved, ...override })).toThrow();
    const t = traceExample('matching');
    expect(singleJson({ ...t, partialTxBytes: 2 }).frames).toHaveLength(0);
    expect(singleJson({ ...t, truncated: true }).frames).toHaveLength(0);
    expect(() => singleJson({ ...t, preference: 'auto' })).toThrow();
    const tx = t.exchanges.find((r) => r.command === '0100')!;
    t.exchanges.push({ ...tx, elapsedMs: 900, lastByteMs: 930 });
    expect(() => singleJson(t)).toThrow(/exactly one/);
  });
});
if (process.env.WRAITH_LINK_SAMPLES) {
  it('reviews all exact Link test vectors under their original contract and a paired PROBE test', async () => {
    const dir = process.env.WRAITH_LINK_SAMPLES!;
    const originals = readdirSync(dir).filter((n) => n.endsWith('.fixture.txt'));
    expect(originals.length).toBeGreaterThanOrEqual(6);
    for (const name of originals) {
      const text = readFileSync(join(dir, name), 'utf8');
      const f = await readFirstContact(file(text, 'fixture'));
      const p = await readFirstContact(file(text.replaceAll('FIXTURE', 'PROBE')));
      expect(f.fixture?.code).toBeDefined();
      expect(p.fixture?.code).toEqual(f.fixture?.code);
      expect(p.frames).toEqual(f.frames.map((frame) => ({ ...frame, reported: 'probe' })));
      expect(p.raw).toContain('PROBE RESULT 1 ');
      expect(p.raw).not.toContain('FIXTURE');
    }
  });
}
