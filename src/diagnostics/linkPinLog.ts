// SNAP v1 and CODES v1. Read only explicitly selected local files.
// A matched table is a cross-check, not an authentication mechanism.
import { parseSnapshot, snapshotHeader, snapshotOrder, snapshotLimit } from './linkSnapshot';
import { parseCodes, codesHeader, codesLimit } from './linkCodes';
import { exampleFileName } from './linkTsv';
import { octet } from './vpw';
import { channelInfo, decodeReading } from './readings';
import { checkPins, stopReason, type DeviceCounts, type PinEvidence } from './recordedEdges';
import type { EdgeSample } from './digitalTrace';

export const logLimits = { snapshot: 524288, codes: 32768 };
export type FileKind = keyof typeof logLimits;
export interface Attempt {
  index: number;
  pid: string | null;
  title: string;
  report: DeviceCounts;
  pins: PinEvidence;
  blockClosed: boolean;
  inhibited: boolean;
  expectedRows: number;
  summary: string | null;
}
const uint = '(0|[1-9][0-9]{0,8})';
const tagToken = '([0-9A-F]{8})';
function requireThat(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Error(msg);
}
function match(line: string, pattern: string, label: string) {
  const m = new RegExp('^' + pattern + '$').exec(line);
  requireThat(m, 'Invalid ' + label + '. Check the profile, order and session tag.');
  return m.slice(1);
}
function unpack(line: string, prefix: string, kind: FileKind): DeviceCounts {
  const fields = match(
    line,
    prefix + ' (2|-[1-9]|-1[0-2])' + (' ' + uint).repeat(8) + ' (-|[0-9A-F]{14,22})',
    'RESULT',
  );
  const [result, fired, seen, release, edges, start, discarded, bad, poll] = fields
    .slice(0, -1)
    .map(Number);
  const response = fields.at(-1)!;
  const code = kind === 'codes';
  requireThat(
    result === 2
      ? (code ? /^[0-9A-F]{22}$/ : /^(?:[0-9A-F]{2}){7,10}$/).test(response)
      : response === '-',
    'RESULT bytes do not match the result type.',
  );
  return { result, fired, seen, release, edges, start, discarded, bad, poll, response };
}
interface Plan {
  profile: 'SNAP' | 'CODES';
  tag: string;
}
const motion = (pid: number | null, rx: string) =>
  (pid === 12 || pid === 13) && /[1-9A-F]/.test(rx.slice(10, -2));
function tableLine(r: Attempt) {
  const tx = r.pins.send.hex?.replaceAll(' ', '');
  const { response, release, start, poll } = r.report;
  return [r.index, ...(r.pid ? [r.pid] : []), tx, response, release, start, poll].join('\t') + '\n';
}
function confirm(row: Attempt, tsv: string) {
  // TX is decoded directly from SEND. RX is also independently decoded
  // from the later LISTEN pulses before invoking the existing TSV checks.
  if (row.pid) {
    const parsed = parseSnapshot(tsv);
    return decodeReading(parsed.rows.at(-1)!.reply).detail;
  }
  const { codes } = parseCodes(tsv);
  return (
    (codes.length ? 'Observed ' + codes.join(' · ') : 'Padding only') +
    ' · one fragment, completeness unknown'
  );
}

