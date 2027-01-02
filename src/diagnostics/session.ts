import catalog from './catalog.json';
import { alertAdvice, knownAlert } from './alerts';
import type {
  Capture,
  Connection,
  Discovery,
  Event,
  Issue,
  LogConfig,
  Observation,
  SessionLog,
  Summary,
  Protocol,
  Scenario,
} from './types';
import { errorText } from '../ui/download';

export const signals = catalog.filter((item) => item.unit !== 'bitmap');
export const MAX_LOG_PIDS = 12;
export const signal = (pid: number) => signals.find((item) => item.pid === pid);
export const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
export const protocolName: Record<Protocol, string> = {
  'j1850-vpw': 'J1850 VPW',
  'can11-bit500k': 'CAN · 11-bit · 500 kbit/s',
  'can29-bit500k': 'CAN · 29-bit · 500 kbit/s',
  'can11-bit250k': 'CAN · 11-bit · 250 kbit/s',
  'can29-bit250k': 'CAN · 29-bit · 250 kbit/s',
};
export const statusName: Record<Summary['status'], string> = {
  completed: 'Completed',
  cancelled: 'Cancelled',
  failed: 'Failed',
  duration_limit: 'Time limit',
};
export const defaultConfig: LogConfig = {
  pids: [12, 5],
  cycles: 10,
  intervalMs: 1000,
  maxDurationMs: 30000,
};
export const defaultConnection: Connection = {
  port: '',
  baudRate: 38400,
  protocol: 'j1850-vpw',
  commandTimeoutMs: 1500,
};

export function issueFrom(error: unknown): Issue {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    const issue = error as Issue;
    return { code: issue.code, message: errorText(error), details: issue.details };
  }
  return { code: 'local_error', message: errorText(error) };
}

function validInt(value: number, lower: number, upper: number) {
  return Number.isInteger(value) && value >= lower && value <= upper;
}

export function connectionProblem(config: Connection): string | null {
  if (!config.port) return 'Select an enumerated port.';
  if (!validInt(config.baudRate, 1200, 2000000))
    return 'Enter a baud rate between 1,200 and 2,000,000.';
  if (!validInt(config.commandTimeoutMs, 100, 10000))
    return 'Enter a command timeout between 100 and 10,000 ms.';
  return null;
}

export function sameDiscovery(actual: Discovery, expected: Discovery) {
  return (
    actual.port === expected.port &&
    actual.baudRate === expected.baudRate &&
    actual.adapterIdentity === expected.adapterIdentity &&
    actual.protocol === expected.protocol &&
    actual.ecuSource === expected.ecuSource &&
    actual.hardwareVerified === false &&
    actual.responders.join() === expected.responders.join() &&
    actual.supportedPids.join() === expected.supportedPids.join() &&
    JSON.stringify(actual.rawSupportPayloads) === JSON.stringify(expected.rawSupportPayloads)
  );
}

export function logProblem(config: LogConfig, discovery: Discovery): string | null {
  if (!config.pids.length) return 'Select at least one supported channel.';
  if (config.pids.length > MAX_LOG_PIDS) return 'Select up to 12 channels per session.';
  if (
    config.pids.some((pid) => !signal(pid) || !discovery.supportedPids.includes(pid)) ||
    new Set(config.pids).size !== config.pids.length
  )
    return 'Choose distinct channels supported by this ECU.';
  if (!validInt(config.cycles, 1, 600)) return 'Enter 1 to 600 cycles.';
  if (!validInt(config.intervalMs, 100, 60000))
    return 'Enter a cycle interval between 100 and 60,000 ms.';
  if (!validInt(config.maxDurationMs, 100, 3600000))
    return 'Enter a time limit between 100 and 3,600,000 ms.';
  return null;
}

/** An intentionally conservative lower bound. Protocol setup and actual
 * response latency will usually make a session longer. */
export function minimumDuration(config: LogConfig) {
  const inCycle = Math.max(0, config.pids.length - 1) * 120;
  return (
    Math.max(0, config.cycles - 1) * Math.max(config.intervalMs, config.pids.length * 120) + inCycle
  );
}

export function initialPids(discovery: Discovery) {
  const defaults = defaultConfig.pids.filter((pid) => discovery.supportedPids.includes(pid));
  if (defaults.length) return defaults;
  return signals
    .filter((item) => discovery.supportedPids.includes(item.pid))
    .slice(0, 2)
    .map((item) => item.pid);
}

