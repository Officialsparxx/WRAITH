// Compare evidence without assigning different files to the same connection.
// Record types, statuses and counts in the public summary are closed lists.
import { parseLinkCapture, MAX_LINK_BYTES } from './linkCaptureLog';
import { parseLinkProbe, parseLinkFixture, FIXTURE_LIMIT } from './linkFixture';
import { edgeFileLimit, parseDigital } from './digitalTrace';
import { parsePulse, PULSE_BYTES } from './linkPulse';
import { parseScope, SCOPE_BYTES } from './linkScope';
import { reviewReceiver, rxIdentity, rxFileLimit } from './linkRx';
import { checkTrace, inspectTrace, SERIAL_FILE_LIMIT, serialOutcomes } from './serialTrace';
import { savedVpw } from './vpwDetail';
import { inspectVpw, vpwSummary, type VpwFrame } from './vpw';
import { parseCodes, codesLimit, codesName } from './linkCodes';
import { readFrameBlob } from './frameArchive';
import { parseSnapshot, snapshotExampleName, snapshotName, snapshotLimit } from './linkSnapshot';

export const kinds = {
  codes: 'Mode 03 fragment',
  snapshot: 'Mode 01 snapshot',
  listener: 'Listener',
  receiver: 'RX monitor',
  elm: 'ELM operation',
  vpw: 'VPW result',
  archive: 'Frame export',
  pulse: 'Pulse',
  scope: 'Scope',
  fixture: 'Fixture',
  probe: 'PROBE v1',
  notes: 'Visit notes',
  start: 'Client startup',
  other: 'Unknown file',
};
export const findings = {
  codes: 'One stored-code reply fragment',
  snapshot: '17 matching request and reply pairs',
  'missing-pair': 'Missing listener file',
  'missing-result': 'Missing two-line result',
  conflict: 'Result and edges disagree',
  incomplete: 'Partial evidence',
  invalid: 'File could not be verified',
  unknown: 'Use a different reader',
  'no-ticks': 'No heartbeat',
  quiet: 'No input observed',
  activity: 'Input activity only',
  damaged: 'No intact frames',
  request: 'Request observed without a reply',
  'other-traffic': 'Other traffic observed',
  response: 'Response bytes observed',
  support: 'PID 00 response bytes',
  negative: 'Negative response',
  setup: 'Adapter commands only',
  'adapter-stop': 'Stopped at the adapter',
  'no-response': 'No usable reply',
  'local-echo-only': 'Electrical echo only',
  'no-local-echo': 'No electrical echo',
  'busy-input': 'Input active before request',
  'later-activity': 'Later activity without a matching reply',
  'crc-failure': 'Invalid response · CRC error',
  detached: 'Detached experiment only',
  manual: 'Operator notes',
  'voltage-unavailable': 'Voltage check unsupported',
  simulated: 'Simulated voltage only',
};
type Kind = keyof typeof kinds;
type Finding = keyof typeof findings;
interface Observation {
  kind: Kind;
  finding: Finding;
  description: string;
  next: string;
  problem?: boolean;
  example?: boolean;
  counts?: ReturnType<typeof vpwSummary>['counts'];
}
interface FileInfo {
  name: string;
  bytes: number;
  sha256: string | null;
}
export interface Entry extends Observation {
  files: FileInfo[];
}
export interface Visit {
  schemaVersion: 1;
  artifactType: 'wraith-visit-inventory';
  hardwareVerified: false;
  entries: Entry[];
}

function observation(
  kind: Kind,
  finding: Finding,
  description: string,
  next: string,
  problem = false,
): Observation {
  return { kind, finding, description, next, problem };
}
function traffic(frames: VpwFrame[]) {
  const { counts, discovery } = vpwSummary(frames);
  const finding: Finding = discovery.length
    ? 'support'
    : counts.reply
      ? 'response'
      : counts.negative
        ? 'negative'
        : counts.unknown
          ? 'other-traffic'
          : counts.request
            ? 'request'
            : counts.damaged
              ? 'damaged'
              : 'quiet';
  const next = {
    support:
      'Compare the source and bitmap with the original request. A response alone cannot identify the PCM.',
    response:
      'Check the service, source and request together. A recorded reply is insufficient to authenticate the sender.',
    negative: 'Keep the negative response. No measurement was obtained from it.',
    'other-traffic':
      'Inspect the unidentified bytes. Do not assume a sender from a changing value.',
    request:
      'Check for a later independent response. A request or local echo cannot establish communication.',
    damaged: 'Keep the original bytes and recording health. Inspect framing and checksum failures.',
    quiet: 'No traffic can be inferred from this window.',
  }[finding];
  return { counts, finding, next };
}

