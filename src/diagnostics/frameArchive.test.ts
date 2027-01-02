import { describe, expect, it } from 'vitest';
import { example } from './linkReview';
import { frameBlob, manualFrames, readFrameBlob, type Archive } from './frameArchive';
import { traceFrames, traceExample } from './serialTrace';
import { inspectVpw } from './vpw';
import { scopeExample, parseScope } from './linkScope';

const valid = '48 6B 10 41 00 08 10 80 00 BB';
describe('Untrusted VPW frame archives', () => {
  it('rechecks bytes and derived fields on round trips for all capture types', async () => {
    const frames = (type: 'good' | 'monitor' | 'adapter', ms: number | null) => [
      inspectVpw(valid, ms, type),
    ];
    for (const data of [
      ...(['traffic', 'match', 'evidence', 'raw'] as const).map((x) => ({
        origin: 'example' as const,
        frames: example(x).frames,
      })),
      { origin: 'fixture', frames: example('match').frames },
      { origin: 'monitor', frames: frames('monitor', 333) },
      { origin: 'listener', frames: frames('good', 300) },
      { origin: 'scope', frames: parseScope(scopeExample('reply')).frames },
      { origin: 'scope-example', frames: parseScope(scopeExample('reply')).frames },
      { origin: 'elm-serial', frames: frames('adapter', 100) },
      { origin: 'elm-example', frames: traceFrames(traceExample('matching')) },
      { origin: 'vpw-file', frames: frames('adapter', null) },
      manualFrames(valid),
    ] as Archive[])
      expect(await readFrameBlob(frameBlob(data))).toEqual(data);
  });
  it('refuses contradictory origins, readings, CRC fields, counts and missing or extra records', async () => {
    const data = frameBlob({ origin: 'example', frames: example('traffic').frames });
    const text = await data.text();
    const rows = text.trimEnd().split('\n');
    const change = (index: number, fields: object) => {
      const copy = rows.slice();
      copy[index] = JSON.stringify({ ...JSON.parse(rows[index]), ...fields });
      return copy.join('\n');
    };
    for (const bad of [
      rows.slice(0, -1).join('\n'),
      text + rows[2],
      text + '\n',
      text.slice(0, -10),
      change(0, { origin: 'monitor' }),
      change(0, { origin: '__proto__' }),
      change(0, { hardwareVerified: true }),
      change(2, { source: '18' }),
      change(2, { supported: [12] }),
      change(2, { ms: -42 }),
      change(2, { hex: valid.slice(0, -1) + 'F' }),
      change(5, { reading: { name: 'Engine speed', value: 99, unit: 'rpm' } }),
      change(11, { kind: 'reply' }),
      change(2, { expectedCrc: '00' }),
      change(2, { extra: 'private' }),
      'x'.repeat(2049),
      '\n',
      '{}',
    ])
      await expect(readFrameBlob(new Blob([bad]))).rejects.toThrow();
  });
  it('never promotes a valid-looking line rejected because it belonged to a different query', async () => {
    const t = traceExample('matching');
    for (const row of t.exchanges) if (row.command === '0100') row.command = '010C';
    const frames = traceFrames(t);
    expect(frames.some((f) => f.kind === 'damaged')).toBe(true);
    expect((await readFrameBlob(frameBlob({ origin: 'elm-example', frames }))).frames).toEqual(
      frames,
    );
  });
  it('streams past chunk boundaries including a final record without a newline', async () => {
    const frames = Array.from({ length: 3000 }, (_, i) => inspectVpw(valid, i, 'good'));
    const blob = frameBlob({ origin: 'listener', frames });
    expect(blob.size).toBeGreaterThan(256 * 1024);
    const copy = await readFrameBlob(blob.slice(0, -1));
    expect(copy.frames.length).toBe(frames.length);
    expect(copy.frames.at(-1)).toEqual(frames.at(-1));
  });
  it('keeps damaged bytes and rejects invalid lines without scraping a plausible embedded frame', () => {
    const result = manualFrames('486b10410008108000bb\r\n' + valid.slice(0, -1) + 'A\n01');
    expect(result.frames.map((f) => f.kind)).toEqual(['reply', 'damaged', 'damaged']);
    expect(result.frames[0]).toMatchObject({ reported: 'manual', ms: null, hex: valid });
    for (const bad of [
      '',
      'ATZ',
      '7E8: ' + valid,
      '01 0',
      valid + '>',
      'AA'.repeat(33),
      valid + '\n\n' + valid,
      '00\n'.repeat(5001),
    ])
      expect(() => manualFrames(bad)).toThrow();
  });
});