function verifyBlock(lines: string[], startAt: number, plan: Plan, i: number) {
  const { profile, tag } = plan;
  const snap = profile === 'SNAP',
    slot = tag + (snap ? ' ' + i : ''),
    pid = snap ? snapshotOrder[i - 1] : null;
  const prefix = slot + (pid === null ? '' : ' ' + octet(pid));
  const [nonce, mv] = match(
    lines[startAt],
    profile + ' CHECK 1 ' + prefix + ' ' + tagToken + ' ' + uint,
    'CHECK',
  );
  requireThat(nonce && Number(mv) <= 150, 'Elevated or invalid check level.');
  let at = startAt + 1;
  if (at === lines.length || lines[at].startsWith(profile + ' STOP ')) return { at };
  const report = unpack(lines[at++], profile + ' RESULT 1 ' + prefix, snap ? 'snapshot' : 'codes');
  if (at === lines.length) return { at };
  const [rate, n, lost] = match(
    lines[at++],
    profile + ' TRACE 1 ' + slot + (' ' + uint).repeat(3),
    'TRACE',
  ).map(Number);
  requireThat([80, 160, 240].includes(rate) && n <= 768, 'Unsupported clock or edge count.');
  const samples: EdgeSample[] = [];
  for (let j = 0; j < n && at < lines.length; j++) {
    const [tick, state] = match(
      lines[at++],
      'E ' + j + ' ' + uint + ' ([0-3])',
      'digital edge',
    ).map(Number);
    const prev = samples.at(-1);
    requireThat(
      tick > (prev?.tick ?? -1) && tick < rate * 130000 && state !== (prev?.state ?? 0),
      'Invalid edge time, order or unchanged state.',
    );
    samples.push({ tick, state });
  }
  const blockClosed = at < lines.length;
  const inhibited =
    blockClosed && match(lines[at++], profile + ' END 1 ' + slot + ' ([01])', 'END')[0] === '1';
  const pins = checkPins(samples, rate, lost, pid, report);
  if (!blockClosed)
    pins.warnings.push('No complete END record. The last block is for inspection only.');
  else if (!inhibited) pins.warnings.push('The recorder did not confirm inhibit.');
  if (
    report.fired > (snap ? 25 : 21) ||
    report.seen > 2 * report.fired ||
    report.bad > report.discarded ||
    report.discarded > report.edges ||
    (report.start && !report.edges) ||
    (!report.seen && report.release)
  )
    pins.warnings.push('The result counters are inconsistent.');
  const item: Attempt = {
    index: i,
    pid: pid === null ? null : octet(pid),
    title: pid === null ? 'Stored code fragment' : channelInfo(pid).name,
    report,
    pins,
    blockClosed,
    inhibited,
    expectedRows: n,
    summary: null,
  };
  return { at, item };
}

const stopPattern = ' STOP (startup|unarmed|inhibit|clock|exchange|motion)';
const descriptions: Record<string, string> = {
  startup: 'Startup stopped',
  clock: 'Clock check stopped',
  unarmed: 'No completed arm check',
  inhibit: 'Inhibit check failed',
  exchange: 'The exchange stopped',
  motion: 'Nonzero engine or vehicle speed reported',
};
export function inspectLog(kind: FileKind, raw: string, table?: string, example = false) {
  const snap = kind === 'snapshot',
    profile = snap ? 'SNAP' : 'CODES';
  requireThat(
    (snap || kind === 'codes') &&
      raw.length &&
      raw.length <= logLimits[kind] &&
      !/[^\x20-\x7E\n]/.test(raw),
    'Choose an ASCII .snapshot.log or .codes.log with LF endings.',
  );
  const lines = raw.split('\n'),
    tail = lines.pop()!;
  requireThat(
    lines.length > 0 &&
      lines.length <= (snap ? 17 * 772 + 4 : 774) &&
      tail.length <= 192 &&
      lines.every((l) => l.length && l.length <= 192),
    'Malformed or missing log lines.',
  );
  const attempts: Attempt[] = [];
  const problems: string[] = [];
  let limit = snap ? 0 : 1,
    tag: string | null = null,
    at = 0,
    closed = false,
    stop: string | null = null;
  let accepted = 0;
  let expected = (snap ? snapshotHeader : codesHeader) + '\n';
  let synthetic = example;
  const hasStop = () => lines[at]?.startsWith(profile + ' STOP ');
  if (!snap && lines[at].startsWith('CODES CLOCK ')) {
    match(lines[at++], 'CODES CLOCK' + (' ' + uint).repeat(4), 'clock');
    requireThat(lines[at] === 'CODES STOP clock', 'Missing clock-stop marker.');
  }
  if (!hasStop()) {
    const [id, mv] = match(lines[at++], profile + ' READY 1 ' + tagToken + ' ' + uint, 'READY');
    requireThat(Number(mv) <= 150, 'Startup check was outside its range.');
    tag = id;
    // Treat the native test-peer challenge pair as practice even on rename.
    if (
      raw.includes(
        snap ? 'SNAP CHECK 1 FFFE4747 1 0C FFFE4927 ' : 'CODES CHECK 1 FFE0A1E0 FFE0A3C0 ',
      )
    )
      synthetic = true;
    if (snap && at < lines.length && !hasStop())
      limit = Number(match(lines[at++], 'SNAP PLAN 1 ' + tag + ' (3|17)', 'PLAN')[0]);
    for (let i = 1; i <= limit && at < lines.length && !hasStop(); i++) {
      const block = verifyBlock(lines, at, { profile, tag }, i);
      at = block.at;
      if (!block.item) break;
      const row = block.item;
      attempts.push(row);
      if (!row.blockClosed) break;
      if (row.report.result === 2 && !row.pins.warnings.length && !problems.length) {
        const candidate = expected + tableLine(row);
        try {
          row.summary = confirm(row, candidate);
          expected = candidate;
          accepted++;
        } catch {
          row.pins.warnings.push('The resulting frames or timing fail the original table checks.');
        }
      }
      if (row.pins.warnings.length) problems.push('Slot ' + i + ' has inconsistent evidence.');
      if (row.report.result !== 2) {
        stop = stopReason[row.report.result] + ' (' + row.report.result + ')';
        if (snap && lines[at] === 'SNAP STOP exchange') at++;
        break;
      }
      if (snap && motion(snapshotOrder[i - 1], row.report.response)) {
        stop = descriptions.motion;
        if (lines[at] === 'SNAP STOP motion') at++;
        break;
      }
      if (i === limit) {
        if (!snap) closed = row.inhibited;
        else if (at < lines.length) {
          const [final] = match(
            lines[at++],
            'SNAP DONE 1 ' + tag + ' ' + limit + ' ([01])',
            'DONE',
          );
          closed = final === '1';
          if (!closed) problems.push('The final inhibit was not confirmed.');
        }
      }
    }
  }
  if (!stop && !closed && hasStop()) {
    const [why] = match(lines[at++], profile + stopPattern, 'STOP');
    requireThat(why !== 'motion' && why !== 'exchange', 'Unexpected terminal stop.');
    stop = descriptions[why];
  }
  requireThat(
    at === lines.length && !(tail && (closed || stop)),
    'Unexpected records after the last permitted block.',
  );
  const tableMatches = table === undefined ? null : accepted > 0 && expected === table;
  if (table !== undefined) {
    try {
      const sample = snap
        ? parseSnapshot(table).synthetic
        : parseCodes(table).origin === 'synthetic';
      synthetic ||= sample;
    } catch {
      problems.push('The selected table is malformed.');
    }
    if (!tableMatches)
      problems.push('The table differs from the complete rows decoded from the pin log.');
  }
  if (problems.length) for (const attempt of attempts) attempt.summary = null;
  const status = problems.length ? 'disputed' : stop ? 'stopped' : closed ? 'closed' : 'unfinished';
  return {
    schemaVersion: 1,
    artifactType: 'wraith-link-pin-review',
    hardwareVerified: false,
    origin: synthetic ? 'synthetic' : 'unverified-file',
    kind,
    tag,
    limit,
    attempts,
    problems,
    status,
    stop,
    finalMarker: closed,
    tableMatches,
    aligned: problems.length ? 0 : accepted,
    tailBytes: tail.length,
    totalRows: attempts.reduce((n, a) => n + a.pins.samples.length, 0),
  };
}
export type LogReview = ReturnType<typeof inspectLog>;

