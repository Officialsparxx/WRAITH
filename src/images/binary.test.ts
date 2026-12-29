import { describe, it, expect } from 'vitest';
import { MAX_FIRMWARE_BYTES } from '../domain';
import { MAX_METADATA, packet, parseRegions } from './binary';

describe('binary IPC', () => {
  it('encodes UTF-8 length then the exact image including zeros', () => {
    const metadata = { type: 'inspect', name: '测试.bin' };
    const data = new Uint8Array([0, 1, 0, 255, 0]);
    const bytes = packet(metadata, data.buffer);
    const size = new DataView(bytes.buffer).getUint32(0, true);
    expect(size).toBeGreaterThan(JSON.stringify(metadata).length);
    expect(JSON.parse(new TextDecoder().decode(bytes.slice(4, 4 + size)))).toEqual(metadata);
    expect(bytes.slice(4 + size)).toEqual(data);
    expect(() => packet({ name: 'a'.repeat(MAX_METADATA) }, data.buffer)).toThrow(/metadata/);
    expect(() => packet(metadata, new ArrayBuffer(MAX_FIRMWARE_BYTES + 1))).toThrow(/4 MiB/);
  });
  it('keeps comparison offsets exact and bounds both inputs before allocation', () => {
    const meta = { type: 'compare', baselineSize: 3 };
    const baseline = new Uint8Array([0, 1, 255]).buffer;
    const candidate = new Uint8Array([0, 0, 255, 0]).buffer;
    const bytes = packet(meta, baseline, candidate);
    const size = new DataView(bytes.buffer).getUint32(0, true);
    expect(Array.from(bytes.slice(4 + size))).toEqual([0, 1, 255, 0, 0, 255, 0]);
    expect(() => packet({ ...meta, baselineSize: 4 }, baseline, candidate)).toThrow(/boundary/);
    expect(() => packet({ type: 'inspect' }, baseline, candidate)).toThrow(/boundary/);
    expect(() => packet(meta, baseline, new ArrayBuffer(MAX_FIRMWARE_BYTES + 1))).toThrow(/4 MiB/);
  });
  it('requires explicit addresses, ordered nonoverlapping regions and exact file size', () => {
    const input = { name: 'One', startAddress: '0x10', length: '0x08' };
    const tail = { name: 'Two', startAddress: '29', length: '4' };
    expect(parseRegions([input, tail], 12)).toEqual([
      { name: 'One', startAddress: 16, length: 8 },
      { name: 'Two', startAddress: 29, length: 4 },
    ]);
    for (const bad of ['', '-1', '1e2', '0x', '12Z', '0b001', '1.1', '0xffffffff'])
      expect(() => parseRegions([{ ...input, startAddress: bad }], 8)).toThrow();
    expect(() => parseRegions([input, tail], 9)).toThrow();
    expect(() => parseRegions([input, { ...tail, startAddress: '21' }], 12)).toThrow();
    expect(() => parseRegions([input, { ...tail, name: 'One' }], 12)).toThrow();
  });
});
