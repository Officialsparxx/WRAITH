import { inspectVpw, type VpwFrame } from './vpw';

// Output-only contract shared with WRAITH-Link/vpw-revc/pid00-fixture/records.py.
// Never connect to the fixture, synthesize observed pulses or infer an ECU identity.
const outcomes: Record<number, string> = {
  2: 'Matching PID 00 reply on isolated fixture',
  '-1': 'Activity before transmission',
  '-2': 'No initial electrical echo',
  '-3': 'Unexpected transition or failed release',
  '-4': 'Echo width outside limits',
  '-5': 'Missed polling deadline',
  '-6': 'Timer or SEND check failed',
  '-7': 'Local echo only · no later transitions',
  '-8': 'Later activity without a matching reply',
  '-9': 'Checksum error without a matching reply',
  '-10': 'Incomplete frame at deadline',
  '-11': 'One-shot or request check failed',
  '-12': 'Receive input held high',
};

export interface LinkFixture {
  raw: string;
  code: number;
  outcome: string;
  startupMv: number;
  pulses: number;
  echoEdges: number;
  lastEchoUs: number;
  rxEdges: number;
  startUs: number;
  discarded: number;
  badCrc: number;
  maxGapUs: number;
  reply?: VpwFrame;
}

export const FIXTURE_LIMIT = 512;
export const pid00DeadlineUs = 124744;
const minGap = 281;
const field = ' (0|[1-9][0-9]{0,5})';
const result = new RegExp(
  '^RESULT 1 ([0-9A-F]{8}) (2|-[1-9]|-1[0-2])' + field.repeat(8) + ' (-|[0-9A-F]{20})$',
);

function shortestReply(hex: string) {
  let duration = 164 + 240;
  for (const byte of hex.split(' ')) {
    const value = parseInt(byte, 16);
    for (let bit = 7; bit >= 0; bit--) {
      const short = Boolean(value & (1 << bit)) === (bit % 2 === 0);
      duration += short ? 35 : 97;
    }
  }
  return duration;
}

export function parseLinkFixture(text: string): LinkFixture {
  return parseAttempt(text, 'FIXTURE');
}
export function parseLinkProbe(text: string): LinkFixture {
  return parseAttempt(text, 'PROBE');
}

function parseAttempt(text: string, profile: 'FIXTURE' | 'PROBE'): LinkFixture {
  if (text.length > FIXTURE_LIMIT || /[^\x0a\x0d\x20-\x7e]/.test(text)) {
    throw new Error('Expected a one-request text record of at most 512 bytes.');
  }
  const rows = text.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
  const prefix = profile + ' ';
  if (rows.length !== 2 || rows.some((row) => !row.startsWith(prefix) || row.includes('\r')))
    throw new Error('Expected exactly two lines with the same ' + profile + ' prefix.');
  const ready = /^READY 1 ([0-9A-F]{8}) (0|[1-9][0-9]{0,2})$/.exec(rows[0].slice(prefix.length));
  const terminal = result.exec(rows[1].slice(prefix.length));
  if (
    rows.length !== 2 ||
    !ready ||
    Number(ready[2]) > 150 ||
    !terminal ||
    terminal[1] !== ready[1]
  ) {
    throw new Error('Incomplete or mismatched record. Expected one READY and its matching RESULT.');
  }
  const [code, pulses, echoEdges, lastEchoUs, rxEdges, startUs, discarded, badCrc, maxGapUs] =
    terminal.slice(2, 11).map(Number);
  const field = terminal[11];
  if (
    pulses > 25 ||
    echoEdges > 2 * pulses ||
    lastEchoUs > 4766 ||
    rxEdges > pid00DeadlineUs ||
    startUs >= pid00DeadlineUs ||
    badCrc > discarded ||
    discarded > rxEdges ||
    (!echoEdges && lastEchoUs) ||
    (startUs && !rxEdges)
  ) {
    throw new Error('Inconsistent attempt counters.');
  }
  if (
    [2, -7, -8, -9, -10, -12].includes(code) &&
    (pulses !== 25 || echoEdges !== 50 || lastEchoUs < 4744 || maxGapUs < 1 || maxGapUs > 24)
  ) {
    throw new Error('Missing a complete, timely echo and release.');
  }
  const record: LinkFixture = {
    raw: text,
    code,
    outcome: profile === 'PROBE' && code === 2 ? 'Matching captured PID 00 reply' : outcomes[code],
    startupMv: Number(ready[2]),
    pulses,
    echoEdges,
    lastEchoUs,
    rxEdges,
    startUs,
    discarded,
    badCrc,
    maxGapUs,
  };
  if (code !== 2) {
    if (
      field !== '-' ||
      (code === -7 && (rxEdges || startUs || discarded || badCrc)) ||
      ([-8, -9, -10, -12].includes(code) && !rxEdges) ||
      (code === -9 && !badCrc)
    ) {
      throw new Error('Failure record disagrees with the recorded activity.');
    }
    return record;
  }
  if (!field.startsWith('486B104100') || rxEdges < 82 || startUs < lastEchoUs + minGap) {
    throw new Error('Expected a separate PID 00 response with its own timing, header and source.');
  }
  const hex = field.match(/../g)!.join(' ');
  if (startUs + shortestReply(hex) >= pid00DeadlineUs)
    throw new Error('Reply cannot fit within the capture window.');
  const reply = inspectVpw(hex, startUs / 1000, profile === 'PROBE' ? 'probe' : 'fixture');
  if (reply.kind !== 'reply' || !reply.supported) throw new Error('PID 00 reply checksum failed.');
  return { ...record, reply };
}
