import {
  pairLinkFiles,
  parseLinkCapture,
  MAX_LINK_BYTES,
  type LinkCaptureSummary,
} from './linkCaptureLog';
import { FIXTURE_LIMIT, parseLinkFixture, type LinkFixture } from './linkFixture';
import { inspectVpw, vpwSummary, type VpwFrame, hexText, vpwCrc, pid00Request } from './vpw';

export interface LinkReview {
  origin: 'listener' | 'fixture' | 'example';
  summary?: LinkCaptureSummary;
  fixture?: LinkFixture;
  frames: VpwFrame[];
}

export interface PairSnapshot {
  health: string;
  data: string;
  review: LinkReview;
}

async function readFile(file: File, limit: number) {
  if (!file.size || file.size > limit)
    throw new Error('Expected a nonempty text file up to ' + limit.toLocaleString() + ' bytes.');
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await file.arrayBuffer(),
  );
}

export function decodePair(health: string, data: string, previous?: PairSnapshot): PairSnapshot {
  if (previous) {
    if (!health.startsWith(previous.health) || !data.startsWith(previous.data)) {
      throw new Error('The recording changed or restarted. Select a new matching pair.');
    }
    if (previous.health === health && previous.data === data) return previous;
  }
  // Reuse checksummed rows only if the previous snapshot ended on a line
  // boundary and every byte still matches. Never mix separate recordings.
  const cached = previous?.data.endsWith('\n') ? previous.review.frames : [];
  const frames: VpwFrame[] = [];
  const summary = parseLinkCapture(health, data, (row) => {
    if (frames.length >= 150000)
      throw new Error('Over 150,000 rows. Keep the originals for a split review.');
    frames.push(cached[frames.length] ?? inspectVpw(row.hex, row.ms, row.result));
  });
  return { health, data, review: { origin: 'listener', summary, frames } };
}

export async function readPair(files: File[], previous?: PairSnapshot, following = false) {
  const names = pairLinkFiles(files.map((file) => file.name));
  const read = (name: string) =>
    readFile(
      files.find((f) => f.name === name)!,
      MAX_LINK_BYTES,
    );
  const [health, data] = await Promise.all([read(names.health), read(names.frames)]);
  // A partial final line may look valid, for example if the last digit of
  // a counter is still in the recorder's output buffer.
  if (following && (!health.endsWith('\n') || !data.endsWith('\n')))
    throw new Error('Waiting for a complete line in both recording files.');
  return decodePair(health, data, previous);
}

export async function readFixture(file: File): Promise<LinkReview> {
  const fixture = parseLinkFixture(await readFile(file, FIXTURE_LIMIT));
  return { origin: 'fixture', fixture, frames: fixture.reply ? [fixture.reply] : [] };
}

export const scenarios = {
  traffic: 'Mixed VPW traffic',
  evidence: 'Codes, freeze frame and fuel system',
  raw: 'Unidentified frames with changing bytes',
  match: 'Fixture · matching reply',
  echo: 'Fixture · local echo only',
  noEcho: 'Fixture · no echo',
  busy: 'Fixture · busy input',
  crc: 'Fixture · checksum error',
};

export function example(which: keyof typeof scenarios): LinkReview {
  if (which !== 'traffic' && which !== 'evidence' && which !== 'raw') {
    const rows = {
      match: '2 25 50 4750 82 6000 0 0 1 486B10410008108000BB',
      echo: '-7 25 50 4750 0 0 0 0 1 -',
      noEcho: '-2 1 0 0 0 0 0 0 1 -',
      busy: '-1 0 0 0 0 0 0 0 0 -',
      crc: '-9 25 50 4750 82 6000 1 1 1 -',
    };
    const fixture = parseLinkFixture(
      'FIXTURE READY 1 1234ABCD 0\nFIXTURE RESULT 1 1234ABCD ' + rows[which] + '\n',
    );
    return { origin: 'example', fixture, frames: fixture.reply ? [fixture.reply] : [] };
  }
  const sample = (ms: number, data: number[]) =>
    inspectVpw(hexText([...data, vpwCrc(data)]), ms, 'example');
  const reply = (ms: number, ...data: number[]) => sample(ms, [0x48, 0x6b, 0x10, ...data]);
  if (which === 'raw')
    return {
      origin: 'example',
      frames: Array.from({ length: 90 }, (_, i) =>
        sample(150 + i * 60, [
          0x28,
          0x99,
          0x10,
          0x81,
          Math.round(132 + 64 * Math.sin(i / 8)),
          i % 18 < 10 ? 2 : 6,
          i % 16,
        ]),
      ),
    };
  if (which === 'evidence')
    return {
      origin: 'example',
      frames: [
        reply(710, 0x41, 1, 0x81, 0x07, 0x05, 0x04),
        reply(930, 0x41, 3, 2, 0),
        reply(1120, 0x43, 3, 0, 0, 0, 0, 0),
        reply(1310, 0x47, 1, 0x71, 0, 0, 0, 0),
        reply(1500, 0x42, 0, 0, 0x48, 0x10, 0, 0),
        reply(1740, 0x42, 2, 0, 3, 0),
        reply(1880, 0x42, 12, 0, 0x10, 0x40),
        reply(2010, 0x41, 12, 0, 0),
      ],
    };
  return {
    origin: 'example',
    frames: [
      inspectVpw(pid00Request, 1000, 'example'),
      inspectVpw('48 6B 10 41 00 08 10 80 00 BB', 1019, 'example'),
      sample(1034, [0x48, 0x6b, 0x18, 0x41, 0, 0, 0x10, 0, 0]),
      sample(1300, [0x68, 0x6a, 0xf1, 1, 12]),
      reply(1317, 0x41, 12, 0, 0),
      sample(1332, [0x48, 0x6b, 0x18, 0x41, 12, 0x0f, 0xa0]),
      reply(1530, 0x41, 5, 61),
      reply(1744, 0x41, 0x11, 32),
      reply(1972, 0x7f, 9, 0x11),
      sample(2071, [0x28, 0x99, 0x10, 0x81, 0x41, 0x0c, 0, 4]),
      inspectVpw('48 6B 10 41 00 08 10 80 00 BA', 2315, 'example'),
    ],
  };
}

// Aggregates only. Leave timestamps, source addresses, tags, identifiers,
// arbitrary text, raw bytes, codes and measured values out of this export.
export function countsOnly(review: LinkReview) {
  const { counts, discovery } = vpwSummary(review.frames);
  const s = review.summary;
  return {
    schemaVersion: 1,
    artifactType: 'wraith-vpw-counts',
    origin: review.origin,
    hardwareVerified: false,
    frames: counts,
    discoverySources: discovery.length,
    fixtureOutcome: review.fixture?.code,
    listener: s && {
      status: s.status,
      heartbeats: s.ticks,
      edges: s.edges,
      missingTicks: s.missingTicks,
      drops: s.drops,
      invalidSerial: s.invalidSerial,
    },
  };
}