export function suggestedCheck(code: string, command?: string, alert?: string): string | undefined {
  const advice = alertAdvice(alert);
  if (advice) return advice;
  if (code === 'port_changed')
    return 'Use Scan for adapters and verify the device. The serial port changed before any commands were sent.';
  if (code === 'passive_listener')
    return 'Keep ELM controls off the listener port. Use Review WRAITH-Link capture with the saved .health.tsv and .txt files.';
  if (code === 'adapter_changed')
    return 'The adapter identity changed. Confirm the selected USB port and repeat Check adapter. No ECU query was required.';
  if (command === '0101' || command === '03')
    return 'An emissions reply was unavailable or inconsistent. Repeat discovery and confirm the source. No codes were cleared.';
  if (code === 'discovery_changed')
    return 'Repeat Discover ECU and review the responders and channels. Do not combine results until you identify the change.';
  if (command === 'ATZ' || command === 'ATI')
    return 'No usable adapter identity. Confirm the port, adapter power and documented USB serial rate. No ECU request was required.';
  if (command === 'ATTP2')
    return 'The adapter did not accept temporary VPW selection. Check its command set before trying the vehicle. No Mode 01 request was sent.';
  if (
    command === '0100' &&
    (code === 'no_data' || code === 'adapter_status' || code === 'adapter_timeout')
  )
    return 'The adapter reached PID discovery. Check the ignition state, selected protocol and vehicle-side interface. A silent ECU cannot confirm compatibility.';
  if (command === 'ATDPN')
    return 'The adapter did not confirm a supported active protocol. Check the selected protocol and adapter documentation.';
  if (command?.startsWith('09'))
    return 'Keep the earlier discovery. A missing calibration ID is inconclusive and does not rule out Mode 01 measurements.';
  if (command?.startsWith('AT') && code === 'adapter_error')
    return 'This adapter did not accept a required setup command. Check its documented ELM command set.';
  switch (code) {
    case 'adapter_timeout':
    case 'adapter_io':
    case 'adapter_error':
    case 'malformed_response':
      return 'Check power, port, baud rate and any other app using the cable. Try the adapter-only check first.';
    case 'adapter_status':
    case 'no_data':
    case 'unsupported_protocol':
    case 'protocol_mismatch':
      return 'Confirm ignition, the selected protocol and the adapter’s vehicle-side electronics. A USB response alone cannot confirm VPW support.';
    case 'checksum_mismatch':
      return 'The reply failed its integrity check. Keep the partial log and check the adapter and wiring before retrying.';
    case 'ambiguous_ecu':
      return 'Identify the intended ECU and select its source before retrying.';
    case 'ecu_not_found':
      return 'The selected source did not reply. Repeat discovery and review the responding modules.';
    default:
      return undefined;
  }
}

/** Keep an error report useful without copying user paths, COM names,
 * serial numbers, arbitrary error text, raw frames or the current project. */
export function setupReport(
  issue: Issue & { task: string },
  connection: Connection,
  scenario: Scenario,
) {
  const rehearsal = issue.task === 'replay';
  const adapterAlert = knownAlert(issue.details?.adapterAlert);
  const hardware = [
    'adapter',
    'monitor',
    'detail',
    'once',
    'probe',
    'calibration',
    'status',
    'read',
    'log',
  ].includes(issue.task);
  return {
    schemaVersion: 1,
    artifactType: 'wraith-diagnostic-issue',
    provenance: rehearsal ? 'scripted-replay' : hardware ? 'diagnostic-attempt' : 'local-operation',
    scenario: rehearsal ? scenario : undefined,
    task: issue.task,
    code: issue.code,
    adapterCommand: issue.details?.adapterCommand ?? null,
    adapterAlert,
    responders: issue.details?.responders ?? [],
    settings: hardware
      ? {
          baudRate: connection.baudRate,
          protocol: connection.protocol,
          ecuSource: connection.ecuSource ?? null,
          commandTimeoutMs: connection.commandTimeoutMs,
        }
      : undefined,
    suggestion:
      issue.task === 'monitor'
        ? 'The RX monitor needs its dedicated running image at 38,400 baud. A port reset may have cleared RAM. Keep the listener and bench modes on their separate tools.'
        : suggestedCheck(issue.code, issue.details?.adapterCommand, adapterAlert),
    hardwareVerified: false,
  };
}

export function needsExport(capture: Capture | null) {
  return capture?.origin === 'adapter' && !capture.savedPath;
}

/** Reserve one slot before starting another session. Prefer removing an
 * older import, rehearsal or exported log over any unexported capture. */
export function reserveHistory(capture: Capture | null, prior: Capture[]) {
  const keep = capture ? [capture, ...prior] : [...prior];
  let eviction: Capture | undefined;
  if (keep.length >= 5) {
    let index = keep.length - 1;
    while (index >= 0 && needsExport(keep[index])) index--;
    eviction = keep.splice(index < 0 ? keep.length - 1 : index, 1)[0];
  }
  return { keep, eviction };
}

