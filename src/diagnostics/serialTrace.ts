import type { AdapterCheck, VpwCheck } from './types';
import { inspectVpw, octet, type VpwFrame } from './vpw';

export function verifyCheck(result: VpwCheck, expected: AdapterCheck) {
  const sources = new Set<string>();
  if (
    result.port !== expected.port ||
    result.adapterIdentity !== expected.adapterIdentity ||
    result.baudRate !== expected.baudRate ||
    result.hardwareVerified !== false ||
    !Number.isSafeInteger(result.latencyMs) ||
    result.latencyMs < 0 ||
    !Array.isArray(result.replies) ||
    result.replies.length < 1 ||
    result.replies.length > 64
  ) {
    throw new Error('VPW result does not match the checked adapter.');
  }
  for (const item of result.replies) {
    const frame = inspectVpw(item.frame, null, 'adapter');
    if (
      !frame.supported ||
      frame.pid !== 0 ||
      frame.source !== item.source ||
      sources.has(item.source) ||
      JSON.stringify(frame.supported) !== JSON.stringify(item.supportedPids)
    ) {
      throw new Error('VPW reply failed source, CRC or supported PID validation.');
    }
    sources.add(item.source);
  }
}

interface Exchange {
  elapsedMs: number;
  command: string;
  receivedBytes: number;
  response: number[] | null;
  lastByteMs: number | null;
}
export interface Transcript {
  schemaVersion: 1;
  provenance?: 'synthetic';
  startedAtUnixMs: number;
  preference: 'auto' | 'j1850-vpw';
  baudRate: number;
  exchanges: Exchange[];
  partialTxBytes: number;
  truncated: boolean;
}

export const SERIAL_FILE_LIMIT = 12 * 1024 * 1024;
const command =
  /^(?:AT(?:Z|I|M0|E0|L0|S1|H1|CAF1|D0|TP[02]|DPN|PC)|01[0-9A-F]{2}|02[0-5][0-9A-F]00|03|07|09(?:00|03|04))$/;

function natural(v: unknown, max = Number.MAX_SAFE_INTEGER): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
}

export function checkTrace(value: unknown): Transcript {
  const t = value as Transcript;
  if (
    !t ||
    t.schemaVersion !== 1 ||
    !natural(t.startedAtUnixMs, 8640000000000000) ||
    !['j1850-vpw', 'auto'].includes(t.preference) ||
    !natural(t.baudRate, 2000000) ||
    t.baudRate < 1200 ||
    !natural(t.partialTxBytes, 16) ||
    typeof t.truncated !== 'boolean' ||
    !Array.isArray(t.exchanges) ||
    t.exchanges.length > 8000
  ) {
    throw new Error('Expected a WRAITH ELM transcript.');
  }
  let total = 0;
  let prior = 0;
  const exchanges = t.exchanges.map((row, i) => {
    if (
      !row ||
      typeof row.command !== 'string' ||
      !command.test(row.command) ||
      !natural(row.elapsedMs) ||
      row.elapsedMs < prior ||
      !natural(row.receivedBytes, 8704) ||
      (row.receivedBytes
        ? !natural(row.lastByteMs) || row.lastByteMs < row.elapsedMs
        : row.lastByteMs !== null)
    ) {
      throw new Error('Invalid command or timestamp in the ELM transcript.');
    }
    const { response, receivedBytes, command: tx, elapsedMs, lastByteMs } = row;
    prior = lastByteMs ?? elapsedMs;
    if (tx.startsWith('AT')) {
      if (response !== null) throw new Error('Adapter control responses must be omitted.');
    } else {
      if (
        !Array.isArray(response) ||
        response.length > receivedBytes ||
        (response.length !== receivedBytes && !(t.truncated && i === t.exchanges.length - 1)) ||
        response.some((b) => !natural(b, 255))
      )
        throw new Error('Invalid diagnostic receive bytes.');
      total += response.length;
      if (total > 2 * 1024 * 1024) throw new Error('ELM transcript exceeds the receive limit.');
    }
    return { response, receivedBytes, command: tx, elapsedMs, lastByteMs };
  });
  return {
    schemaVersion: 1,
    ...(t.provenance === 'synthetic' ? { provenance: 'synthetic' as const } : {}),
    startedAtUnixMs: t.startedAtUnixMs,
    preference: t.preference,
    baudRate: t.baudRate,
    truncated: t.truncated,
    partialTxBytes: t.partialTxBytes,
    exchanges,
  };
}