function listener(health: string, data: string): Observation {
  const rows: VpwFrame[] = [];
  const s = parseLinkCapture(health, data, (row) => {
    if (rows.length >= 150000) throw new Error();
    rows.push(inspectVpw(row.hex, row.ms, row.result));
  });
  const result = traffic(rows);
  const poor =
    s.status !== 'stopped' ||
    !!(s.drops || s.invalidSerial || s.missingTicks) ||
    s.restMv > 150 ||
    s.ticks < 3;
  const msg =
    s.ticks +
    ' ticks · ' +
    s.edges +
    ' edges · ' +
    s.frames +
    ' frames · ' +
    s.drops +
    ' drops. ' +
    (s.status === 'interrupted'
      ? 'Interrupted. '
      : s.status === 'unconfirmed'
        ? 'No closing record. '
        : '') +
    (s.missingTicks || s.invalidSerial ? 'Missing ticks or serial errors. ' : '') +
    (s.restMv > 150 ? 'High startup reading. ' : '');
  const [finding, next]: [Finding, string] = rows.length
    ? [result.finding, result.next]
    : s.edges || s.highMs
      ? [
          'activity',
          'Inspect the input capture and recording quality. Activity alone gives no sender.',
        ]
      : s.ticks
        ? [
            'quiet',
            'Only the heartbeat is established. Check the separate input evidence and whether a request was expected.',
          ]
        : ['no-ticks', 'Verify the recording pair before interpreting silence.'];
  return {
    ...observation('listener', finding, msg + 'Passive recording.', next, poor),
    counts: result.counts,
  };
}

function startRecord(v: Record<string, unknown>): Observation {
  const sim = v.source === 'USB-only Rev C RX VBAT-SIM';
  if (
    (!sim && v.source !== 'USB-only Rev C RX') ||
    v.client !== 'python-OBD 0.7.3' ||
    !Array.isArray(v.transactions) ||
    v.transactions.length !== 8 ||
    (sim
      ? v.voltageIsSimulated !== true || v.blocked0100BeforeWrite !== true
      : v.voltageIsSimulated !== undefined || v.blocked0100BeforeWrite !== undefined)
  )
    throw new Error();
  const banner = rxIdentity + (sim ? ' VBAT-SIM' : '') + '\r>';
  const expected = [
    ['ATZ\r', 'ATZ\r' + banner],
    ['ATI\r', 'ATI\r' + banner],
    ['ATZ\r', 'ATZ\r' + banner],
    ['ATE0\r', 'ATE0\rOK\r>'],
    ['ATH1\r', 'OK\r>'],
    ['ATL0\r', 'OK\r>'],
    ['AT RV\r', sim ? '12.6V\r>' : '?\r>'],
    sim ? ['ATTP2\r', 'OK\r>'] : ['ATZ\r', ''],
  ];
  if (JSON.stringify(v.transactions) !== JSON.stringify(expected)) throw new Error();
  return sim
    ? observation(
        'start',
        'simulated',
        'RX VBAT-SIM · artificial 12.6 V. The client record says the laptop blocked 01 00 before writing.',
        'No supply measurement or vehicle response. Keep this profile separate from ordinary RX.',
      )
    : observation(
        'start',
        'voltage-unavailable',
        'Normal USB-only RX · the client received ? for AT RV. No diagnostic request recorded.',
        'This client stopped during adapter setup. The WRAITH receiver does not require voltage reporting.',
      );
}