export function toLog(capture: Capture): SessionLog {
  if (!capture.summary || capture.interruption)
    throw new Error('The stream is missing a confirmed ending.');
  return { header: capture.header, observations: capture.observations, summary: capture.summary };
}

export function toNdjson(capture: Capture): string {
  const record = (event: Event) =>
    JSON.stringify({ protocolVersion: 1, id: 'wraith-export', event });
  const lines = [record({ type: 'session_start', data: capture.header })];
  for (const item of capture.observations) lines.push(record({ type: 'observation', data: item }));
  if (capture.summary && !capture.interruption)
    lines.push(record({ type: 'session_end', data: capture.summary }));
  return lines.join('\n') + '\n';
}

export function observationsCsv(capture: Capture): string {
  // Only typed numbers, controlled enums, and catalog units enter CSV. No
  // device-supplied labels or free-form error text can become formulas.
  const rows = [
    'provenance,session_status,seq,cycle,ecu_source_hex,pid_hex,elapsed_ms,requested_unix_ms,received_unix_ms,poll_ms,latency_ms,value,unit,status,raw_payload_hex',
  ];
  for (const item of capture.observations) {
    const unit = signal(item.pid)?.unit ?? '';
    rows.push(
      [
        capture.header.provenance,
        capture.interruption ? 'interrupted' : (capture.summary?.status ?? 'in_progress'),
        item.seq,
        item.cycle,
        '0x' + item.source,
        '0x' + hex(item.pid),
        item.elapsedMs,
        item.requestedAtUnixMs,
        item.receivedAtUnixMs,
        item.pollDurationMs,
        item.responseLatencyMs,
        item.value,
        unit,
        item.status,
        item.rawPayload?.map(hex).join(' ') ?? '',
      ].join(','),
    );
  }
  return rows.join('\r\n') + '\r\n';
}

/** Keep live and imported data out of the editor's synthetic signal store.
 * A bad event invalidates the stream. Never invent a missing end record. */
export function appendEvent(
  current: Capture | null,
  event: Event,
  expected: Connection | 'replay',
): Capture {
  if (event.type === 'session_start') {
    const info = event.data.connection;
    const replay = expected === 'replay';
    if (
      current ||
      event.data.provenance !== (replay ? 'scripted-replay' : 'vehicle-diagnostic') ||
      event.data.schemaVersion !== 1 ||
      (replay
        ? info.port !== 'offline-replay'
        : info.port !== expected.port ||
          info.baudRate !== expected.baudRate ||
          (expected.protocol !== 'auto' && info.protocol !== expected.protocol) ||
          (expected.ecuSource && info.ecuSource !== expected.ecuSource)) ||
      !event.data.activePids.length ||
      event.data.activePids.some((pid) => !signal(pid))
    ) {
      throw new Error('Unexpected session header or adapter source.');
    }
    return { header: event.data, observations: [], origin: replay ? 'replay' : 'adapter' };
  }
  if (!current || current.summary) throw new Error('Out-of-order diagnostic event.');
  const n = current.observations.length;
  const { activePids, connection, config } = current.header;
  if (event.type === 'session_end') {
    if (
      event.data.observations !== n ||
      event.data.completedCycles !== Math.floor(n / activePids.length) ||
      event.data.complete !== (event.data.status === 'completed') ||
      event.data.missingObservations !==
        current.observations.filter((o) => o.status === 'no_data').length ||
      (event.data.complete && n !== config.cycles * activePids.length)
    )
      throw new Error('Log summary disagrees with the received measurements.');
    return { ...current, summary: event.data };
  }
  const point = event.data;
  if (
    point.seq !== n + 1 ||
    point.cycle !== 1 + Math.floor(n / activePids.length) ||
    point.pid !== activePids[n % activePids.length] ||
    point.source !== connection.ecuSource ||
    n >= Math.min(7200, config.cycles * activePids.length) ||
    (point.status === 'no_data'
      ? point.value !== null
      : point.status !== 'ok' || !Number.isFinite(point.value)) ||
    point.name !== signal(point.pid)?.name ||
    point.unit !== signal(point.pid)?.unit ||
    !Number.isSafeInteger(point.elapsedMs) ||
    point.elapsedMs < (current.observations.at(-1)?.elapsedMs ?? 0)
  ) {
    throw new Error('The measurement sequence, source or value is inconsistent.');
  }
  return { ...current, observations: [...current.observations, point] };
}

/** Split on missing values so the graph never bridges an unavailable sample. */
export function segments(points: Observation[]) {
  const parts: Observation[][] = [];
  let current: Observation[] = [];
  for (const point of points) {
    if (point.value === null) {
      current = [];
    } else {
      if (!current.length) parts.push(current);
      current.push(point);
    }
  }
  return parts;
}
