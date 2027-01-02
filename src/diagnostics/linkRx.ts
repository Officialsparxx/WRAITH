// Unsolicited bytes from a receiver, never replies to a WRAITH request.
import { inspectVpw, type VpwFrame } from './vpw';

export const rxIdentity = 'ELM327-compatible WRAITH-Link RX';
export const rxFileLimit = 3 * 1024 * 1024;
const monitorLimit = 512 * 1024;
const tailLimit = 8192;

export interface RxChunk {
  elapsedMs: number;
  bytes: number[];
}
export const endReasons = {
  duration: 'Time limit reached',
  cancelled: 'Stopped by operator',
  limit: 'Capture limit reached',
  'receiver-stopped': 'Receiver ended the stream',
  disconnected: 'Connection interrupted',
  'consumer-closed': 'Viewer no longer available',
};
export interface RxCapture {
  schemaVersion: 1;
  artifactType: 'wraith-link-rx';
  seconds: number;
  startedAtUnixMs: number;
  elapsedMs: number;
  reason: keyof typeof endReasons;
  beforeStopBytes: number;
  stopConfirmed: boolean;
  hardwareVerified: false;
  vehicleQueriesSent: 0;
  chunks: RxChunk[];
}
export interface RxReview {
  capture?: RxCapture;
  elapsedMs: number;
  bytes: number;
  invalid: number;
  partial: boolean;
  bufferFull: boolean;
  omitted: number;
  frames: VpwFrame[];
}

const count = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
function checkChunk(row: RxChunk, prior: number, bytes: number) {
  if (
    !row ||
    !count(row.elapsedMs) ||
    row.elapsedMs < prior ||
    !Array.isArray(row.bytes) ||
    row.bytes.length > tailLimit ||
    bytes + row.bytes.length > monitorLimit + tailLimit ||
    row.bytes.some((b) => !count(b, 255))
  )
    throw new Error('Invalid WRAITH-Link RX bytes or timing.');
}

// Serial lines can straddle host reads. Do not merge broken rows, remove
// control characters, scan arbitrary text for a valid substring or invent
// precise bus timestamps. Each row receives its host batch time.
export class RxReader {
  private elapsed = 0;
  private total = 0;
  private frames: VpwFrame[] = [];
  private line = '';
  private invalid = 0;
  private omitted = 0;
  private bufferFull = false;
  private ended = false;
  private afterPrompt = false;

  push(chunk: RxChunk) {
    checkChunk(chunk, this.elapsed, this.total);
    this.elapsed = chunk.elapsedMs;
    this.total += chunk.bytes.length;
    for (const b of chunk.bytes) {
      if (this.afterPrompt) continue;
      if (b === 62) {
        if (!this.ended || this.line) this.invalid++;
        this.afterPrompt = true;
        continue;
      }
      if (b !== 13) {
        // One extra character ensures overlong lines cannot match.
        if (this.line.length < 36) this.line += String.fromCharCode(b);
        continue;
      }
      const line = this.line;
      this.line = '';
      if (this.ended) {
        this.invalid++;
        continue;
      }
      if (line === 'STOPPED' || line === 'BUFFER FULL') {
        this.bufferFull = line === 'BUFFER FULL';
        this.ended = true;
        continue;
      }
      if (!/^(?:[0-9A-F]{2} ){1,11}[0-9A-F]{2}$/.test(line)) {
        this.invalid++;
        continue;
      }
      if (this.frames.length >= 40000) {
        this.omitted++;
        continue;
      }
      this.frames.push(inspectVpw(line, this.elapsed, 'monitor'));
    }
  }
  snapshot(capture?: RxCapture): RxReview {
    return {
      capture,
      elapsedMs: capture?.elapsedMs ?? this.elapsed,
      bytes: this.total,
      frames: this.frames.slice(),
      invalid: this.invalid,
      partial: this.line.length > 0,
      bufferFull: this.bufferFull,
      omitted: this.omitted,
    };
  }
}

export function reviewReceiver(value: unknown): RxReview {
  const c = value as RxCapture;
  if (
    !c ||
    c.schemaVersion !== 1 ||
    c.artifactType !== 'wraith-link-rx' ||
    !count(c.seconds, 60) ||
    !c.seconds ||
    !count(c.startedAtUnixMs, 8640000000000000) ||
    !count(c.elapsedMs) ||
    typeof c.reason !== 'string' ||
    !Object.hasOwn(endReasons, c.reason) ||
    typeof c.stopConfirmed !== 'boolean' ||
    c.hardwareVerified !== false ||
    c.vehicleQueriesSent !== 0 ||
    !count(c.beforeStopBytes, monitorLimit) ||
    !Array.isArray(c.chunks) ||
    c.chunks.length > 1024
  )
    throw new Error('Expected a WRAITH-Link receiver log.');
  const reader = new RxReader();
  const chunks: RxChunk[] = [];
  let total = 0;
  for (const row of c.chunks) {
    reader.push(row);
    if (row.elapsedMs > c.elapsedMs)
      throw new Error('Receiver data is later than the capture end.');
    total += row.bytes.length;
    chunks.push({ elapsedMs: row.elapsedMs, bytes: row.bytes });
  }
  const tail = total - c.beforeStopBytes;
  if (
    tail < 0 ||
    tail > tailLimit ||
    (tail > 0 && tail !== chunks.at(-1)?.bytes.length) ||
    (c.reason === 'duration' && c.elapsedMs < c.seconds * 1000) ||
    (c.reason === 'limit' && c.beforeStopBytes !== monitorLimit)
  )
    throw new Error('Inconsistent receiver stop record.');
  if (c.stopConfirmed) {
    const end = String.fromCharCode(...(chunks.at(-1)?.bytes ?? []));
    const priorByte = chunks
      .slice(0, -1)
      .reverse()
      .find((row) => row.bytes.length)
      ?.bytes.at(-1);
    if (
      ['receiver-stopped', 'disconnected'].includes(c.reason) ||
      !tail ||
      chunks.slice(0, -1).some((row) => row.bytes.includes(62)) ||
      end.slice(0, -1).includes('>') ||
      !(
        end.endsWith('\rSTOPPED\r>') ||
        (end === 'STOPPED\r>' && (priorByte === undefined || priorByte === 13))
      )
    ) {
      throw new Error('Receiver stop confirmation is inconsistent with the bytes.');
    }
  }
  const {
    schemaVersion,
    artifactType,
    seconds,
    startedAtUnixMs,
    elapsedMs,
    reason,
    beforeStopBytes,
    stopConfirmed,
  } = c;
  return reader.snapshot({
    schemaVersion,
    artifactType,
    seconds,
    startedAtUnixMs,
    elapsedMs,
    reason,
    beforeStopBytes,
    stopConfirmed,
    hardwareVerified: false,
    vehicleQueriesSent: 0,
    chunks,
  });
}
