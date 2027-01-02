// Frame exports are a review aid. Never treat them as a verified serial
// session, a discovery or a source of live commands.
import { inspectVpw, type VpwFrame } from './vpw';

const reports = {
  listener: ['good', 'crc', 'long', 'broken'],
  fixture: ['fixture'],
  monitor: ['monitor'],
  example: ['example', 'fixture'],
  scope: ['scope'],
  'scope-example': ['scope'],
  'vpw-file': ['adapter'],
  'elm-serial': ['adapter'],
  'elm-example': ['example'],
  'raw-input': ['manual'],
} as const;
export type Origin = keyof typeof reports;
export interface Archive {
  origin: Origin;
  frames: VpwFrame[];
}

const maxFrames = 150000;
const maxBytes = 128 * 1024 * 1024;
const maxRow = 2048;
const replayNotice = 'Unmatched or mixed exchange · withheld';

export function frameBlob({ origin, frames }: Archive) {
  const metadata = {
    schemaVersion: 1,
    artifactType: 'wraith-vpw-frame-review',
    origin,
    hardwareVerified: false,
    frameCount: frames.length,
  };
  const lines: BlobPart[] = [JSON.stringify(metadata) + '\n'];
  for (let i = 0; i < frames.length; i += 1000) {
    lines.push(
      frames
        .slice(i, i + 1000)
        .map((f) => JSON.stringify(f))
        .join('\n') + '\n',
    );
  }
  return new Blob(lines, { type: 'application/x-ndjson' });
}

function equal(expected: unknown, actual: unknown): boolean {
  if (expected === actual) return true;
  if (
    !expected ||
    typeof expected !== 'object' ||
    !actual ||
    typeof actual !== 'object' ||
    Array.isArray(expected) !== Array.isArray(actual)
  )
    return false;
  const fields = Object.keys(expected);
  return (
    fields.length === Object.keys(actual).length &&
    fields.every(
      (field) =>
        Object.hasOwn(actual, field) &&
        equal(
          (expected as Record<string, unknown>)[field],
          (actual as Record<string, unknown>)[field],
        ),
    )
  );
}

function fromJson(line: string, index: number) {
  try {
    const v: unknown = JSON.parse(line);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new Error('Invalid frame export at line ' + index + '.');
  }
}

function verify(row: Record<string, unknown>, origin: Origin, index: number): VpwFrame {
  const { reported, hex, ms } = row;
  if (
    typeof reported !== 'string' ||
    !(reports[origin] as readonly string[]).includes(reported) ||
    typeof hex !== 'string' ||
    !hex ||
    hex.length > 95 ||
    (ms !== null &&
      (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > Number.MAX_SAFE_INTEGER)) ||
    (origin === 'raw-input' || origin === 'vpw-file') !== (ms === null)
  ) {
    throw new Error('Unexpected frame origin or timing at line ' + index + '.');
  }
  let decoded = inspectVpw(hex, ms, reported as VpwFrame['reported']);
  // A complete-looking line can be from a transaction with a conflicting
  // reply. Preserve that contextual rejection even with a valid checksum.
  if (
    (origin === 'elm-serial' || origin === 'elm-example') &&
    row.kind === 'damaged' &&
    row.detail === replayNotice &&
    ['reply', 'negative'].includes(decoded.kind)
  ) {
    decoded = {
      ms,
      hex: decoded.hex,
      reported: decoded.reported,
      kind: 'damaged',
      expectedCrc: decoded.expectedCrc,
      detail: replayNotice,
    };
  }
  if (!equal(decoded, row))
    throw new Error(
      'Stored fields disagree with the bytes at line ' + index + '. Reopen the original recording.',
    );
  return decoded;
}

// Avoid allocating the entire NDJSON text alongside 150,000 decoded rows.
export async function readFrameBlob(blob: Blob): Promise<Archive> {
  if (!blob.size || blob.size > maxBytes)
    throw new Error('Choose a VPW frame export up to 128 MiB.');
  let origin: Origin | undefined;
  const frames: VpwFrame[] = [];
  let count = 0;
  function row(line: string) {
    if (!line || line.length > maxRow) throw new Error('Missing or oversized VPW frame record.');
    const record = fromJson(line, origin ? frames.length + 2 : 1);
    if (!origin) {
      if (
        record.schemaVersion !== 1 ||
        record.artifactType !== 'wraith-vpw-frame-review' ||
        record.hardwareVerified !== false ||
        Object.keys(record).length !== 5 ||
        typeof record.origin !== 'string' ||
        !Object.hasOwn(reports, record.origin) ||
        typeof record.frameCount !== 'number' ||
        !Number.isInteger(record.frameCount) ||
        record.frameCount < 1 ||
        record.frameCount > maxFrames
      ) {
        throw new Error('Expected a WRAITH VPW frame export. For a measurement log, use Open log.');
      }
      origin = record.origin as Origin;
      count = record.frameCount;
      return;
    }
    if (frames.length >= count) throw new Error('More frames than the header reports.');
    frames.push(verify(record, origin, frames.length + 2));
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let carry = '';
  const size = 256 * 1024;
  for (let offset = 0; offset < blob.size; offset += size) {
    const chunk = await blob.slice(offset, offset + size).arrayBuffer();
    const text = carry + decoder.decode(chunk, { stream: offset + size < blob.size });
    let from = 0;
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', from)) {
      row(text.slice(from, end));
      from = end + 1;
    }
    carry = text.slice(from);
    if (carry.length > maxRow) throw new Error('Oversized VPW frame record.');
  }
  if (carry) row(carry);
  if (!origin || frames.length !== count) throw new Error('Incomplete VPW frame export.');
  return { origin, frames };
}

export function manualFrames(input: string): Archive {
  if (!input.trim() || input.length > 512 * 1024)
    throw new Error('Paste one or more complete hex lines, up to 512 KiB.');
  const lines = input.trim().split(/\r\n|\n|\r/, 5001);
  if (lines.length > 5000) throw new Error('Choose up to 5,000 lines at a time.');
  const frames = lines.map((line, index) => {
    const part = line.trim();
    if (part.length > 200 || !/^(?:[a-fA-F0-9]{2})(?:[ \t]*[a-fA-F0-9]{2}){0,31}$/.test(part))
      throw new Error(
        'Expected 1–32 complete hex bytes on line ' +
          (index + 1) +
          '. Include the header and received checksum. Remove timestamps and prompts.',
      );
    return inspectVpw(part.replace(/[ \t]/g, '').match(/../g)!.join(' '), null, 'manual');
  });
  return { origin: 'raw-input', frames };
}