export async function openPinLog(files: File[]) {
  const problem = 'Select one .snapshot.log or .codes.log and optionally its matching .tsv.';
  requireThat(files.length >= 1 && files.length <= 2, problem);
  const log = files.find((f) => f.name.toLowerCase().endsWith('.log'));
  requireThat(log, problem);
  const parts = /^(.+)\.(codes|snapshot)\.log$/i.exec(log.name);
  requireThat(parts, problem);
  const kind = parts[2].toLowerCase() as FileKind;
  const table = files.find((f) => f !== log);
  requireThat(
    files.length === 1 ||
      table?.name.toLowerCase() === log.name.toLowerCase().replace(/\.log$/, '.tsv'),
    problem,
  );
  async function read(file: File, max: number) {
    requireThat(file.size > 0 && file.size <= max, 'Missing or oversized file.');
    const data = await file.arrayBuffer();
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    const sha256 = globalThis.crypto?.subtle
      ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) =>
          octet(b).toLowerCase(),
        ).join('')
      : null;
    return { text, sha256 };
  }
  const input = await read(log, logLimits[kind]);
  const second = table ? await read(table, kind === 'snapshot' ? snapshotLimit : codesLimit) : null;
  const review = inspectLog(
    kind,
    input.text,
    second?.text,
    files.some((f) => exampleFileName(f.name)),
  );
  return {
    name: log.name,
    raw: input.text,
    review,
    hashes: { log: input.sha256, tsv: second?.sha256 ?? null },
  };
}

export function pinCsv(review: LogReview) {
  const lines = [
    'profile,origin,hardware_verified,review_status,slot,pid_hex,device_result,index,clock_mhz,tick,state,send_pad_level,listen_pad_level,elapsed_us',
  ];
  for (const a of review.attempts) {
    const { samples, rate } = a.pins;
    samples.forEach(({ tick, state }, i) =>
      lines.push(
        [
          review.kind,
          review.origin,
          false,
          review.status,
          a.index,
          a.pid,
          a.report.result,
          i,
          rate,
          tick,
          state,
          state & 1 ? 0 : 1,
          state & 2 ? 1 : 0,
          (tick / rate).toFixed(6),
        ].join(','),
      ),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
