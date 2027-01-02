import { parseLinkFixture, parseLinkProbe, type LinkFixture, FIXTURE_LIMIT } from './linkFixture';
import { example } from './linkReview';
import {
  checkTrace,
  inspectTrace,
  serialOutcomes,
  traceExample,
  visibleBytes,
  SERIAL_FILE_LIMIT,
} from './serialTrace';
import { savedVpw } from './vpwDetail';
import type { VpwFrame } from './vpw';

export const cases = {
  probe: 'PROBE · matching captured reply',
  match: 'Fixture · valid response',
  noEcho: 'Fixture · no electrical echo',
  echo: 'Fixture · echo only',
  crc: 'Fixture · invalid CRC',
  busy: 'Fixture · busy input',
  incomplete: 'Fixture · incomplete',
  matching: 'ELM · matching reply',
  silent: 'ELM · no serial response',
  textEcho: 'ELM · text echo only',
  damaged: 'ELM · damaged reply',
  noData: 'ELM · NO DATA',
};

export interface FirstContact {
  kind: 'fixture' | 'probe' | 'serial' | 'result';
  heading: string;
  explanation: string;
  raw: string;
  timing?: string;
  fixture?: LinkFixture;
  frames: VpwFrame[];
  example?: boolean;
}
export function singleFixture(
  text: string,
  profile: 'FIXTURE' | 'PROBE' = 'FIXTURE',
): FirstContact {
  const probe = profile === 'PROBE';
  const kind = probe ? 'probe' : 'fixture';
  if (
    text.length > FIXTURE_LIMIT ||
    !text.startsWith(profile + ' ') ||
    /[^\r\n\x20-\x7e]/.test(text)
  )
    throw new Error('Expected a ' + profile + ' v1 record matching the file type.');
  try {
    const f = probe ? parseLinkProbe(text) : parseLinkFixture(text);
    const heading =
      f.code === 2
        ? probe
          ? 'Matching captured PID 00 reply'
          : 'Valid PID 00 frame on isolated fixture'
        : f.code === -2
          ? 'No electrical echo'
          : f.code === -7
            ? 'Electrical echo only'
            : f.code === -9
              ? 'Invalid response · CRC error'
              : f.code === -10
                ? 'Incomplete response'
                : f.code === -8
                  ? 'Later activity · no matching reply'
                  : f.outcome;
    const explanation =
      f.code === 2
        ? probe
          ? 'A separate frame passed timing and data checks. Source 0x10 alone cannot identify the PCM or establish electrical safety.'
          : 'A separate frame passed timing, source, payload and checksum checks. This isolated result cannot establish a vehicle connection.'
        : f.code === -2
          ? 'The recording shows no initial transition. There is no evidence of delivery at the connector.'
          : f.code === -7
            ? 'The input followed the local output. There were no later input transitions.'
            : f.code === -9
              ? 'The receiver counted a bad checksum. The record contains no accepted frame.'
              : f.code === -1
                ? 'Input activity preceded the test. No request was issued.'
                : 'No accepted PID 00 reply. Preserve the original file.';
    return { kind, heading, explanation, raw: f.raw, fixture: f, frames: f.reply ? [f.reply] : [] };
  } catch (e) {
    return {
      kind,
      heading: 'Invalid or incomplete ' + profile + ' record',
      explanation: e instanceof Error ? e.message : 'No trustworthy terminal result.',
      raw: text,
      frames: [],
    };
  }
}

