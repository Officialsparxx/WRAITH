import { describe, expect, it } from 'vitest';
import { compareKeyOn, keyOnLogLimit, reviewKeyOn } from './keyOnReview';
import { parseScope, scopeExample } from './linkScope';

// Synthetic, in-memory data. No local capture or path is read.
const stem = 'Riviera-20260621-130000-100000';
const name = stem + '.scope.txt';
const quiet = scopeExample('quiet');
const event = (s: number, message: string) =>
  '2026-06-21T13:00:' + String(s).padStart(2, '0') + '.100000-05:00 ' + message;
function log(candidate = false) {
  return [
    event(0, '1/2  USB only. Leave vehicle unplugged during BOTH loads.'),
    event(1, 'LISTEN READY 1 0'),
    ...[1, 2, 3].map((i) => event(i + 1, 'LISTEN TICK ' + i + ' 0 0 0')),
    event(5, '2/2  Keep the vehicle unplugged. Loading the passive scope.'),
    event(6, 'CAPTURING. With key OFF connect now. Then key ON, engine OFF.'),
    event(6, 'About 28 seconds remaining. Do not start the engine. Wait for KEY OFF.'),
    ...(candidate ? [event(15, 'An input event was recorded. Saving samples.')] : []),
    event(34, 'KEY OFF. Remove the vehicle plug now. Keep USB plugged in.'),
    event(36, 'USB port released. No vehicle requests.'),
    ...(candidate
      ? [
          event(36, 'Local trigger at sample 128. Window peak 2048 mV.'),
          'The first of two readings at or above 800 mV is at index 128 or earlier if already high.',
          '82 crossings at 800 mV. Input starts low.',
          '82 crossings at 1620 mV. Input starts low.',
          'CRC-consistent candidate at window index 128  48 6B 10 41 00 08 10 80 00 BB',
        ]
      : [
          event(36, 'No qualifying pair after the 128-sample history filled during 30 s.'),
          'Maximum sampled GPIO10 indication 212 mV.',
        ]),
    'Input-only GPIO10 ADC evidence. No plug voltage, source identity or communication verified.',
    event(36, 'Saved C:\\Private\\Records\\' + name),
    '',
  ].join('\r\n');
}

describe('Passive key-on file comparison', () => {
  it('keeps a timeout separate from a waveform, prompt times and private path', () => {
    const report = reviewKeyOn(name, quiet, log());
    expect(report).toMatchObject({
      hardwareVerified: false,
      agreement: true,
      outcome: 'timeout',
      audit: { status: 'matched', idleMv: 0, hostWindowMs: 28000 },
      evidence: {
        peakGpio10Mv: 212,
        trigger: null,
        savedWaveformSamples: 0,
        thresholds: null,
        candidates: [],
      },
    });
    expect(JSON.stringify(report)).not.toMatch(/Private|20260621|13:00:|\.scope\.txt/);
  });
  it('checks each decoded frame against the session log and keeps a raw candidate separate from the summary', () => {
    const sample = scopeExample('reply');
    const match = reviewKeyOn(stem + '.visit.log', sample, log(true));
    expect(match.agreement).toBe(true);
    expect(match.evidence?.candidates[0]).toMatchObject({
      windowIndex: 128,
      source: '10',
      supported: [5, 12, 17],
    });
    expect(match.warnings.join(' ')).toContain('initial 1.5 s');
    for (const wrong of [
      log(true).replace('48 6B 10', '48 6B 18'),
      log(true).replace('82 crossings', '80 crossings'),
      log(),
      log(true).replace('window index 128', 'window index 129'),
    ]) {
      const mismatch = reviewKeyOn(name, sample, wrong);
      expect(mismatch.agreement).toBe(false);
      expect(mismatch.evidence?.candidates[0].source).toBe('10');
    }
  });
  it('does not promote a clipped timeout to a measured peak, waveform or zero value', () => {
    const capture = quiet.replace('212 212', '4095 3098');
    const audit = log()
      .replace(
        'during 30 s.',
        'during 30 s. Excursions were present during initial history or as isolated samples.',
      )
      .replace('212 mV', 'outside characterized range or clipped');
    expect(reviewKeyOn(name, capture, audit)).toMatchObject({
      agreement: true,
      outcome: 'timeout-with-excursion',
      evidence: { peakGpio10Mv: null, thresholds: null, clippedOrOutsideRangeSamples: null },
    });
  });
  it('keeps partial recordings, bad scope input and interrupted logs distinct', () => {
    expect(reviewKeyOn(name, quiet).audit.status).toBe('missing-log');
    expect(reviewKeyOn(name, undefined, log()).outcome).toBe('missing-scope');
    expect(reviewKeyOn(name, '', log()).outcome).toBe('invalid-or-partial-scope');
    expect(reviewKeyOn(name, 'PULSE BEGIN\n', log()).evidence).toBeNull();
    expect(reviewKeyOn(name, quiet, log().slice(0, -1)).audit.status).toBe('incomplete');
    expect(
      reviewKeyOn(name, quiet, log() + event(38, 'Stopped. No automatic retry. error') + '\n').audit
        .status,
    ).toBe('stopped');
    expect(() => reviewKeyOn('example.txt', quiet, log())).toThrow();
  });
  it.each([
    ['idle too high', 'READY 1 0', 'READY 1 151'],
    ['bad heartbeat', 'TICK 3 0 0 0', 'TICK 3 1 0 0'],
    ['time went backwards', ':34.100000', ':03.100000'],
    ['missing event', 'CAPTURING.', 'READY.'],
    ['wrong peak', '212 mV', '200 mV'],
    ['wrong file', name, 'other.scope.txt'],
    ['no closing record', 'USB port released.', 'Closing.'],
  ])('rejects %s', (_, before, after) => {
    expect(compareKeyOn(name, log().replace(before, after), parseScope(quiet)).status).toBe(
      'inconsistent',
    );
  });
  it('rejects excess data or a second session', () => {
    for (const s of [
      'x'.repeat(keyOnLogLimit + 1),
      log() + log(),
      log().replace('USB only', 'USB\u0000only'),
    ])
      expect(reviewKeyOn(name, quiet, s).agreement).toBe(false);
  });
});
