// File checks shared by the Link TSV readers. This module has no transport.
export const exampleFileName = (name: string) =>
  /synthetic|example|fixture|demo|simulated|rehearsal|mock|practice/i.test(name);
const uint = /^(?:0|[1-9][0-9]{0,5})$/;
export const spaced = (hex: string) => hex.match(/../g)!.join(' ');

// Intervals are MSB first and begin with a passive symbol. Work from the
// recorded bytes, including CRC. No transmitted frames are built in this code.
function duration(hex: string, minimum = false) {
  let t = minimum ? 164 : 200;
  for (const s of hex.match(/../g)!) {
    const x = parseInt(s, 16);
    for (let b = 7; b >= 0; b--) {
      const short = Boolean(x & (1 << b)) === (b % 2 === 0);
      t += minimum ? (short ? 35 : 97) : short ? 64 : 128;
    }
  }
  return t;
}
export function checkTiming(
  tx: string,
  rx: string,
  end: string,
  start: string,
  gap: string,
  fail: (s: string) => never,
) {
  if (![end, start, gap].every((s) => uint.test(s))) fail('invalid time field');
  const releaseUs = Number(end),
    startUs = Number(start),
    maxPollGapUs = Number(gap);
  const nominal = duration(tx);
  if (
    releaseUs < nominal ||
    releaseUs > nominal + 22 ||
    startUs - releaseUs < 281 ||
    startUs + duration(rx, true) + 240 >= nominal + 120000 ||
    maxPollGapUs < 1 ||
    maxPollGapUs > 24
  )
    fail('inconsistent release, response or polling time');
  return { releaseUs, startUs, gapUs: startUs - releaseUs, maxPollGapUs };
}

export function tsvRows(
  text: string,
  header: string,
  limit: number,
  maximum: number,
  kind: string,
) {
  if (!text || text.length > limit || /[^\x09\x0a\x20-\x7e]/.test(text) || !text.endsWith('\n'))
    throw new Error(
      'Choose the original LF-terminated ASCII ' +
        kind +
        ' file, up to ' +
        limit +
        ' bytes. Keep incomplete files.',
    );
  const [first, ...rows] = text.slice(0, -1).split('\n');
  if (first !== header || !rows.length || rows.length > maximum)
    throw new Error(
      'Expected the ' +
        kind +
        ' header and ' +
        (maximum === 1 ? 'one complete row.' : '1–' + maximum + ' complete rows.'),
    );
  return rows;
}
