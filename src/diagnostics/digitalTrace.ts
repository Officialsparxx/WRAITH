// File-only evidence from WRAITH-Link first-read/trace_review.py.
// The state bits are asserted levels. A SEND assertion is a low pad level.
// No timer-only experiment, reconstructed edge or voltage estimate here.
import { parseLinkFixture, parseLinkProbe, pid00DeadlineUs } from './linkFixture';
import { hexText, pid00Request, vpwCrc } from './vpw';

export const edgeFileLimit = 32768;
export type Profile = 'FIXTURE' | 'PROBE';
export interface EdgeSample {
  tick: number;
  state: number;
}
export interface Interval {
  tick: number;
  ticks: number;
  us: number;
  active: boolean;
  bit: 'SOF' | '0' | '1' | '?';
  nominal: number | null;
  inScreen: boolean | null;
}
export interface DigitalFrame {
  edges: number[];
  intervals: Interval[];
  hex: string | null;
  crc: boolean;
  nominal: boolean;
  worstUs: number | null;
}
export interface DigitalReview {
  profile: Profile;
  rate: number;
  samples: EdgeSample[];
  dropped: number;
  send: DigitalFrame;
  echo: DigitalFrame;
  later: DigitalFrame[];
  laterEdges: number;
  lagUs: number[];
  gapUs: number | null;
  requestAgrees: boolean;
  replyAgrees: boolean;
  disputed: boolean;
  verdict: string;
  warnings: string[];
}
const expected = pid00Request.split(' ').map((v) => parseInt(v, 16));
const unsigned = '(0|[1-9][0-9]{0,8})';

function transitions(samples: EdgeSample[], bit: number) {
  let old = 0;
  const out: number[] = [];
  for (const s of samples) {
    if ((s.state ^ old) & bit) out.push(s.tick);
    old = s.state;
  }
  return out;
}

// Keep all comparisons in native ticks until the final display. The Link
// screen uses different tolerances for outgoing and received intervals.
function frame(edges: number[], rate: number, request: boolean): DigitalFrame {
  const intervals: Interval[] = [];
  const bytes: number[] = [];
  let octet = 0,
    valid = edges.length >= 18 && edges.length <= 98 && edges.length % 8 === 2;
  for (let i = 0; i < edges.length - 1; i++) {
    const tick = edges[i],
      ticks = edges[i + 1] - tick;
    const active = i % 2 === 0;
    const widthOk =
      i === 0
        ? ticks > 163 * rate && ticks <= 239 * rate
        : ticks > 34 * rate && ticks <= 163 * rate;
    const one = ticks <= 96 * rate === active;
    const bit = !widthOk ? '?' : i === 0 ? 'SOF' : one ? '1' : '0';
    if (!widthOk) valid = false;
    if (i > 0) {
      octet = (octet << 1) | Number(one);
      if (i % 8 === 0) {
        bytes.push(octet);
        octet = 0;
      }
    }
    let nominal: number | null = null;
    if (request && i <= 48) {
      const b = i - 1;
      nominal = i === 0 ? 200 : !!(expected[b >> 3] & (128 >> (b % 8))) === active ? 64 : 128;
    }
    const [lo, hi] = nominal === 200 ? [182, 218] : nominal === 128 ? [112, 145] : [49, 79];
    intervals.push({
      tick,
      ticks,
      us: ticks / rate,
      active,
      bit,
      nominal,
      inScreen: nominal === null ? null : ticks >= lo * rate && ticks <= hi * rate,
    });
  }
  const hex = valid ? hexText(bytes) : null;
  const crc = valid && vpwCrc(bytes.slice(0, -1)) === bytes.at(-1);
  const nominal =
    request &&
    edges.length === 50 &&
    crc &&
    hex === pid00Request &&
    intervals.every((row) => row.inScreen);
  const errors = intervals.flatMap((row) =>
    row.nominal === null ? [] : [Math.abs(row.us - row.nominal)],
  );
  return {
    edges,
    intervals,
    hex,
    crc,
    nominal,
    worstUs: errors.length ? Math.max(...errors) : null,
  };
}

