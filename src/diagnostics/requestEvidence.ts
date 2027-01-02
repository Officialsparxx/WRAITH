// Inspect original first-read files only, including failed or partial attempts.
// Never synthesize a summary from a trace or upgrade an early stop to a reply.
import { parseDigital, type Profile, edgeFileLimit } from './digitalTrace';
import { parseLinkFixture, parseLinkProbe, FIXTURE_LIMIT } from './linkFixture';
import { pid00Request, octet } from './vpw';

export { edgeFileLimit, FIXTURE_LIMIT };
export const requestFile = /^([^\\/\x00-\x1f]{1,240})\.(probe|fixture)\.(log|txt)$/;
export function requestEvidence(profile: Profile, summary?: string, trace?: string) {
  if (profile !== 'PROBE' && profile !== 'FIXTURE')
    throw new Error('Use an original PROBE or FIXTURE file.');
  const common = {
    schemaVersion: 1,
    artifactType: 'wraith-one-request-evidence',
    hardwareVerified: false,
    origin: profile === 'FIXTURE' ? 'detached experiment' : 'one-request file of unverified origin',
    profile,
    expectedLocalFrame: pid00Request,
    vehicleDelivery: 'unknown',
    controllerIdentity: 'unknown',
  };
  const partial = (status: string, detail: string) => ({
    ...common,
    status,
    detail,
    localFrameConfirmed: false,
    separateFrameConfirmed: false,
    reply: null,
    note: 'Keep the originals. An incomplete record cannot rule out transmission.',
  });
  if (summary === undefined) {
    if (trace === undefined || !trace.length) return partial('empty', 'No saved outcome.');
    if (trace.length > edgeFileLimit || /[^\x20-\x7E\r\n]/.test(trace))
      return partial('invalid', 'Unreadable digital log.');
    const lines = trace.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
    const pattern = new RegExp('^' + profile + ' READY 1 ([0-9A-F]{8}) (0|[1-9][0-9]{0,2})$');
    const first = pattern.exec(lines[0]);
    if (
      !first ||
      Number(first[2]) > 150 ||
      lines.length > 773 ||
      lines.some(
        (s) =>
          !s ||
          s.length > 192 ||
          s.includes('\r') ||
          (!s.startsWith(profile + ' ') && !s.startsWith('E ')),
      )
    )
      return partial('invalid', 'Missing matching startup record or mixed profiles.');
    if (lines.length === 1)
      return partial('startup-only', 'Startup was recorded. No request outcome is present.');
    if (lines.at(-1)!.startsWith(profile + ' STOP '))
      return partial('stop-record', 'The log ends in a stop without a complete published result.');
    if (
      lines.length === 2 &&
      new RegExp('^' + profile + ' CHECK 1 ' + first[1] + ' [0-9A-F]{8} (0|[1-9][0-9]{0,2})$').test(
        lines[1],
      )
    )
      return partial(
        'check-only',
        'Startup and a check line are present. No request result was saved.',
      );
    return partial('trace-only', 'No matching published two-line result. No reply accepted.');
  }
  if (!summary || summary.length > FIXTURE_LIMIT)
    return partial('invalid', 'Empty or oversized result.');
  const parse = profile === 'PROBE' ? parseLinkProbe : parseLinkFixture;
  let report: ReturnType<typeof parse>;
  try {
    report = parse(summary);
  } catch {
    return partial('invalid', 'Unverified result. Check its type, session, counters and data.');
  }
  const result = {
    code: report.code,
    outcome: report.outcome,
    pulseStarts: report.pulses,
    echoTransitions: report.echoEdges,
    laterTransitions: report.rxEdges,
    releaseUs: report.lastEchoUs || null,
    responseStartUs: report.startUs || null,
    discarded: report.discarded,
    badCrc: report.badCrc,
  };
  if (trace === undefined)
    return { ...partial('summary-only', 'The counters have no paired digital log.'), result };
  let edge: ReturnType<typeof parseDigital>;
  try {
    edge = parseDigital(profile, summary, trace);
  } catch {
    return {
      ...partial('invalid-pair', 'Trace type, content or session could not be verified.'),
      result,
    };
  }
  const conflict =
    edge.disputed || (report.code === -1 && (edge.send.edges.length > 0 || report.pulses > 0));
  const local = edge.requestAgrees && !conflict;
  const separate = local && edge.replyAgrees;
  const reply = separate ? report.reply : undefined;
  const status = conflict
    ? 'conflict'
    : separate
      ? 'matching-digital-frame'
      : local
        ? report.code === -7
          ? 'echo-only'
          : 'other-activity'
        : report.code === -1
          ? 'stopped-before-request'
          : report.code === -2
            ? 'no-echo'
            : 'incomplete-local-frame';
  return {
    ...common,
    status,
    result,
    detail: conflict ? 'The summary and digital observations disagree.' : edge.verdict,
    localFrameConfirmed: local,
    separateFrameConfirmed: separate,
    reply: reply
      ? {
          hex: reply.hex,
          source: reply.source,
          mask: reply.hex.split(' ').slice(5, 9).join(' '),
          advertisedPidsHex: reply.supported!.map(octet),
        }
      : null,
    trace: {
      clockMHz: edge.rate,
      recordedTransitions: edge.samples.length,
      dropped: edge.dropped,
      send: edge.send.hex,
      listen: edge.echo.hex,
      later: edge.later.map((group, i) => ({
        firstTick: group.edges[0],
        edges: group.edges.length,
        hex: group.hex,
        crc: group.hex ? group.crc : null,
        matched: separate && i === edge.later.length - 1,
      })),
      gapBeforeLastUs: edge.gapUs,
      warnings: edge.warnings,
    },
    note:
      profile === 'FIXTURE'
        ? 'Detached only. No vehicle inference.'
        : 'These files describe local digital evidence only. They cannot establish plug voltage, vehicle delivery or a controller identity.',
  };
}