export function singleJson(input: unknown): FirstContact {
  const wrapper = input as { protocolVersion?: number; ok?: boolean; result?: unknown };
  const value = (
    wrapper?.protocolVersion === 1 && wrapper.ok === true ? wrapper.result : input
  ) as Record<string, unknown>;
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Select one saved VPW check or a single-query ELM transcript.');
  if ('exchanges' in value) {
    const trace = checkTrace(value);
    const data = trace.exchanges.filter((x) => x.response !== null);
    if (trace.preference !== 'j1850-vpw' || data.length !== 1 || data[0].command !== '0100')
      throw new Error(
        'Expected exactly one diagnostic command, 01 00 on forced VPW. Review other files in the ELM transcript panel.',
      );
    const tx = data[0];
    const scan = inspectTrace(trace);
    const outcome = scan.labels[trace.exchanges.indexOf(tx)];
    const cut = trace.truncated || trace.partialTxBytes > 0;
    const matched =
      outcome === 'matching' &&
      !cut &&
      scan.frames.length > 0 &&
      scan.frames.every((f) => f.kind === 'reply' && f.pid === 0 && f.supported && f.source);
    const title = matched
      ? 'Matching PID 00 bytes'
      : cut
        ? 'Incomplete serial recording'
        : serialOutcomes[outcome];
    const timing =
      'TX at ' +
      tx.elapsedMs +
      ' ms · ' +
      (tx.lastByteMs === null
        ? 'No RX timestamp'
        : 'last RX at ' +
          tx.lastByteMs +
          ' ms · ' +
          (tx.lastByteMs - tx.elapsedMs) +
          ' ms elapsed');
    return {
      kind: 'serial',
      heading: title,
      timing,
      frames: matched ? scan.frames : [],
      explanation:
        'Serial receipt time only. This file cannot establish an electrical echo or confirm the adapter protocol. Verify the separate operation result.',
      raw: trace.exchanges
        .map(
          (r) =>
            r.command +
            '\\r  →  ' +
            (r.response === null
              ? '[' + r.receivedBytes + ' setup bytes omitted]'
              : r.response.length
                ? visibleBytes(r.response)
                : '[no serial response]'),
        )
        .join('\n'),
      example: trace.provenance === 'synthetic',
    };
  }
  const v = savedVpw(value);
  if (
    !v?.length ||
    !Array.isArray(value.replies) ||
    value.request !== undefined ||
    !Number.isSafeInteger(value.latencyMs) ||
    (value.latencyMs as number) < 0 ||
    v.some((f) => f.pid !== 0 || f.kind !== 'reply' || !f.supported || !f.source)
  )
    throw new Error(
      'Expected a saved one-request VPW check with its response time and source frames.',
    );
  return {
    kind: 'result',
    heading: 'Valid PID 00 response data',
    explanation:
      'Saved operation result. Raw responses are rechecked here. Controller identity and the origin of the file remain unverified.',
    timing: 'Reported request latency · ' + value.latencyMs + ' ms',
    raw: v.map((f) => f.hex).join('\n'),
    frames: v,
  };
}
export async function readFirstContact(file: File) {
  if (!file.size || file.size > SERIAL_FILE_LIMIT)
    throw new Error('Choose a one-query result up to 12 MiB.');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await file.arrayBuffer(),
  );
  const name = file.name.toLowerCase();
  if (name.endsWith('.probe.txt')) return singleFixture(text, 'PROBE');
  if (name.endsWith('.fixture.txt') || text.startsWith('FIXTURE ')) return singleFixture(text);
  if (text.startsWith('PROBE ')) throw new Error('Use the original .probe.txt file.');
  try {
    return singleJson(JSON.parse(text));
  } catch (e) {
    if (e instanceof SyntaxError)
      throw new Error('Invalid JSON. Use a FIXTURE record or a WRAITH VPW check.');
    throw e;
  }
}
export function contactExample(id: keyof typeof cases): FirstContact {
  if (id === 'probe')
    return {
      ...singleFixture(example('match').fixture!.raw.replaceAll('FIXTURE', 'PROBE'), 'PROBE'),
      example: true,
    };
  if (id === 'incomplete')
    return {
      ...singleFixture('FIXTURE READY 1 1234ABCD 0\nFIXTURE STOP preflight\n'),
      example: true,
    };
  if (id === 'match' || id === 'noEcho' || id === 'echo' || id === 'crc' || id === 'busy')
    return { ...singleFixture(example(id).fixture!.raw), example: true };
  return singleJson(traceExample(id === 'textEcho' ? 'echo' : id));
}
