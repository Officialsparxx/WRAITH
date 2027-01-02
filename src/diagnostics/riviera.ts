// Read-only channel review. Current-data observations must be positive Mode 01
// frames from the selected source. Never merge a support bit with a reading.
import { inspectVpw, type VpwFrame } from './vpw';
import { channelInfo, explainReading } from './readings';
import { parseDigital } from './digitalTrace';
import { parseLinkProbe } from './linkFixture';
import { manualFrames, readFrameBlob, type Archive } from './frameArchive';
import { parseScope, SCOPE_BYTES } from './linkScope';
import { readPair } from './linkReview';
import { checkTrace, inspectTrace, SERIAL_FILE_LIMIT } from './serialTrace';
import { reviewReceiver, rxFileLimit } from './linkRx';
import { savedVpw } from './vpwDetail';
import { snapshotExampleName } from './linkSnapshot';

export interface EvidencePair {
  base: string;
  inputs: { summary: string; trace: string };
  files: { summary: { bytes: number; sha256: string }; trace: { bytes: number; sha256: string } };
}
export function readEvidence(pair: EvidencePair) {
  const { summary, trace } = pair.inputs;
  const result = parseLinkProbe(summary);
  const edge = parseDigital('PROBE', summary, trace);
  if (
    !result.reply?.supported ||
    !result.reply.source ||
    result.code !== 2 ||
    !edge.requestAgrees ||
    !edge.replyAgrees ||
    edge.disputed ||
    edge.gapUs === null ||
    !edge.later.at(-1)?.crc
  )
    throw new Error('A matching PID 00 result and its complete digital recording are required.');
  const { hex, source, supported } = result.reply;
  return {
    source,
    hex,
    mask: hex.split(' ').slice(5, 9),
    edge,
    result,
    gapUs: edge.gapUs,
    request: edge.send.hex!,
    nextPage: supported.includes(32),
    pids: supported.filter((pid) => pid !== 32),
  };
}
export type Evidence = ReturnType<typeof readEvidence>;