function serial(input: unknown): Observation {
  const t = checkTrace(input);
  const { labels, frames, omitted, setupOnly } = inspectTrace(t);
  const data = traffic(frames);
  const example = t.provenance === 'synthetic';
  const issue = labels.findIndex((l) => l !== 'setup' && l !== 'matching');
  const truncated = t.truncated || !!t.partialTxBytes || !!omitted;
  const commands = t.exchanges.filter((x) => x.response !== null);
  let finding: Finding = setupOnly ? 'setup' : data.finding;
  let next = setupOnly
    ? 'No complete diagnostic command. Verify device identity and setup before interpreting vehicle connectivity.'
    : data.next;
  const prefix =
    commands.length +
    ' complete diagnostic command' +
    (commands.length === 1 ? '' : 's') +
    ' · ' +
    frames.length +
    ' frame line' +
    (frames.length === 1 ? '' : 's') +
    '. ';
  let description = prefix;
  if (issue >= 0) {
    const label = labels[issue];
    description +=
      'First exception at ' + t.exchanges[issue].command + ' · ' + serialOutcomes[label] + '. ';
    if (['noSetup', 'alert', 'busy', 'unavailable', 'full'].includes(label)) {
      finding = 'adapter-stop';
      next = 'Inspect the transcript and the operation error. Do not repeat automatically.';
    } else if (label === 'negative') {
      finding = 'negative';
      next = 'Keep the negative reply and check the requested service.';
    } else if (label === 'raw') {
      finding = 'other-traffic';
      next = 'Use the raw transcript. This reader decodes only explicitly selected VPW.';
    } else {
      finding = 'no-response';
      next =
        'Review the first exception and any later observations separately. Do not substitute a zero.';
    }
  }
  if (truncated) {
    description += 'Some bytes, a command or decoded rows were cut off. ';
    finding = 'incomplete';
    next = 'Keep the original and inspect the cutoff before drawing conclusions.';
  }
  if (!t.exchanges.length) {
    finding = 'incomplete';
    description += 'No complete command recorded.';
  }
  if (frames.length) description += 'Verify the protocol separately in the operation result.';
  return {
    ...observation(
      'elm',
      finding,
      description,
      next,
      truncated || issue >= 0 || !t.exchanges.length,
    ),
    counts: data.counts,
    example,
  };
}

function jsonEvidence(raw: unknown, bytes: number): Observation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error();
  const envelope = raw as Record<string, unknown>;
  const v = (
    envelope.protocolVersion === 1 && envelope.ok === true ? envelope.result : raw
  ) as Record<string, unknown>;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
  if (v.artifactType === 'wraith-link-rx') {
    if (bytes > rxFileLimit) throw new Error();
    const rx = reviewReceiver(v);
    const c = rx.capture!;
    const bad =
      !c.stopConfirmed ||
      !!(rx.invalid || rx.partial || rx.omitted || rx.bufferFull) ||
      c.reason === 'limit' ||
      c.reason === 'consumer-closed';
    const data = traffic(rx.frames);
    const description =
      c.beforeStopBytes +
      ' serial bytes before stop · ' +
      (rx.bytes - c.beforeStopBytes) +
      ' closing bytes · ' +
      rx.frames.length +
      ' frames. ' +
      (c.stopConfirmed ? 'Stop acknowledged. ' : 'Stop unconfirmed. ') +
      (rx.bufferFull ? 'Receiver buffer full. ' : '') +
      'Zero vehicle requests.';
    return {
      ...observation(
        'receiver',
        bad ? 'incomplete' : data.finding,
        description,
        bad
          ? 'Inspect the original RX chunks for interruptions or rejected lines.'
          : rx.frames.length
            ? data.next
            : 'The receiver returned no frames. It filters invalid input. No conclusion about the vehicle.',
        bad,
      ),
      counts: data.counts,
    };
  }
  if ('exchanges' in v) return serial(v);
  if (v.artifactType === 'wraith-visit-notes') {
    if (
      v.schemaVersion !== 1 ||
      v.hardwareVerified !== false ||
      v.provenance !== 'operator-notes' ||
      !Array.isArray(v.marks) ||
      !v.marks.length ||
      v.marks.length > 300
    )
      throw new Error();
    let last = 0;
    for (const m of v.marks) {
      if (
        !m ||
        typeof m.event !== 'string' ||
        typeof m.note !== 'string' ||
        !Number.isSafeInteger(m.hostUnixMs) ||
        m.hostUnixMs < 0 ||
        !Number.isSafeInteger(m.elapsedMs) ||
        m.elapsedMs < last
      )
        throw new Error();
      last = m.elapsedMs;
    }
    return observation(
      'notes',
      'manual',
      v.marks.length + ' manual markers. Notes are omitted from this inventory.',
      'Consult the original for ignition and connector observations. Host and receiver clocks differ.',
    );
  }
  if ('transactions' in v && 'client' in v) return startRecord(v);
  const saved = savedVpw(v);
  if (saved) {
    const { counts, next, finding } = traffic(saved);
    return {
      ...observation(
        'vpw',
        finding,
        saved.length + ' rechecked frames in a saved result. Original session unverified.',
        next,
      ),
      counts,
    };
  }
  if (v.artifactType === 'wraith-vpw-detail' || v.artifactType === 'wraith-vpw-check')
    throw new Error();
  return unrecognized();
}
function unrecognized() {
  return observation(
    'other',
    'unknown',
    'Outside this review. No communication verdict.',
    'Use Open log for measurement logs or Review saved reports for discovery and emissions.',
    true,
  );
}

