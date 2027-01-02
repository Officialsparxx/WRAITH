import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePulse, pulseCsv, pulseSamples, samplePulse } from './linkPulse';
import { candidates, parseScope, scopeExample, spans } from './linkScope';

const frame = '48 6B 10 41 00 08 10 80 00 BB';
function pulseRecord(key: keyof typeof pulseSamples) {
  const p = samplePulse(key);
  return (
    'PULSE READY 1 ABCE0013\nPULSE BEGIN 1 ABCE0013 78125 384 23\n' +
    p.mv.map((v, i) => 'PULSE S ' + i + ' ' + p.raw[i] + ' ' + v + '\n').join('') +
    'PULSE END 1 ABCE0013\n'
  );
}

describe('detached local pulse', () => {
  it('separates range limits and later activity from a simple pulse', () => {
    for (const key of Object.keys(pulseSamples) as Array<keyof typeof pulseSamples>) {
      expect(parsePulse(pulseRecord(key).replaceAll('\n', '\r\n'))).toEqual(samplePulse(key));
    }
    expect(samplePulse('normal').runs).toEqual([{ start: 67, length: 15 }]);
    expect(samplePulse('residual').finding).toMatch(/later/);
    expect(samplePulse('weak').finding).toMatch(/Below/);
    const clipped = samplePulse('clipped');
    expect(clipped.peakMv).toBeNull();
    const csv = pulseCsv(clipped, true);
    expect(csv.split('\n')).toHaveLength(386);
    expect(csv).toMatch(/synthetic,67,857\.6,\d+,,1\n/);
    expect(csv).not.toContain(',2982,0');
  });
  it('rejects inconsistent values, tags, baselines, incomplete data and control text', () => {
    for (const [a, b] of [
      ['78125', '78124'],
      ['384 23', '384 22'],
      ['PULSE S 0', 'PULSE S 1'],
      ['S 0 25 15', 'S 0 25 16'],
      ['S 1 26', 'S 1 4096'],
      ['END 1 ABCE0013', 'END 1 ABCE0003'],
      ['S 0 25 15', 'S 0 25 30'],
      ['\nPULSE END', '\n\nPULSE END'],
      ['PULSE END', '\x00PULSE END'],
    ])
      expect(() => parsePulse(pulseRecord('normal').replace(a, b)), a).toThrow();
    expect(() => parsePulse(pulseRecord('normal').slice(0, -12))).toThrow();
    expect(() => parsePulse(scopeExample('quiet'))).toThrow();
  });
});

describe('input-only ADC window', () => {
  it('requires an intact symbol sequence, antecedent idle, and complete end interval', () => {
    const good = parseScope(scopeExample('reply'));
    expect(good.frames.map((f) => f.hex)).toEqual([frame]);
    expect(good.frames[0]).toMatchObject({
      source: '10',
      supported: [5, 12, 17],
      reported: 'scope',
    });
    expect(spans(good.mv, 1620)).toHaveLength(83);
    const end = spans(good.mv, 1620).at(-1)!.start;
    expect(candidates(good.mv.slice(105, end + 20))).toHaveLength(1);
    expect(candidates(good.mv.slice(106, end + 20))).toHaveLength(0);
    expect(candidates(good.mv.slice(105, end + 19))).toHaveLength(0);
    for (const key of ['noise', 'quiet', 'high'] as const)
      expect(parseScope(scopeExample(key)).frames).toHaveLength(0);
    expect(parseScope(scopeExample('quiet'))).toMatchObject({ trigger: null, peakMv: 212 });
  });
  it('rejects contradictory triggers, reordered data, wrong rate and wrong tag', () => {
    const good = scopeExample('reply');
    for (const [a, b] of [
      ['78125', '78124'],
      ['800 2343750', '4095 2343750'],
      ['S 0', 'S 1'],
      ['2048 2048\n', '2049 2048\n'],
      ['128 2048 2048\n', '127 2047 2048\n'],
      ['S 1 21 21', 'S 1 21 20'],
      ['S 1 21 21', 'S 1 888 21'],
      ['S 129 2048 2048', 'S 129 21 21'],
      ['END 1 B00C0001', 'END 1 B00C0002'],
      ['S 2 21 21', 'S 2 4096 4096'],
    ])
      expect(() => parseScope(good.replace(a, b)), a).toThrow();
    expect(() =>
      parseScope(scopeExample('high').replace('128 2048 2048\n', '130 2050 2048\n')),
    ).toThrow(/Earlier/);
    expect(() => parseScope(scopeExample('quiet').replace('212 212', '212 800'))).toThrow();
    expect(() => parseScope(good + good)).toThrow();
    expect(() => parseScope(good.slice(0, -2))).toThrow();
  });
});
if (process.env.WRAITH_ADC_SAMPLES) {
  it('agrees with WRAITH-Link on the C pulse replay and all six ADC runs', () => {
    const get = (name: string) => readFileSync(join(process.env.WRAITH_ADC_SAMPLES!, name), 'utf8');
    expect(parsePulse(get('synthetic.pulse.txt'))).toMatchObject({
      preMv: 21,
      peakMv: 2700,
      finding: 'One local pulse followed by a return to idle',
    });
    const getScope = (key: string) => parseScope(get('synthetic-' + key + '.scope.txt'));
    expect(getScope('quiet').trigger).toBeNull();
    expect(getScope('clipped').peakMv).toBeNull();
    for (const key of ['quiet', 'clipped', 'high', 'crc-fault'])
      expect(getScope(key).frames).toHaveLength(0);
    for (const key of ['external', 'low-divider']) {
      const signal = getScope(key);
      expect(signal.trigger).toBe(3079);
      expect(signal.frames.map((f) => f.hex)).toEqual([frame]);
    }
  });
}
if (process.env.WRAITH_DETACHED_SCOPE) {
  it('reads a detached scope timeout without converting a quiet input into traffic', () => {
    const observed = parseScope(readFileSync(process.env.WRAITH_DETACHED_SCOPE!, 'utf8'));
    expect(observed).toMatchObject({ sampled: 2343750, trigger: null, peakMv: 0, frames: [] });
  });
}