export function channelRows(pids: number[], source: string, frames: VpwFrame[]) {
  const map = new Map(
    pids.map((pid) => [pid, { ...channelInfo(pid), observations: [] as VpwFrame[] }]),
  );
  for (const f of frames) {
    if (
      f.kind !== 'reply' ||
      f.source !== source ||
      f.pid === undefined ||
      !map.has(f.pid) ||
      f.freezeNumber !== undefined ||
      f.supported ||
      f.reported === 'example' ||
      f.reported === 'fixture' ||
      f.reported === 'probe'
    )
      continue;
    // Recheck wire bytes, including CRC, length and sender. Do not replace a
    // transaction-level rejection with an individual frame interpretation.
    const parsed = inspectVpw(f.hex, f.ms, f.reported);
    if (
      parsed.kind !== 'reply' ||
      parsed.source !== source ||
      parsed.pid !== f.pid ||
      parsed.hex.split(' ')[3] !== '41'
    )
      continue;
    map.get(f.pid)!.observations.push(parsed);
  }
  return [...map.values()];
}
export type ChannelRow = ReturnType<typeof channelRows>[number];
export function csvChannels(rows: ChannelRow[], source: string, origin: string) {
  const escape = (s: string | number | null | undefined) =>
    '"' + String(s ?? '').replaceAll('"', '""') + '"';
  const lines = [
    'source_hex,pid_hex,name,format,expected_data_bytes,unit,observation_count,last_value,last_detail,last_frame_hex,recording_origin,hardware_verified',
  ];
  for (const row of rows) {
    const last = row.observations.at(-1);
    lines.push(
      [
        source,
        row.id,
        row.name,
        row.format,
        row.width,
        row.unit,
        row.observations.length,
        last?.reading?.value,
        last ? explainReading(last) : null,
        last?.hex,
        origin,
        'false',
      ]
        .map(escape)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

export interface Additional extends Archive {
  label: string;
  caution: string;
  excluded: boolean;
  synthetic?: boolean;
}
function recording(archive: Archive, label: string, caution = '', excluded = false): Additional {
  const sample =
    archive.origin.includes('example') ||
    archive.origin === 'fixture' ||
    archive.frames.some((f) => ['fixture', 'example'].includes(f.reported));
  return {
    ...archive,
    label,
    caution: sample ? 'Example or detached data. Excluded from channel readings.' : caution,
    excluded: sample || excluded,
  };
}
export function pastedFrames(text: string) {
  return recording(
    manualFrames(text),
    'Pasted bytes · unverified',
    'Manual data has no authenticated source or acquisition timing.',
  );
}
export async function readAdditional(files: File[]): Promise<Additional> {
  const input = await otherFiles(files);
  if (
    files.some((f) => snapshotExampleName(f.name)) ||
    input.origin.includes('example') ||
    input.origin === 'fixture'
  )
    return {
      ...input,
      label: 'Synthetic or detached example · no vehicle evidence',
      excluded: true,
      synthetic: true,
      caution: 'Example recordings stay separate from the Riviera channels.',
    };
  return input;
}
async function otherFiles(files: File[]): Promise<Additional> {
  if (!files.length || files.length > 2)
    throw new Error('Select one recording or a matching listener pair.');
  const f = files[0],
    name = f.name.toLowerCase();
  if (files.length === 2) {
    const { review } = await readPair(files);
    const s = review.summary!;
    const unreliable =
      s.status !== 'stopped' ||
      s.invalidSerial ||
      s.missingTicks ||
      s.drops ||
      s.restMv > 150 ||
      s.ticks < 3;
    return recording(
      { origin: 'listener', frames: review.frames },
      'Passive listener · unverified',
      unreliable
        ? 'Missing closure or recording errors. Only the frame browser is available.'
        : s.ticks + ' heartbeats · ' + s.edges + ' observed edges.',
      !!unreliable,
    );
  }
  if (name.endsWith('.ndjson'))
    return recording(await readFrameBlob(f), 'Frame archive · unverified');
  if (!f.size || f.size > SERIAL_FILE_LIMIT)
    throw new Error('Choose a nonempty recording up to 12 MiB.');
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await f.arrayBuffer(),
  );
  if (name.endsWith('.scope.txt')) {
    if (f.size > SCOPE_BYTES) throw new Error('Scope file exceeds 64 KiB.');
    const scope = parseScope(raw);
    return recording(
      { origin: 'scope', frames: scope.frames },
      'Scope candidates · unverified',
      scope.trigger === null
        ? 'Timeout only. No waveform recorded.'
        : 'Local ADC window. Only complete frame candidates are shown.',
    );
  }
  if (/\.(?:probe|fixture|pulse|session)\.txt$/.test(name))
    throw new Error('Use the dedicated result viewer for this file.');
  if (name.endsWith('.txt')) return pastedFrames(raw);
  if (!name.endsWith('.json'))
    throw new Error('Expected a supported recording or plain VPW hex text.');
  const json = JSON.parse(raw);
  if (json?.artifactType === 'wraith-link-rx') {
    if (f.size > rxFileLimit) throw new Error('RX file exceeds the receiver limit.');
    const r = reviewReceiver(json);
    const incomplete = !!(
      r.partial ||
      r.invalid ||
      r.bufferFull ||
      r.omitted ||
      !r.capture?.stopConfirmed
    );
    return recording(
      { origin: 'monitor', frames: r.frames },
      'Receiver file · unverified',
      incomplete ? 'Incomplete receiver evidence. Only the frame browser is available.' : '',
      incomplete,
    );
  }
  if (json && Array.isArray(json.exchanges)) {
    const trace = checkTrace(json),
      scan = inspectTrace(trace);
    if (trace.preference !== 'j1850-vpw') throw new Error('Use a saved J1850 VPW transcript.');
    const partial = !!(trace.partialTxBytes || trace.truncated || scan.omitted);
    return recording(
      {
        origin: trace.provenance === 'synthetic' ? 'elm-example' : 'elm-serial',
        frames: scan.frames,
      },
      'ELM transcript · unverified',
      partial
        ? 'Partial or truncated transcript. Only the frame browser is available.'
        : 'The adapter’s final protocol status is separate from the frame contents.',
      partial,
    );
  }
  const frames = savedVpw(json);
  if (frames) return recording({ origin: 'vpw-file', frames }, 'VPW report · unverified');
  throw new Error('Choose VPW frames, a listener pair or a WRAITH VPW, ELM, RX or SCOPE record.');
}
