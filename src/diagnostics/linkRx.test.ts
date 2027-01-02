import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RxReader, reviewReceiver, type RxCapture } from './linkRx';
const valid = '48 6B 10 41 00 08 10 80 00 BB\r';
const other = '28 99 10 81 41 0C 00 04 B9\r';
const bytes = (s: string) => [...new TextEncoder().encode(s)];
function make(data: string, tail = 'STOPPED\r>'): RxCapture {
  return {
    schemaVersion: 1,
    artifactType: 'wraith-link-rx',
    hardwareVerified: false,
    vehicleQueriesSent: 0,
    seconds: 10,
    elapsedMs: 10020,
    startedAtUnixMs: 1,
    reason: 'duration',
    stopConfirmed: true,
    beforeStopBytes: data.length,
    chunks: [
      { elapsedMs: 10000, bytes: bytes(data) },
      { elapsedMs: 10020, bytes: bytes(tail) },
    ],
  };
}
describe('receiver batches', () => {
  it('reassembles every serial cut without decoding a partial message', () => {
    for (let i = 0; i < valid.length; i++) {
      const log = make(valid.slice(0, i), valid.slice(i) + other + 'STOPPED\r>');
      const reader = new RxReader();
      reader.push(log.chunks[0]);
      expect(reader.snapshot().frames).toHaveLength(0);
      reader.push(log.chunks[1]);
      const complete = reader.snapshot(log);
      expect(complete.frames.map((f) => f.kind)).toEqual(['reply', 'unknown']);
      expect(complete.frames[0].reported).toBe('monitor');
      expect(complete.frames[1].ms).toBe(10020);
      expect(complete).toEqual(reviewReceiver(log));
    }
  });
  it('withholds unframed data and keeps suspect lines out of measurements', () => {
    const data =
      valid.toLowerCase() +
      valid.replace('BB', 'BA') +
      valid.replace('48 ', '48  ') +
      valid.replace('48 ', '48\0 ') +
      valid.replace('48 ', 'note 48 ') +
      valid.repeat(1);
    const parsed = reviewReceiver(make(data));
    expect(parsed.invalid).toBe(4);
    expect(parsed.frames.map((f) => f.kind)).toEqual(['damaged', 'reply']);
    const full = make(valid + 'BUFFER FULL\r>', '');
    full.reason = 'receiver-stopped';
    full.stopConfirmed = false;
    expect(reviewReceiver(full)).toMatchObject({ invalid: 0, bufferFull: true });
    const incomplete = make(valid.slice(0, -1), '');
    incomplete.reason = 'disconnected';
    incomplete.stopConfirmed = false;
    expect(reviewReceiver(incomplete)).toMatchObject({ frames: [], partial: true });
    expect(reviewReceiver(make(''))).toMatchObject({ frames: [], invalid: 0, bytes: 9 });
  });
  it('rejects contradictions in a receiver file, including false clean stops', () => {
    const capture = make(valid);
    for (const patch of [
      { hardwareVerified: true },
      { vehicleQueriesSent: 1 },
      { seconds: 0 },
      { seconds: 61 },
      { reason: 'other' },
      { reason: 'limit' },
      { reason: 'disconnected' },
      { elapsedMs: 9000 },
      { beforeStopBytes: 9000 },
      { chunks: [{ elapsedMs: 20, bytes: [256] }] },
      { chunks: [...capture.chunks, ...capture.chunks] },
    ]) {
      expect(() => reviewReceiver({ ...capture, ...patch })).toThrow();
    }
    for (const invalid of [
      make(valid, 'STOPPED\r'),
      make(valid, 'BUFFER FULL\r>'),
      make('incomplete'),
      make('X\r>'),
    ])
      expect(() => reviewReceiver(invalid)).toThrow();
    expect(reviewReceiver({ ...capture, privateComment: 'secret' }).capture).toEqual(capture);
  });
});
if (process.env.WRAITH_DETACHED_RX) {
  it('distinguishes a real USB-only receiver stop from input traffic', () => {
    const observed = reviewReceiver(
      JSON.parse(readFileSync(process.env.WRAITH_DETACHED_RX!, 'utf8')),
    );
    expect(observed).toMatchObject({
      elapsedMs: 3098,
      invalid: 0,
      partial: false,
      frames: [],
      bytes: 9,
      capture: {
        beforeStopBytes: 0,
        stopConfirmed: true,
        vehicleQueriesSent: 0,
        hardwareVerified: false,
      },
    });
  });
}
