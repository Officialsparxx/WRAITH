// Interpret captured transitions only. The file contains neither an analog
// waveform nor any authoritative proof of a controller's identity.
import { hexText, inspectVpw, octet, vpwCrc } from './vpw';
import type { EdgeSample } from './digitalTrace';

export interface SymbolWidth {
  ticks: number;
  startTick: number;
  active: boolean;
  us: number;
  bit: '0' | '1' | '?' | 'SOF';
  localRange: boolean;
}
export type PinFrame = ReturnType<typeof decodeEdges>;
export type PinEvidence = ReturnType<typeof checkPins>;

export function pinTimes(samples: EdgeSample[], mask: 1 | 2) {
  const times: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    if (((samples[i - 1]?.state ?? 0) ^ samples[i].state) & mask) times.push(samples[i].tick);
  }
  return times;
}

// Start with the first edge. Never scan a damaged pulse train for a
// plausible byte sequence. All thresholds are compared in integer ticks.
export function decodeEdges(times: number[], rate: number) {
  const symbols: SymbolWidth[] = [];
  const data: number[] = [];
  let part = 0,
    good = times.length >= 18 && times.length <= 98 && times.length % 8 === 2;
  for (let i = 0; i + 1 < times.length; i++) {
    const startTick = times[i],
      ticks = times[i + 1] - startTick;
    const active = i % 2 === 0;
    const valid =
      i === 0
        ? ticks > 163 * rate && ticks <= 239 * rate
        : ticks > 34 * rate && ticks <= 163 * rate;
    const short = ticks <= 96 * rate;
    const bit = !valid ? '?' : !i ? 'SOF' : short === active ? '1' : '0';
    const [lo, hi] = !i ? [182, 218] : short ? [49, 79] : [112, 145];
    const localRange = ticks >= lo * rate && ticks <= hi * rate;
    symbols.push({ ticks, startTick, active, us: ticks / rate, bit, localRange });
    if (!valid) good = false;
    if (i) {
      part = (part << 1) | Number(bit === '1');
      if (i % 8 === 0) {
        data.push(part);
        part = 0;
      }
    }
  }
  const hex = good ? hexText(data) : null;
  const expected = good ? octet(vpwCrc(data.slice(0, -1))) : null;
  const crc = good ? expected === octet(data.at(-1)!) : null;
  return { times, symbols, hex, crc, expected };
}

export interface DeviceCounts {
  result: number;
  fired: number;
  seen: number;
  release: number;
  edges: number;
  start: number;
  discarded: number;
  bad: number;
  poll: number;
  response: string;
}
export const stopReason: Record<number, string> = {
  [-1]: 'Activity detected before the request completed',
  [-2]: 'No initial echo detected',
  [-3]: 'Unexpected transition or failed release',
  [-4]: 'Echo width out of range',
  [-5]: 'Polling deadline missed',
  [-6]: 'Timer or SEND check failed',
  [-7]: 'Local echo only',
  [-8]: 'Later activity without a matching reply',
  [-9]: 'Checksum error reported',
  [-10]: 'Incomplete frame at the deadline',
  [-11]: 'One-use or integrity check failed',
  [-12]: 'LISTEN remained high',
};

