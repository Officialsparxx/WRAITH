import { describe, expect, it } from 'vitest';
import { requestEvidence, requestFile } from './requestEvidence';
const ready = 'PROBE READY 1 1234ABCD 0\n';
const check = 'PROBE CHECK 1 1234ABCD ABABABAB 0\n';
const result = 'PROBE RESULT 1 1234ABCD -1 0 0 0 0 0 0 0 0 -\n';
const digital = 'PROBE TRACE 1 1234ABCD 160 0 0\nPROBE END 1 1234ABCD 1\n';

describe('First-read evidence without an attached adapter', () => {
  it('requires an original full matching pair for any supported PID list', () => {
    const reply = 'PROBE RESULT 1 1234ABCD 2 25 50 4750 82 6000 0 0 1 486B10410008108000BB\n';
    const trace = ready + check + reply + digital;
    for (const [s, t] of [
      [ready + reply, undefined],
      [undefined, trace],
      [ready + reply, trace],
      [ready + reply, trace.replace('CHECK', 'TRACE')],
    ]) {
      expect(requestEvidence('PROBE', s, t)).toMatchObject({
        hardwareVerified: false,
        localFrameConfirmed: false,
        separateFrameConfirmed: false,
        reply: null,
        vehicleDelivery: 'unknown',
        controllerIdentity: 'unknown',
      });
    }
  });
  it('separates an observed preflight cancellation from a partial log or a conflicting SEND edge', () => {
    expect(
      requestEvidence('PROBE', ready + result, ready + check + result + digital),
    ).toMatchObject({ status: 'stopped-before-request', reply: null });
    const changed = digital.replace('160 0 0\n', '160 1 0\nE 0 0 1\n');
    expect(requestEvidence('PROBE', ready + result, ready + check + result + changed).status).toBe(
      'conflict',
    );
    expect(requestEvidence('PROBE', undefined, ready).status).toBe('startup-only');
    expect(requestEvidence('PROBE', undefined, ready + check).status).toBe('check-only');
    expect(requestEvidence('PROBE', undefined, ready + 'PROBE STOP preflight\n').status).toBe(
      'stop-record',
    );
    expect(requestEvidence('PROBE', undefined, '').status).toBe('empty');
  });
  it('never relabels fixture or timer data as an on-car result', () => {
    const a = ready + result,
      b = ready + check + result + digital;
    expect(requestEvidence('PROBE', a, b.replaceAll('PROBE', 'TIMER')).status).toBe('invalid-pair');
    expect(requestEvidence('PROBE', a.replaceAll('PROBE', 'FIXTURE'), b).status).toBe('invalid');
    expect(
      requestEvidence('FIXTURE', a.replaceAll('PROBE', 'FIXTURE'), b.replaceAll('PROBE', 'FIXTURE'))
        .origin,
    ).toBe('detached experiment');
    for (const name of [
      'a.timer.log',
      'a.probe.session.txt',
      'a.probe.LOG',
      'a.probe.txt.log',
      'a/../b.fixture.txt',
    ])
      expect(requestFile.test(name)).toBe(false);
  });
});
