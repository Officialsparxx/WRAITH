import { describe, expect, it } from 'vitest';
import examples from './examples.json';
import type { Capture, Connection, Event, Header, SessionLog } from './types';
import {
  needsExport,
  reserveHistory,
  appendEvent,
  connectionProblem,
  defaultConfig,
  defaultConnection,
  initialPids,
  logProblem,
  minimumDuration,
  observationsCsv,
  segments,
  setupReport,
  suggestedCheck,
  signals,
  toLog,
  toNdjson,
} from './session';

const sample = examples.vpw.log as SessionLog;
const connection: Connection = { ...defaultConnection, port: 'COM_TEST', ecuSource: '10' };
const header: Header = {
  ...sample.header,
  provenance: 'vehicle-diagnostic',
  connection: { ...sample.header.connection, port: connection.port },
};
const start: Event = { type: 'session_start', data: header };
const point: Event = { type: 'observation', data: sample.observations[0] };
const end: Event = { type: 'session_end', data: sample.summary };
const begun = appendEvent(null, start, connection);

describe('diagnostics configuration', () => {
  it('keeps port, device-supplied metadata and arbitrary error text out of reports', () => {
    const problem = {
      task: 'probe',
      code: 'adapter_timeout',
      message: 'secret-serial',
      details: { adapterCommand: 'ATZ' },
    };
    const report = setupReport(problem, connection, 'vpw');
    expect(report.adapterCommand).toBe('ATZ');
    expect(report.settings?.baudRate).toBe(38400);
    expect(JSON.stringify(report)).not.toMatch(/secret-serial|COM_TEST/);
    expect(report.hardwareVerified).toBe(false);
  });
  it('distinguishes passive listener output from a missing ELM identity', () => {
    for (const command of ['ATZ', 'ATI']) {
      expect(suggestedCheck('passive_listener', command)).toContain('Review WRAITH-Link capture');
      expect(suggestedCheck('adapter_timeout', command)).toContain('serial rate');
    }
  });
  it('uses only recognized adapter alerts and keeps fault-specific advice distinct', () => {
    const busy = setupReport(
      {
        task: 'probe',
        code: 'adapter_status',
        message: 'PRIVATE',
        details: { adapterAlert: 'bus_busy', adapterCommand: '0100' },
      },
      connection,
      'vpw',
    );
    expect(busy.suggestion).toContain('idle bus');
    expect(busy.adapterAlert).toBe('bus_busy');
    expect(JSON.stringify(busy)).not.toContain('PRIVATE');
    expect(suggestedCheck('adapter_error', 'ATZ', 'low_voltage_reset')).toContain(
      'power and wiring',
    );
    expect(suggestedCheck('adapter_error', 'ATTP2', 'unrecognized_command')).toContain(
      'did not understand',
    );
    expect(suggestedCheck('adapter_status', '0101', 'buffer_full')).toContain('lost');
    for (const text of ['__proto__', 'constructor', 'PRIVATE']) {
      const invalid = setupReport(
        {
          task: 'probe',
          code: 'adapter_status',
          message: 'PRIVATE',
          details: JSON.parse(JSON.stringify({ adapterAlert: text })),
        },
        connection,
        'vpw',
      );
      expect(invalid.adapterAlert).toBeUndefined();
      expect(typeof invalid.suggestion).toBe('string');
      expect(JSON.stringify(invalid)).not.toContain(text);
    }
  });
  it('permits only in-range values and supported scalar channels', () => {
    expect(connectionProblem(defaultConnection)).toBeTruthy();
    expect(connectionProblem(connection)).toBeNull();
    for (const baudRate of [0, NaN, 1.5, 1199, 2000001])
      expect(connectionProblem({ ...connection, baudRate })).toBeTruthy();
    expect(signals).toHaveLength(75);
    const many = signals.slice(0, 13).map(({ pid }) => pid);
    const full = { ...header.connection, supportedPids: many };
    expect(logProblem({ ...defaultConfig, pids: many }, full)).toContain('12 channels');
    expect(logProblem({ ...defaultConfig, pids: many.slice(0, 12) }, full)).toBeNull();
    expect(initialPids(header.connection)).toEqual([12, 5]);
    expect(initialPids({ ...header.connection, supportedPids: [0, 32, 64, 66] })).toEqual([66]);
    expect(logProblem(defaultConfig, header.connection)).toBeNull();
    for (const patch of [
      { cycles: 601 },
      { intervalMs: 99 },
      { maxDurationMs: 3600001 },
      { pids: [12, 12] },
      { pids: [0] },
      { pids: [66] },
      { pids: [] },
    ]) {
      expect(logProblem({ ...defaultConfig, ...patch }, header.connection)).toBeTruthy();
    }
  });
  it('accounts for pacing even with short cycle intervals', () => {
    expect(minimumDuration({ ...defaultConfig, cycles: 2, intervalMs: 100 })).toBe(360);
    expect(minimumDuration({ ...defaultConfig, cycles: 2, intervalMs: 500 })).toBe(620);
  });
});

