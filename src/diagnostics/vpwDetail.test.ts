import { describe, expect, it } from 'vitest';
import { fieldName, hexText, inspectVpw, vpwCrc } from './vpw';
import fields from '../../crates/wraith-obd/src/vpw-fields.json' with { type: 'json' };
import { saveDetail, savedVpw, verifyDetail, type DetailRequest } from './vpwDetail';
import { example } from './linkReview';
import type { Discovery } from './types';
const info: Discovery = {
  port: 'mock',
  baudRate: 38400,
  protocol: 'j1850-vpw',
  adapterIdentity: 'mock',
  hardwareVerified: false,
  ecuSource: '10',
  responders: ['10', '18'],
  supportedPids: [1, 3, 5, 12],
};
function frame(...payload: number[]) {
  const bytes = [0x48, 0x6b, 0x10, ...payload];
  return hexText([...bytes, vpwCrc(bytes)]);
}
function verify(request: DetailRequest, ...frames: string[]) {
  return verifyDetail({ source: '10', frames, request, hardwareVerified: false }, request, info);
}
describe('additional VPW data', () => {
  it('covers 93 standard data fields in three ranges and withholds unexpected sizes', () => {
    const keys = Array.from({ length: 256 }, (_, i) => i).filter((pid) => fieldName(pid));
    expect(keys).toEqual(Array.from({ length: 95 }, (_, i) => i + 1).filter((id) => id % 32 !== 0));
    expect(fields.length).toBe(18);
    for (const { pid, width } of fields) {
      for (let n = 0; n <= 5; n++) {
        const row = inspectVpw(frame(0x41, pid, ...Array(n).fill(0)), 0, 'good');
        expect(row.kind).toBe(n === width ? 'reply' : 'damaged');
      }
    }
    expect(inspectVpw(frame(0x41, 0x54, 255, 255), 0, 'good').detail).toMatch(/-1 Pa/);
    expect(inspectVpw(frame(0x41, 0x55, 128, 192), 0, 'good').detail).toMatch(/0% \/ 50%/);
    expect(inspectVpw(frame(0x41, 0x13, 19), 0, 'good').detail).toMatch(/B1S1 B1S2 B2S1/);
  });
  it('keeps the freeze trigger, support and current readings independent', () => {
    const { frames } = example('evidence');
    expect(frames.every((f) => f.kind === 'reply')).toBe(true);
    const inputs = frames.slice(4, 7).map((f) => f.hex);
    const request: DetailRequest = { kind: 'freeze-value', pid: 12, trigger: 0x300 };
    const parsed = verify(request, ...inputs);
    expect(parsed.freeze).toEqual({ pids: [5, 12], trigger: 0x300 });
    expect(parsed.frames[2].reading).toBeUndefined();
    expect(parsed.frames[2].detail).toContain('1040 rpm');
    expect(frames[7].reading?.value).toBe(0);
    expect(verify({ kind: 'current', pid: 3 }, frames[1].hex).frames[0].detail).toContain(
      'closed loop',
    );
    expect(verify({ kind: 'pending' }, frames[3].hex).frames[0].detail).toContain('P0171');
    expect(() => verify({ kind: 'pending' }, frames[3].hex, frames[3].hex)).toThrow();
    expect(() => verify({ kind: 'current', pid: 12 }, inputs[2])).toThrow();
    expect(() => verify({ ...request, trigger: 1 }, ...inputs)).toThrow();
    expect(() => verify(request, ...inputs.slice(0, 2), frames[7].hex)).toThrow();
    expect(() => verify(request, ...inputs.slice(0, 2))).toThrow();
    expect(() => verify(request, ...inputs, inputs[2])).toThrow();
    expect(() => verify(request, frame(0x42, 0, 0, 0x40, 0, 0, 0), inputs[1], inputs[2])).toThrow();
    expect(() => verify(request, inputs[0], frame(0x42, 2, 0, 0, 0), inputs[2])).toThrow();
  });
});
it('rebuilds saved details from bytes, withholding mismatched claimed data', () => {
  const rx = example('evidence').frames;
  const request: DetailRequest = { kind: 'current', pid: 12 };
  const report = saveDetail(verify(request, rx[7].hex));
  expect(savedVpw(report)?.[0].reading?.value).toBe(0);
  expect(() => savedVpw({ ...report, frames: [rx[6].hex] })).toThrow();
  expect(() => savedVpw({ ...report, source: '18' })).toThrow();
  const one = example('match').frames[0];
  const reply = { frame: one.hex, source: '10', supportedPids: [5, 12, 17] };
  const checked = { hardwareVerified: false, replies: [reply] };
  expect(savedVpw(checked)?.[0].supported).toEqual([5, 12, 17]);
  expect(() => savedVpw({ ...checked, replies: [reply, reply] })).toThrow();
  expect(() => savedVpw({ ...checked, replies: [{ ...reply, supportedPids: [5] }] })).toThrow();
});