const attemptName = /\.(fixture|probe)\.(txt|log)$/i;
const probeFindings: Partial<Record<number, Finding>> = {
  2: 'support',
  '-1': 'busy-input',
  '-2': 'no-local-echo',
  '-7': 'local-echo-only',
  '-8': 'later-activity',
  '-9': 'crc-failure',
  '-10': 'incomplete',
};
function attempt(files: File[], source: ArrayBuffer[], probe: boolean): Observation {
  const at = files.findIndex((f) => /\.txt$/i.test(f.name));
  const kind = probe ? 'probe' : 'fixture';
  if (at < 0)
    return observation(
      kind,
      'missing-result',
      'An edge log is only a companion.',
      'Select the original two-line result with the same recording name.',
      true,
    );
  if (files[at].size > FIXTURE_LIMIT) throw new Error();
  const ascii = (i: number) =>
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source[i]);
  const text = ascii(at);
  const p = probe ? parseLinkProbe(text) : parseLinkFixture(text);
  const finding = probe ? (probeFindings[p.code] ?? 'no-response') : 'detached';
  const next =
    'Open One request for raw output and timing. The recording cannot verify a controller or electrical safety.';
  let description =
    (probe ? 'One-request attempt' : 'Detached fixture') +
    ' · unverified origin. ' +
    p.outcome +
    '.';
  if (files.length === 2) {
    if (files[1 - at].size > edgeFileLimit) throw new Error();
    const trace = parseDigital(probe ? 'PROBE' : 'FIXTURE', text, ascii(1 - at));
    description += ' ' + trace.verdict + '.';
    if (trace.disputed)
      return observation(
        kind,
        'conflict',
        description,
        'Keep both originals. Use Compare digital edges to review the disagreement.',
        true,
      );
  }
  return observation(kind, finding, description, next, p.code !== 2);
}

