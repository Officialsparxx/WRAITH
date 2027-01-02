import { describe, expect, it } from 'vitest';
import {
  checkTrace,
  inspectTrace,
  traceExample,
  serialExamples,
  traceFrames,
  verifyCheck,
  visibleBytes,
  type Transcript,
} from './serialTrace';
import { hexText, vpwCrc } from './vpw';
import type { AdapterCheck, VpwCheck } from './types';

const reply = '48 6B 10 41 00 08 10 80 00 BB';
const adapter: AdapterCheck = {
  port: 'COM_FAKE',
  baudRate: 38400,
  adapterIdentity: 'Scripted ELM',
  resetBanner: 'Scripted ELM',
  vehicleQueriesSent: 0,
  notes: [],
  hardwareVerified: false,
};
function check(): VpwCheck {
  return {
    ...adapter,
    latencyMs: 53,
    replies: [{ source: '10', frame: reply, supportedPids: [5, 12, 17] }],
  };
}
function trace(response: string): Transcript {
  const bytes = [...new TextEncoder().encode(response)];
  return {
    schemaVersion: 1,
    preference: 'j1850-vpw',
    startedAtUnixMs: 1000,
    baudRate: 38400,
    partialTxBytes: 0,
    truncated: false,
    exchanges: [
      { elapsedMs: 0, command: 'ATZ', response: null, receivedBytes: 8, lastByteMs: 1 },
      {
        elapsedMs: 2,
        command: '0100',
        response: bytes,
        receivedBytes: bytes.length,
        lastByteMs: bytes.length ? 27 : null,
      },
    ],
  };
}

describe('private ELM evidence', () => {
  it('rechecks source, bitmap, framing and identity before displaying success', () => {
    expect(() => verifyCheck(check(), adapter)).not.toThrow();
    for (const patch of [
      { port: 'other' },
      { latencyMs: -1 },
      { hardwareVerified: true },
      { baudRate: 16000 },
      { adapterIdentity: 'new' },
      { replies: [] },
      { replies: [...check().replies, ...check().replies] },
    ]) {
      expect(() => verifyCheck({ ...check(), ...patch } as VpwCheck, adapter)).toThrow();
    }
    for (const patch of [
      { frame: reply.slice(0, -1) + '0' },
      { source: '18' },
      { supportedPids: [12] },
    ]) {
      const c = check();
      Object.assign(c.replies[0], patch);
      expect(() => verifyCheck(c, adapter)).toThrow();
    }
  });
  it('preserves escaped serial bytes, drops control data and refuses malformed records', () => {
    const data = trace('01 00\r\0' + reply + '\r>');
    expect(checkTrace({ ...data, unexpected: 'ignored' })).toEqual(data);
    expect(visibleBytes([0, 255, 13, 10, 32, 65])).toBe('\\x00\\xFF\\r\\n A');
    for (const patch of [
      { schemaVersion: 2 },
      { baudRate: 0 },
      { partialTxBytes: 17 },
      { truncated: 1 },
      { preference: 'vpw' },
      { exchanges: [{}] },
      { exchanges: [...data.exchanges, ...data.exchanges] },
    ]) {
      expect(() => checkTrace({ ...data, ...patch })).toThrow();
    }
    for (const patch of [
      { command: '04' },
      { command: '01 00' },
      { command: 'ATZ' },
      { lastByteMs: 1 },
      { response: [-1] },
      { response: null },
      { receivedBytes: 0 },
    ]) {
      const t = trace('X');
      Object.assign(t.exchanges[1], patch);
      expect(() => checkTrace(t)).toThrow();
    }
    expect(traceFrames(checkTrace(data))[0]).toMatchObject({
      source: '10',
      supported: [5, 12, 17],
      ms: 27,
    });
  });
  it('preserves incomplete and mixed transcripts without claiming valid samples', () => {
    for (const rx of [
      reply,
      reply + '\r>\r>',
      reply + '\rBUFFER FULL\r>',
      reply + '\r>' + reply,
      'NO DATA\r>',
      '',
    ]) {
      const t = checkTrace(trace(rx));
      expect(t.exchanges[1].receivedBytes).toBe(rx.length);
      expect(traceFrames(t)).toEqual([]);
    }
    const no = [0x48, 0x6b, 0x18, 0x7f, 1, 0x22];
    const negative = trace(reply + '\r' + hexText([...no, vpwCrc(no)]) + '\r>');
    expect(traceFrames(negative).map((f) => f.kind)).toEqual(['damaged', 'negative']);
    const mixed = trace(reply + '\r' + reply.slice(0, -1) + 'A\r>');
    expect(traceFrames(mixed).map((f) => f.kind)).toEqual(['damaged', 'damaged']);
    expect(traceFrames(trace(reply + '\r' + reply + '\r>')).every((f) => !f.supported)).toBe(true);
    const wrong = trace(reply + '\r>');
    wrong.exchanges[1].command = '010C';
    expect(traceFrames(wrong)[0].kind).toBe('damaged');
    expect(traceFrames({ ...wrong, preference: 'auto' })).toEqual([]);
    const cut = trace(reply + '\r>');
    cut.truncated = true;
    cut.exchanges[1].receivedBytes++;
    expect(traceFrames(checkTrace(cut))).toEqual([]);
  });
});

it('keeps seven serial outcomes distinct and removes values, bytes and identifiers from shared counts', () => {
  for (const k of Object.keys(serialExamples) as Array<keyof typeof serialExamples>) {
    const t = traceExample(k);
    const result = inspectTrace(checkTrace(JSON.parse(JSON.stringify(t))));
    expect(result.labels[8]).toBe(k === 'damaged' ? 'withheld' : k);
    expect(result.summary.provenance).toBe('synthetic');
    expect(JSON.stringify(result.summary)).not.toMatch(
      /48 6B|[0-9]{5}|port|identity|timestamp|0100|0853|ATDPN/,
    );
    expect(result.frames.some((f) => !!f.supported)).toBe(k === 'matching');
  }
});
it('counts isolated, malformed or partial replies without certifying a transaction', () => {
  for (const [label, raw] of [
    ['full', 'BUFFER FULL\r>'],
    ['alert', 'STOPPED\r>'],
    ['unavailable', 'UNABLE TO CONNECT\r>'],
    ['raw', 'unexpected\r>'],
  ]) {
    expect(inspectTrace(trace(raw)).labels[1]).toBe(label);
  }
  const t = trace(reply + '\r>');
  t.exchanges[1].receivedBytes++;
  t.truncated = true;
  expect(inspectTrace(checkTrace(t)).labels[1]).toBe('partial');
  expect(inspectTrace({ ...trace(''), exchanges: [] }).setupOnly).toBe(true);
});