export function visibleBytes(data: number[]) {
  return data
    .map((b) =>
      b === 13
        ? '\\r'
        : b === 10
          ? '\\n'
          : b >= 32 && b <= 126
            ? String.fromCharCode(b)
            : '\\x' + octet(b),
    )
    .join('');
}

// The byte ledger always survives even when decoding is withheld. Require a
// complete prompt, unambiguous line framing and explicit VPW preference.
// These individual lines cannot certify that the operation succeeded.
function decodeTrace(trace: Transcript) {
  const frames: VpwFrame[] = [];
  if (trace.preference !== 'j1850-vpw') return frames;
  for (const row of trace.exchanges) {
    if (!row.response || row.response.length !== row.receivedBytes) continue;
    const packet = String.fromCharCode(...row.response)
      .replaceAll('\0', '')
      .trim();
    if (!/^[\x09\x0a\x0d\x20-\x3d\x3f-\x7e]*>$/.test(packet)) continue;
    const lines = packet
      .slice(0, -1)
      .split(/[\r\n]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (lines[0]?.replace(/[ \t]/g, '').toUpperCase() === row.command) lines.shift();
    if (lines[0]?.toUpperCase().startsWith('SEARCHING...')) {
      lines[0] = lines[0].slice(12).trim();
      if (!lines[0]) lines.shift();
    }
    if (
      !lines.length ||
      lines.length > 64 ||
      lines.some((line) => !/^(?:[0-9A-F]{2}[ \t]+){0,31}[0-9A-F]{2}$/i.test(line))
    )
      continue;
    const batch = lines.map((line) =>
      inspectVpw(
        line.replace(/[ \t]+/g, ' '),
        row.lastByteMs,
        trace.provenance === 'synthetic' ? 'example' : 'adapter',
      ),
    );
    const seen = new Set<string>();
    const mixedNegative =
      batch.some((f) => f.kind === 'negative') && batch.some((f) => f.kind === 'reply');
    const matches =
      !mixedNegative &&
      batch.every((frame) => {
        const source = frame.source;
        if (!source || (seen.has(source) && /^(01|02)/.test(row.command))) return false;
        seen.add(source);
        const payload = frame.hex.split(' ').slice(3, -1);
        if (frame.kind === 'negative') return payload[1] === row.command.slice(0, 2);
        if (frame.kind !== 'reply') return false;
        return row.command.startsWith('01')
          ? payload[0] === '41' && payload[1] === row.command.slice(2)
          : row.command.startsWith('02')
            ? payload[0] === '42' && payload[1] === row.command.slice(2, 4) && payload[2] === '00'
            : row.command === '03'
              ? payload[0] === '43'
              : row.command === '07'
                ? payload[0] === '47'
                : payload[0] === '49' && payload[1] === row.command.slice(2);
      });
    for (const frame of batch) {
      if (
        matches ||
        (frame.kind === 'negative' && frame.hex.split(' ')[4] === row.command.slice(0, 2)) ||
        frame.kind === 'damaged' ||
        frame.kind === 'unknown' ||
        frame.kind === 'request'
      )
        frames.push(frame);
      else
        frames.push({
          ms: frame.ms,
          hex: frame.hex,
          reported: frame.reported,
          kind: 'damaged',
          expectedCrc: frame.expectedCrc,
          detail: 'Unmatched or mixed exchange · withheld',
        });
    }
  }
  return frames;
}

export const serialOutcomes = {
  setup: 'Setup reply counted',
  noSetup: 'No setup bytes',
  silent: 'No serial response',
  incomplete: 'Missing or extra prompt',
  partial: 'Cut off in storage',
  echo: 'No data beyond echo or prompt',
  noData: 'Adapter reported NO DATA',
  unavailable: 'Adapter could not connect',
  busy: 'Adapter reported BUS BUSY',
  full: 'Adapter buffer full',
  alert: 'Adapter error or stop',
  negative: 'Negative response',
  withheld: 'Damaged or mismatched reply',
  request: 'Request bytes only',
  matching: 'Matching VPW data',
  raw: 'Unclassified serial data',
};
type Outcome = keyof typeof serialOutcomes;

function outcome(row: Exchange, frames: VpwFrame[]): Outcome {
  if (!row.response) return row.receivedBytes ? 'setup' : 'noSetup';
  if (!row.receivedBytes) return 'silent';
  if (row.receivedBytes !== row.response.length) return 'partial';
  const packet = String.fromCharCode(...row.response)
    .replaceAll('\0', '')
    .trim()
    .toUpperCase();
  if (!packet.endsWith('>') || packet.indexOf('>') !== packet.length - 1) return 'incomplete';
  const lines = packet
    .slice(0, -1)
    .split(/[\r\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (lines[0]?.replace(/[ \t]/g, '') === row.command) lines.shift();
  if (!lines.length) return 'echo';
  if (lines.includes('NO DATA')) return 'noData';
  if (lines.includes('UNABLE TO CONNECT')) return 'unavailable';
  if (lines.includes('BUS BUSY')) return 'busy';
  if (lines.includes('BUFFER FULL')) return 'full';
  if (
    lines.some((line) =>
      ['STOPPED', 'BUS ERROR', 'DATA ERROR', 'CAN ERROR', '?', 'ERROR'].includes(line),
    )
  )
    return 'alert';
  if (frames.some((f) => f.kind === 'negative')) return 'negative';
  if (frames.some((f) => f.kind === 'damaged')) return 'withheld';
  if (frames.length && frames.every((f) => f.kind === 'request')) return 'request';
  if (frames.length && frames.every((f) => f.kind === 'reply')) return 'matching';
  return 'raw';
}

export function inspectTrace(trace: Transcript) {
  const frames: VpwFrame[] = [];
  const labels: Outcome[] = [];
  const counts: Partial<Record<Outcome, number>> = {};
  let omitted = 0;
  for (const row of trace.exchanges) {
    const batch = row.response ? decodeTrace({ ...trace, exchanges: [row] }) : [];
    const label = outcome(row, batch);
    labels.push(label);
    counts[label] = (counts[label] ?? 0) + 1;
    if (frames.length + batch.length > 50000 || omitted) omitted += batch.length;
    else frames.push(...batch);
  }
  const setupOnly = trace.exchanges.every((x) => x.response === null);
  const summary = {
    schemaVersion: 1,
    artifactType: 'wraith-serial-counts',
    provenance: trace.provenance ?? 'unverified',
    hardwareVerified: false,
    commands: labels.length,
    partialCommand: trace.partialTxBytes > 0,
    cutoff: trace.truncated,
    counts,
  };
  return { summary, frames, labels, omitted, setupOnly };
}

export const traceFrames = (t: Transcript) => inspectTrace(t).frames;

export const serialExamples = {
  matching: 'Complete PID 00 reply',
  silent: 'No serial response',
  echo: 'Echo only',
  noData: 'Adapter reports NO DATA',
  incomplete: 'Reply cut off',
  damaged: 'Bad checksum',
  busy: 'Adapter reports BUS BUSY',
};
export function traceExample(which: keyof typeof serialExamples): Transcript {
  const response = {
    matching: '48 6B 10 41 00 08 10 80 00 BB\r>',
    silent: '',
    echo: '01 00\r>',
    noData: 'NO DATA\r>',
    incomplete: '48 6B 10 41 00 08',
    damaged: '48 6B 10 41 00 08 10 80 00 BA\r>',
    busy: 'BUS BUSY\r>',
  }[which];
  const rows: Exchange[] = ['ATZ', 'ATI', 'ATM0', 'ATE0', 'ATL0', 'ATS1', 'ATH1', 'ATTP2'].map(
    (command, i) => ({
      command,
      elapsedMs: i * 100,
      receivedBytes: i < 2 ? 18 : 4,
      response: null,
      lastByteMs: i * 100 + 15,
    }),
  );
  rows.push({
    command: '0100',
    elapsedMs: 800,
    receivedBytes: response.length,
    response: [...new TextEncoder().encode(response)],
    lastByteMs: response.length ? 858 : null,
  });
  if (which === 'matching')
    rows.push({
      command: 'ATDPN',
      elapsedMs: 860,
      receivedBytes: 3,
      response: null,
      lastByteMs: 875,
    });
  return checkTrace({
    schemaVersion: 1,
    provenance: 'synthetic',
    preference: 'j1850-vpw',
    startedAtUnixMs: 0,
    baudRate: 38400,
    exchanges: rows,
    truncated: false,
    partialTxBytes: 0,
  });
}