const isPair = /^listen-\d{8}-\d{6}-\d{6}\.(?:health\.tsv|txt)$/;
const decode = (data: ArrayBuffer) => new TextDecoder('utf-8', { fatal: true }).decode(data);
async function inspect(files: File[], source: ArrayBuffer[]): Promise<Observation> {
  const file = files[0];
  if (codesName(file.name)) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source[0]);
    const result = parseCodes(text, snapshotExampleName(file.name));
    const example = result.origin === 'synthetic';
    return {
      ...observation(
        'codes',
        'codes',
        (example ? 'Synthetic sample. ' : 'Origin unverified. ') +
          result.codes.length +
          ' non-padding entries in one Mode 03 response from 0x10.',
        'Open Mode 03 for the raw frame. One fragment cannot prove a complete list or a clear vehicle.',
      ),
      counts: { request: 1, reply: 1, unknown: 0, damaged: 0, negative: 0 },
      example,
    };
  }
  if (snapshotName(file.name)) {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(source[0]);
    const { rows, synthetic, complete } = parseSnapshot(text, snapshotExampleName(file.name));
    return {
      ...observation(
        'snapshot',
        complete ? 'snapshot' : 'incomplete',
        (synthetic ? 'Synthetic sample. ' : 'Origin unverified. ') +
          rows.length +
          ' of 17 Mode 01 pairs from source 0x10 passed file checks.',
        'Open Mode 01 snapshot for units, monitor status and individual frames. No values inferred for missing channels.',
        !complete,
      ),
      counts: vpwSummary(rows.flatMap((row) => [row.request, row.reply])).counts,
      example: synthetic,
    };
  }
  const profile = attemptName.exec(file.name);
  if (profile) return attempt(files, source, profile[1].toLowerCase() === 'probe');
  if (file.name.toLowerCase().endsWith('.log')) return unrecognized();
  if (isPair.test(file.name)) {
    if (files.length !== 2)
      return observation(
        'listener',
        'missing-pair',
        'The timestamped listener pair is incomplete.',
        'Select both original files with the same recording name.',
        true,
      );
    if (files.some((x) => x.size > MAX_LINK_BYTES)) throw new Error();
    const health = files.findIndex((x) => x.name.endsWith('.health.tsv'));
    return listener(decode(source[health]), decode(source[1 - health]));
  }
  if (file.name.toLowerCase().endsWith('.ndjson')) {
    const first = new TextDecoder().decode(source[0].slice(0, 2048));
    if (!first.split('\n')[0].includes('wraith-vpw-frame-review')) return unrecognized();
    const archive = await readFrameBlob(new Blob([source[0]]));
    const data = traffic(archive.frames);
    return {
      ...observation(
        'archive',
        data.finding,
        archive.frames.length + ' frames in a derived file. Session evidence is missing.',
        'Use the original recording when assessing delivery and timing.',
      ),
      counts: data.counts,
      example: archive.origin.includes('example'),
    };
  }
  if (file.size > SERIAL_FILE_LIMIT) throw new Error();
  const text = decode(source[0]);
  if (text.startsWith('SCOPE ') || file.name.endsWith('.scope.txt')) {
    if (file.size > SCOPE_BYTES) throw new Error();
    const scope = parseScope(text);
    const data = traffic(scope.frames);
    const quiet = scope.trigger === null;
    return {
      ...observation(
        'scope',
        quiet ? 'quiet' : scope.frames.length ? data.finding : 'activity',
        scope.sampled.toLocaleString('en-US') +
          ' local samples. ' +
          (quiet ? 'No trigger.' : scope.frames.length + ' candidate frames.') +
          (scope.peakMv === null ? ' Clipped or over range.' : ''),
        'Examine the local input window separately. The voltage at the vehicle connector is unknown.',
        scope.peakMv === null,
      ),
      counts: data.counts,
    };
  }
  if (text.startsWith('PULSE ') || file.name.endsWith('.pulse.txt')) {
    if (file.size > PULSE_BYTES) throw new Error();
    const p = parsePulse(text);
    return observation(
      'pulse',
      'detached',
      p.finding + '.',
      'A local pulse cannot verify the connector. Keep detached from the car.',
      p.peakMv === null,
    );
  }
  if (text.startsWith('PROBE ')) throw new Error();
  if (text.startsWith('FIXTURE ')) {
    if (file.size > FIXTURE_LIMIT) throw new Error();
    const f = parseLinkFixture(text);
    return observation(
      'fixture',
      'detached',
      f.outcome + '.',
      'A fixture result cannot establish on-car transmit safety.',
      f.code !== 2,
    );
  }
  if (file.name.toLowerCase().endsWith('.json')) return jsonEvidence(JSON.parse(text), file.size);
  return unrecognized();
}

