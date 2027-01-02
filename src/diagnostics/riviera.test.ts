import { describe, expect, it } from 'vitest';
import { hexText, inspectVpw, vpwCrc, type VpwFrame } from './vpw';
import { channelRows, csvChannels, readAdditional, pastedFrames } from './riviera';
import { decodeReading } from './readings';
import { frameBlob } from './frameArchive';
import { traceExample } from './serialTrace';

const row = (bytes: number[], reported: VpwFrame['reported'] = 'manual') =>
  inspectVpw(hexText([...bytes, vpwCrc(bytes)]), null, reported);
const current = (pid: number, ...data: number[]) => row([0x48, 0x6b, 16, 65, pid, ...data]);
describe('Additional recordings never change the original support observation', () => {
  it('retains exactly the last matching checked current value and excludes stale, disputed or example frames', () => {
    const zero = current(12, 0, 0),
      last = current(12, 15, 160);
    const others = [
      row([0x48, 0x6b, 16, 66, 12, 0, 0, 100]),
      row([0x48, 0x6b, 24, 65, 12, 0, 0]),
      row([0x48, 0x6b, 16, 127, 1, 17]),
      row([0x68, 0x6a, 241, 1, 12]),
      current(4, 254),
      current(0, 255, 255, 255, 255),
      { ...last, source: '18' },
      { ...last, pid: 5 },
      { ...last, hex: last.hex.slice(0, -2) + (last.hex.endsWith('00') ? 'FF' : '00') },
      { ...last, kind: 'damaged' as const },
      ...(['crc', 'long', 'fixture', 'example', 'probe'] as const).map((reported) => ({
        ...zero,
        reported,
      })),
    ];
    const result = channelRows([12, 5], '10', [zero, last, ...others]);
    expect(result[0].observations).toEqual([zero, last]);
    expect(result[1].observations).toEqual([]);
    expect(csvChannels(result, '10', 'unverified')).toContain('"2","1000"');
    expect(() => decodeReading(others[0])).toThrow();
    expect(() => decodeReading(current(0, 255, 255, 255, 255))).toThrow();
  });
  it('preserves unknown standards and all oxygen location bits without assuming a bank from the PID order', () => {
    expect(decodeReading(current(28, 254)).detail).toContain('0xFE');
    for (let i = 0; i < 8; i++) {
      const s = decodeReading(current(19, 1 << i)).sensors?.filter((x) => x.present);
      expect(s).toEqual([{ label: 'B' + (i < 4 ? 1 : 2) + 'S' + (1 + (i % 4)), present: true }]);
    }
  });
  it('keeps raw frames of every kind browsable, including an unsupported payload and an invalid checksum', async () => {
    const lines = [current(12, 0, 0).hex, row([0x99, 0x01, 0x02, 0x03]).hex, '00 00'];
    const raw = lines.join('\n');
    const r = pastedFrames(raw);
    expect(r.frames.map((f) => f.kind)).toEqual(['reply', 'unknown', 'damaged']);
    const loaded = await readAdditional([new File([frameBlob(r)], 'x.ndjson')]);
    expect(loaded.frames).toEqual(r.frames);
    const sample = await readAdditional([new File([raw], 'synthetic.txt')]);
    expect(sample.excluded).toBe(true);
    expect(sample.synthetic).toBe(true);
    await expect(readAdditional([new File([raw], 'x.fixture.txt')])).rejects.toThrow();
    await expect(readAdditional([new File([raw], 'x.snapshot.tsv')])).rejects.toThrow();
  });
  it('withholds measurements from a synthetic ELM transcript even when the data passes CRC', async () => {
    const transcript = traceExample('matching');
    const review = await readAdditional([new File([JSON.stringify(transcript)], 'log.json')]);
    expect(review.excluded).toBe(true);
    expect(review.synthetic).toBe(true);
  });
});