function splitLater(edges: number[], rate: number) {
  const groups: number[][] = [];
  for (let i = 0; i < edges.length; i++) {
    // Only a low interval can separate records. Never search for a
    // convenient substring inside one continuous train of transitions.
    if (!i || (i % 2 === 0 && edges[i] - edges[i - 1] > 239 * rate)) groups.push([]);
    groups.at(-1)!.push(edges[i]);
  }
  return groups.map((group) => frame(group, rate, false));
}
function canonical(text: string) {
  return text.replaceAll('\r\n', '\n').replace(/\n$/, '');
}
export function parseDigital(profile: Profile, result: string, raw: string): DigitalReview {
  if (
    !['FIXTURE', 'PROBE'].includes(profile) ||
    !raw ||
    raw.length > edgeFileLimit ||
    /[^\x20-\x7e\r\n]/.test(raw)
  )
    throw new Error('Choose a small digital FIXTURE or PROBE trace.');
  const rows = canonical(raw).split('\n');
  if (
    rows.length < 5 ||
    rows.length > 773 ||
    rows.some((r) => !r.length || r.length > 192 || r.includes('\r'))
  )
    throw new Error('Truncated or malformed digital trace.');
  const report = profile === 'FIXTURE' ? parseLinkFixture(result) : parseLinkProbe(result);
  if (rows[0] + '\n' + rows[2] !== canonical(report.raw))
    throw new Error(
      'Trace and result have different READY or RESULT lines. Keep each recording separate.',
    );
  const tag = rows[0].split(' ')[3];
  const setup = new RegExp(
    '^' + profile + ' CHECK 1 ' + tag + ' [0-9A-F]{8} ' + unsigned + '$',
  ).exec(rows[1]);
  const header = new RegExp(
    '^' + profile + ' TRACE 1 ' + tag + ' ' + unsigned + ' ' + unsigned + ' ' + unsigned + '$',
  ).exec(rows[3]);
  if (
    !setup ||
    Number(setup[1]) > 150 ||
    !header ||
    rows.at(-1) !== profile + ' END 1 ' + tag + ' 1'
  )
    throw new Error('Trace check, session ID or final inhibit record is inconsistent.');
  const [rate, n, dropped] = header.slice(1).map(Number);
  if (
    ![80, 160, 240].includes(rate) ||
    n > 768 ||
    rows.length !== n + 5 ||
    (dropped > 0 && n !== 768)
  )
    throw new Error('Invalid trace clock, count or overflow.');
  const samples: EdgeSample[] = [];
  let prior = -1,
    flags = 0;
  for (let i = 0; i < n; i++) {
    const m = new RegExp('^E ' + i + ' ' + unsigned + ' ([0-3])$').exec(rows[i + 4]);
    if (!m) throw new Error('Malformed digital edge or unsupported timer state.');
    const tick = Number(m[1]),
      state = Number(m[2]);
    if (tick <= prior || tick >= 130000 * rate || state === flags)
      throw new Error('Invalid edge order, time or state.');
    samples.push({ tick, state });
    prior = tick;
    flags = state;
  }
  const tx = transitions(samples, 1),
    rx = transitions(samples, 2);
  const send = frame(tx, rate, true),
    echo = frame(rx.slice(0, 50), rate, true);
  const tail = rx.slice(50);
  const later = splitLater(tail, rate);
  const lagUs = tx.slice(0, Math.min(50, rx.length)).map((t, i) => (rx[i] - t) / rate);
  const warnings: string[] = [];
  const complete = [2, -7, -8, -9, -10, -12].includes(report.code);
  if (dropped)
    warnings.push('Transition storage overflowed. No complete decode can be established.');
  if (complete) {
    if (tx[0] > 22 * rate || rx[0] > 25 * rate)
      warnings.push('The first SEND or LISTEN edge is too late relative to the request start.');
    if (!send.nominal)
      warnings.push('SEND differs from the expected request, checksum or interval limits.');
    if (!echo.nominal)
      warnings.push('LISTEN does not contain a complete local request within the interval limits.');
    if (lagUs.some((v) => v < -2 || v > 24))
      warnings.push('Local SEND and LISTEN transitions are too far apart.');
    if (rx.length < 50 || Math.abs(rx[49] - report.lastEchoUs * rate) > 3 * rate)
      warnings.push('Last local edge disagrees with the reported release.');
    if (rx.length !== 50 + report.rxEdges)
      warnings.push('The number of later transitions differs from the result.');
  }
  const requestAgrees = complete && !warnings.length;
  const last = later.at(-1);
  const start = last?.edges[0];
  const priorIdle = rx[rx.length - (last?.edges.length ?? 0) - 1];
  const gapUs = start !== undefined && priorIdle !== undefined ? (start - priorIdle) / rate : null;
  if (gapUs !== null && gapUs <= 280)
    warnings.push('The later activity starts too early for an independent response.');
  if (last?.hex && !last.crc)
    warnings.push('The later bytes fail CRC. They are withheld from the supported PID list.');
  // The receiver first checks for its deadline, then checks for 240 µs
  // of idle following the final edge. An actual measured frame can take
  // longer than the shortest possible frame allowed by the result alone.
  const fits = !!last && last.edges.at(-1)! < (pid00DeadlineUs - 240) * rate;
  if (report.reply && last && !fits)
    warnings.push(
      'The final frame and required end interval cannot fit before the receive deadline.',
    );
  const replyAgrees =
    !!report.reply &&
    requestAgrees &&
    fits &&
    !!last?.crc &&
    last.hex === report.reply.hex &&
    last.edges.length === 82 &&
    start !== undefined &&
    Math.abs(start - report.startUs * rate) <= 3 * rate &&
    gapUs !== null &&
    gapUs > 280;
  if (report.reply && !replyAgrees)
    warnings.push('The edge trace does not corroborate the reply claimed in the two-line result.');
  const verdict = replyAgrees
    ? 'Request and captured response agree with the digital trace'
    : report.reply
      ? 'Response unconfirmed by the trace'
      : requestAgrees
        ? tail.length
          ? 'Local request decoded · later activity unconfirmed'
          : 'Local request decoded · no later edges'
        : complete
          ? 'Local request unconfirmed by the trace'
          : 'No complete request established';
  return {
    profile,
    rate,
    samples,
    dropped,
    send,
    echo,
    later,
    laterEdges: tail.length,
    lagUs,
    gapUs,
    requestAgrees,
    replyAgrees,
    disputed: !!dropped || (complete && !requestAgrees) || (!!report.reply && !replyAgrees),
    verdict,
    warnings,
  };
}

export async function readDigital(profile: Profile, result: string, file: File) {
  if (
    !file.name.toLowerCase().endsWith('.' + profile.toLowerCase() + '.log') ||
    !file.size ||
    file.size > edgeFileLimit
  )
    throw new Error(
      'Choose the matching .' +
        profile.toLowerCase() +
        '.log file, up to 32 KiB. Timer files are excluded.',
    );
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await file.arrayBuffer(),
  );
  return parseDigital(profile, result, raw);
}

export function digitalCsv(review: DigitalReview) {
  const rows = [
    'record_type,hardware_verified,index,clock_mhz,tick,elapsed_us,send_pad_level,listen_pad_level',
  ];
  review.samples.forEach(({ tick, state }, i) => {
    rows.push(
      [
        review.profile,
        false,
        i,
        review.rate,
        tick,
        (tick / review.rate).toFixed(6),
        state & 1 ? 0 : 1,
        state & 2 ? 1 : 0,
      ].join(','),
    );
  });
  return rows.join('\n') + '\n';
}