export async function reviewVisit(
  files: File[],
  progress?: (done: number, total: number) => boolean,
): Promise<Visit> {
  if (
    !files.length ||
    files.length > 64 ||
    files.reduce((n, f) => n + f.size, 0) > 144 * 1024 * 1024
  )
    throw new Error('Select 1–64 saved files with a combined size up to 144 MiB.');
  if (new Set(files.map((f) => f.name.toLowerCase())).size !== files.length)
    throw new Error('Duplicate names. Review one folder at a time so recordings cannot be mixed.');
  const groups = new Map<string, File[]>();
  for (const f of files) {
    const key = isPair.test(f.name)
      ? 'pair:' + f.name.split('.')[0]
      : attemptName.test(f.name)
        ? 'attempt:' + f.name.slice(0, -4)
        : 'file:' + f.name;
    const group = groups.get(key) ?? [];
    group.push(f);
    groups.set(key, group);
  }
  const entries: Entry[] = [];
  for (const parts of groups.values()) {
    if (progress && !progress(entries.length, groups.size)) throw new Error('Cancelled.');
    const info = parts.map(({ name, size }) => ({ name, bytes: size, sha256: null }) as FileInfo);
    try {
      if (
        parts.some(
          (f) =>
            !f.size ||
            (snapshotName(f.name) && f.size > snapshotLimit) ||
            (codesName(f.name) && f.size > codesLimit) ||
            f.size >
              (f.name.toLowerCase().endsWith('.ndjson') ? 128 * 1024 * 1024 : SERIAL_FILE_LIMIT),
        )
      )
        throw new Error();
      const buffers = await Promise.all(parts.map((f) => f.arrayBuffer()));
      if (globalThis.crypto?.subtle)
        for (let i = 0; i < info.length; i++) {
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', buffers[i]));
          info[i].sha256 = Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
        }
      entries.push({ ...(await inspect(parts, buffers)), files: info });
    } catch {
      entries.push({
        ...observation(
          snapshotName(parts[0].name) ? 'snapshot' : codesName(parts[0].name) ? 'codes' : 'other',
          'invalid',
          'Unsupported contents, inconsistent fields, a changed file or a size limit.',
          'Open the original in the appropriate single-file panel. Do not treat it as a complete recording.',
          true,
        ),
        files: info,
      });
    }
  }
  return {
    schemaVersion: 1,
    artifactType: 'wraith-visit-inventory',
    hardwareVerified: false,
    entries,
  };
}

export function visitCounts(visit: Visit) {
  const outcomes: Partial<Record<Finding, number>> = {};
  const types: Partial<Record<Kind, number>> = {};
  for (const entry of visit.entries) {
    outcomes[entry.finding] = (outcomes[entry.finding] ?? 0) + 1;
    types[entry.kind] = (types[entry.kind] ?? 0) + 1;
  }
  return {
    schemaVersion: 1,
    artifactType: 'wraith-visit-counts',
    hardwareVerified: false,
    entries: visit.entries.length,
    flagged: visit.entries.filter((e) => e.problem).length,
    declaredExamples: visit.entries.filter((e) => e.example).length,
    types,
    outcomes,
  };
}

export interface InventoryCheck {
  matches: number;
  changed: string[];
  missing: string[];
  added: string[];
}
export function compareInventory(current: Visit, input: unknown): InventoryCheck {
  function collect(visit: Visit) {
    const fail = (): never => {
      throw new Error('Expected a complete private visit inventory with a SHA-256 for every file.');
    };
    if (
      !visit ||
      visit.schemaVersion !== 1 ||
      visit.hardwareVerified !== false ||
      visit.artifactType !== 'wraith-visit-inventory' ||
      !Array.isArray(visit.entries) ||
      !visit.entries.length ||
      visit.entries.length > 64
    )
      fail();
    const checks = new Map<string, string>();
    for (const e of visit.entries) {
      if (!e || !Array.isArray(e.files) || !e.files.length || e.files.length > 2) fail();
      for (const f of e.files) {
        if (
          !f ||
          typeof f.name !== 'string' ||
          !f.name ||
          f.name.length > 512 ||
          /[\\/\x00-\x1f]/.test(f.name) ||
          !Number.isSafeInteger(f.bytes) ||
          f.bytes <= 0 ||
          typeof f.sha256 !== 'string' ||
          !/^[0-9a-f]{64}$/.test(f.sha256) ||
          checks.has(f.name)
        )
          fail();
        checks.set(f.name, f.bytes + '/' + f.sha256);
      }
    }
    if (checks.size > 64) fail();
    return checks;
  }
  // Only the original file name, byte length and digest participate.
  // A saved classification, note, flag or instruction is never trusted.
  const now = collect(current),
    prior = collect(input as Visit);
  const changed: string[] = [];
  const missing: string[] = [];
  let matches = 0;
  for (const [name, stamp] of prior) {
    if (!now.has(name)) missing.push(name);
    else if (now.get(name) !== stamp) changed.push(name);
    else matches++;
  }
  const added = [...now.keys()].filter((name) => !prior.has(name));
  return { matches, changed, missing, added };
}