describe('diagnostic history', () => {
  it('retains unexported adapter sessions over older imports, rehearsals and requested downloads', () => {
    const logs: Capture[] = Array.from({ length: 5 }, () => ({ ...sample, origin: 'adapter' }));
    const { keep, eviction } = reserveHistory(logs[0], logs.slice(1));
    expect(keep).toHaveLength(4);
    expect(eviction).toBe(logs[4]);
    expect(needsExport(eviction!)).toBe(true);
    for (const other of [
      { ...logs[1], savedPath: 'test.json' },
      { ...logs[2], origin: 'import' as const },
      { ...logs[2], origin: 'replay' as const },
    ]) {
      const next = reserveHistory(logs[0], [logs[1], other, logs[3], logs[4]]);
      expect(next.eviction).toBe(other);
      expect(next.keep.every(needsExport)).toBe(true);
      expect(needsExport(other)).toBe(false);
    }
  });
  it('does not count partial log metadata as a trusted log field', () => {
    const item: Capture = { ...sample, origin: 'adapter', savedPath: 'test.json' };
    expect(toLog(item)).toEqual(sample);
    expect(toNdjson(item)).not.toContain('savedPath');
    expect(reserveHistory(item, []).eviction).toBeUndefined();
  });
});

describe('stream state', () => {
  it('accepts the complete ordered sequence', () => {
    let result = begun;
    for (const data of sample.observations)
      result = appendEvent(result, { type: 'observation', data }, connection);
    expect(toLog(appendEvent(result, end, connection))).toEqual({ ...sample, header });
    expect(() => appendEvent(appendEvent(result, end, connection), end, connection)).toThrow();
  });
  it('never turns a replay, interrupted sequence or changed source into a completed log', () => {
    expect(() =>
      appendEvent(null, { type: 'session_start', data: sample.header }, connection),
    ).toThrow();
    expect(() => appendEvent(null, start, { ...connection, port: 'other' })).toThrow();
    expect(() => appendEvent(null, point, connection)).toThrow();
    expect(() => appendEvent(begun, start, connection)).toThrow();
    expect(() => appendEvent(begun, end, connection)).toThrow();
    for (const patch of [
      { source: '18' },
      { seq: 9 },
      { cycle: 2 },
      { value: null },
      { value: NaN },
      { elapsedMs: -1 },
      { pid: 17 },
    ])
      expect(() =>
        appendEvent(begun, { type: 'observation', data: { ...point.data, ...patch } }, connection),
      ).toThrow();
    const partial = appendEvent(begun, point, connection);
    expect(() => toLog(partial)).toThrow();
    expect(toNdjson(partial)).not.toContain('session_end');
    expect(observationsCsv({ ...partial, interruption: 'Interrupted' })).toContain('interrupted');
  });
  it('preserves gaps and omits untrusted strings from CSV', () => {
    const c: Capture = { ...(examples['vpw-missing'].log as SessionLog), origin: 'replay' };
    const missing = c.observations.find((p) => p.value === null)!;
    expect(missing.status).toBe('no_data');
    const parts = segments([point.data, missing, point.data, missing, missing]);
    expect(parts.map((group) => group.length)).toEqual([1, 1]);
    const csv = observationsCsv({ ...c, observations: [{ ...missing, name: '=x', unit: '=cmd' }] });
    expect(csv).not.toContain('=');
    expect(csv).toContain(',no_data,');
    const records = toNdjson(c)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).event);
    expect(records).toHaveLength(c.observations.length + 2);
    expect(records.at(-1)).toEqual({ type: 'session_end', data: c.summary });
  });
});