export function checkPins(
  samples: EdgeSample[],
  rate: number,
  lost: number,
  pid: number | null,
  report: DeviceCounts,
) {
  const tx = pinTimes(samples, 1),
    listen = pinTimes(samples, 2);
  const local = pid === null ? 42 : 50;
  const send = decodeEdges(tx, rate);
  const echo = decodeEdges(listen.slice(0, local), rate);
  const wants = pid === null ? '68 6A F1 03 CD' : '68 6A F1 01 ' + octet(pid) + ' ';
  const requestOK = tx.length === local && !!send.crc && !!send.hex?.startsWith(wants);
  const txOK = requestOK && tx[0] <= 22 * rate && send.symbols.every((s) => s.localRange);
  const echoOK =
    txOK &&
    echo.hex === send.hex &&
    listen[0] <= 25 * rate &&
    echo.symbols.every((s) => s.localRange) &&
    tx.every((t, i) => listen[i] - t >= -2 * rate && listen[i] - t <= 24 * rate);
  const tail = listen.slice(local);
  const reply = decodeEdges(tail, rate);
  const first = tail[0],
    last = tail.at(-1),
    release = listen[local - 1];
  const gapTicks = tail.length ? first - release : null;
  const nominal = send.symbols.reduce(
    (n, s, i) => n + (i === 0 ? 200 : s.ticks <= 96 * rate ? 64 : 128),
    0,
  );
  const windowOK = echoOK && last !== undefined && last + 240 * rate < (nominal + 120000) * rate;
  const separate = gapTicks !== null && gapTicks > 280 * rate && tx.at(-1)! < first;
  const aligned = echoOK && Math.abs(release - report.release * rate) <= 3 * rate;
  const replyAligned = separate && Math.abs(first - report.start * rate) <= 3 * rate;
  const warnings: string[] = [];
  const full = [2, -7, -8, -9, -10, -12].includes(report.result);
  if (lost) warnings.push('The recorder dropped ' + lost + ' edge rows.');
  // A failed run can stop sampling before the final inhibit. Only a
  // positive result claims a complete digital return to idle.
  const finalFlags = samples.at(-1)?.state ?? null;
  if (report.result === 2 && finalFlags)
    warnings.push('The recorded pin states did not return to idle.');
  if (full) {
    if (!txOK) warnings.push('The SEND edges do not establish the expected request.');
    if (!echoOK) warnings.push('The LISTEN echo timing or bytes do not match SEND.');
    if (!aligned) warnings.push('The reported echo release is inconsistent with the pin trace.');
    if (report.fired !== local / 2 || report.seen !== local || tail.length !== report.edges)
      warnings.push('The declared local or later edge counts disagree.');
    if (
      report.release < nominal ||
      report.release > nominal + 22 ||
      report.poll < 1 ||
      report.poll > 24
    )
      warnings.push('Echo timing or polling falls outside the recorder limits.');
    if (
      report.result === -7 &&
      (tail.length || report.edges || report.start || report.bad || report.discarded)
    )
      warnings.push('Later activity contradicts the echo-only result.');
    if ([-8, -9, -10, -12].includes(report.result) && !report.edges)
      warnings.push('The recorded stop reason requires later activity.');
    if (report.result === -9 && !report.bad) warnings.push('The checksum-error count is missing.');
  }
  if (report.result === -2 && listen.length)
    warnings.push('LISTEN activity was recorded despite the no-echo result.');
  if (report.result === 2) {
    if (!replyAligned || !windowOK)
      warnings.push('Reply start, separation or final quiet interval is inconsistent.');
    if (!reply.hex || !reply.crc || reply.hex.replaceAll(' ', '') !== report.response)
      warnings.push('The captured reply does not match the declared bytes and CRC.');
    if (report.discarded || report.bad)
      warnings.push('The recorder reported a discarded or damaged frame.');
  }
  // A complete, separated negative response can explain a stop. Its bytes
  // remain a pin observation only, even if the CRC is valid.
  let observation: string | null = null;
  if (tail.length) {
    if (!echoOK || lost || !separate || !windowOK || !reply.hex)
      observation = 'Later edges cannot establish a separate complete frame.';
    else if (!reply.crc) observation = 'Later bytes fail CRC. Expected ' + reply.expected + '.';
    else {
      const frame = inspectVpw(reply.hex, null, 'manual');
      if (frame.kind === 'negative') {
        const bytes = reply.hex.split(' ');
        observation =
          'Negative response · service 0x' +
          bytes[4] +
          ' · response byte 0x' +
          bytes[5] +
          ' · source 0x' +
          frame.source;
      } else if (frame.kind === 'unknown' || frame.kind === 'damaged') observation = frame.detail;
      else if (frame.source && frame.source !== '10')
        observation = 'Different source 0x' + frame.source + ' · raw frame only';
      else if (report.result !== 2) {
        const raw = reply.hex.split(' ');
        const pairs = [4, 6, 8]
          .map((i) => raw.slice(i, i + 2).join(''))
          .filter((p) => p && p !== '0000');
        if (raw[3] !== (pid === null ? '43' : '41'))
          observation = 'Different response service 0x' + raw[3] + ' · raw frame only';
        else if (pid !== null && raw[4] !== octet(pid))
          observation = 'Different response PID 0x' + raw[4] + ' · raw frame only';
        else if (pid === null && new Set(pairs).size !== pairs.length)
          observation = 'Repeated code slot · raw frame only';
        else observation = 'Later bytes pass CRC. The recorder stopped. No reading accepted.';
      }
    }
  }
  return {
    rate,
    samples,
    lost,
    finalFlags,
    send,
    echo,
    reply,
    txOK,
    echoOK,
    windowOK,
    gapUs: gapTicks !== null && echoOK ? gapTicks / rate : null,
    warnings,
    observation,
  };
}
