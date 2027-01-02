// Legacy J1850 Mode 03. Exactly one positive fragment and three slots.
// No ISO-TP count byte, no stale count from a different PID 01 operation.
import examples from './synthetic-codes.json' with { type: 'json' };
import { checkTiming, exampleFileName, spaced, tsvRows } from './linkTsv';
import { inspectVpw, dtc } from './vpw';

export const codesHeader =
  'index\ttx_hex\trx_hex\techo_release_us\treply_start_us\tmax_poll_gap_us';
export const codesLimit = 512;
export const codesName = (name: string) => /\.codes\.tsv$/i.test(name);
export const codesSamples = examples;

export function parseCodes(text: string, example = false) {
  const [line] = tsvRows(text, codesHeader, codesLimit, 1, 'Mode 03');
  const [n, tx, rx, end, start, gap, ...rest] = line.split('\t');
  const fail = (why: string): never => {
    throw new Error('Mode 03 · ' + why + '. No codes imported.');
  };
  if (rest.length || n !== '1' || tx !== '686AF103CD' || !/^486B1043[0-9A-F]{14}$/.test(rx))
    fail('wrong index, request, service, length or response source');
  const request = inspectVpw(spaced(tx), null, 'manual');
  const reply = inspectVpw(spaced(rx), null, 'manual');
  if (request.kind !== 'request' || reply.kind !== 'reply' || reply.source !== '10')
    fail('invalid checksum or misplaced padding');
  const times = checkTiming(tx, rx, end, start, gap, fail);
  const bytes = reply.hex
    .split(' ')
    .slice(4, -1)
    .map((b) => parseInt(b, 16));
  const slots = [0, 2, 4].map((i) =>
    bytes[i] || bytes[i + 1] ? dtc(bytes[i], bytes[i + 1]) : null,
  );
  const codes = slots.filter((code): code is string => code !== null);
  if (new Set(codes).size !== codes.length) fail('duplicate code');
  const synthetic = example || Object.values(codesSamples).includes(text);
  return {
    schemaVersion: 1,
    artifactType: 'wraith-codes-fragment',
    hardwareVerified: false,
    origin: synthetic ? 'synthetic' : 'unverified-file',
    modeHex: '03',
    sourceHex: '10',
    completeListVerified: false,
    txHex: request.hex,
    rxHex: reply.hex,
    slots,
    codes,
    ...times,
  };
}
export type CodesReport = ReturnType<typeof parseCodes>;
export async function readCodes(file: File) {
  if (!codesName(file.name) || !file.size || file.size > codesLimit)
    throw new Error('Choose one original .codes.tsv file up to 512 bytes.');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await file.arrayBuffer(),
  );
  return parseCodes(text, exampleFileName(file.name));
}
