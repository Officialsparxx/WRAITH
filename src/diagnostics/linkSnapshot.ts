// Distinct from PROBE, passive listener and ELM formats. WRAITH never opens a
// serial device here. Each row is one complete pair with its own clock origin.
import { checkTiming, exampleFileName, spaced, tsvRows } from './linkTsv';
import examples from './synthetic-snapshots.json' with { type: 'json' };
import { inspectVpw, octet, type VpwFrame } from './vpw';

export const snapshotHeader =
  'index\tpid\ttx_hex\trx_hex\techo_release_us\treply_start_us\tmax_poll_gap_us';
export const snapshotOrder = [
  0x0c, 0x05, 0x11, 0x0b, 0x0f, 0x10, 0x04, 0x0d, 0x0e, 0x06, 0x07, 0x03, 0x13, 0x14, 0x15, 0x1c,
  0x01,
] as const;
export const snapshotLimit = 4096;
export interface SnapshotRow {
  index: number;
  pid: number;
  request: VpwFrame;
  reply: VpwFrame;
  releaseUs: number;
  startUs: number;
  gapUs: number;
  maxPollGapUs: number;
}
export interface Snapshot {
  rows: SnapshotRow[];
  complete: boolean;
  remaining: number[];
  synthetic: boolean;
}
export const snapshotSamples = examples;
export const snapshotExampleName = exampleFileName;
export const snapshotName = (name: string) => /\.snapshot\.tsv$/i.test(name);
export function parseSnapshot(text: string, example = false): Snapshot {
  const lines = tsvRows(text, snapshotHeader, snapshotLimit, snapshotOrder.length, 'snapshot');
  const rows = lines.map((line, i) => {
    const [n, id, tx, rx, end, start, gap, ...rest] = line.split('\t');
    const pid = snapshotOrder[i];
    const fail = (why: string): never => {
      throw new Error('Snapshot row ' + (i + 1) + ' · ' + why + '. No readings imported.');
    };
    if (rest.length || n !== String(i + 1) || id !== octet(pid))
      fail('unexpected index or PID order');
    if (
      !/^686AF101[0-9A-F]{4}$/.test(tx) ||
      tx.slice(8, 10) !== id ||
      !/^486B1041[0-9A-F]{6,12}$/.test(rx) ||
      rx.length % 2 ||
      rx.slice(8, 10) !== id
    )
      fail('wrong frame size, source, service or PID');
    const request = inspectVpw(spaced(tx), null, 'manual');
    const reply = inspectVpw(spaced(rx), null, 'manual');
    if (
      request.kind !== 'request' ||
      reply.kind !== 'reply' ||
      reply.pid !== pid ||
      reply.source !== '10' ||
      reply.freezeNumber !== undefined
    )
      fail('checksum or payload length failed');
    return { index: i + 1, pid, request, reply, ...checkTiming(tx, rx, end, start, gap, fail) };
  });
  // Keep a built-in rehearsal visibly synthetic even if someone renames
  // the file or saves only a complete prefix of its rows. Other files can
  // never acquire a verified origin from their contents or filename.
  const synthetic =
    example || Object.values(snapshotSamples).some((sample) => sample.startsWith(text));
  return {
    rows,
    complete: rows.length === snapshotOrder.length,
    remaining: snapshotOrder.slice(rows.length),
    synthetic,
  };
}
export async function readSnapshot(file: File) {
  if (!snapshotName(file.name) || file.size > snapshotLimit || !file.size)
    throw new Error('Choose an original .snapshot.tsv file.');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await file.arrayBuffer(),
  );
  return parseSnapshot(text, snapshotExampleName(file.name));
}
