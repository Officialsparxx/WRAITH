import { invoke } from '@tauri-apps/api/core';
import { MAX_FIRMWARE_BYTES, type CalibrationMap } from '../domain';

export interface ImageComparison {
  schemaVersion: 1;
  artifactType: 'wraith-image-comparison';
  baselineSha256: string;
  candidateSha256: string;
  baselineSizeBytes: number;
  candidateSizeBytes: number;
  changedBytes: number;
  missingTailBytes: number;
  extraTailBytes: number;
  firstDifference: number | null;
  lastDifference: number | null;
  identical: boolean;
  rangeCount: number;
  rangesTruncated: boolean;
  ranges: { fileOffset: number; endOffsetExclusive: number }[];
  identityVerified: false;
  restoreSupported: false;
  writeSupported: false;
}

export interface Preview {
  artifactType: 'wraith-table-preview';
  source: 'synthetic-fixture' | 'user-supplied';
  reference: string;
  imageSha256: string;
  imageSizeBytes: number;
  fileOffset: number;
  endOffsetExclusive: number;
  rowStrideBytes: number;
  bytesPerCell: number;
  format: string;
  scale: number;
  offset: number;
  map: CalibrationMap;
  definitionVerified: false;
  writeSupported: false;
}

export const MAX_METADATA = 128 * 1024;
export interface Region {
  name: string;
  startAddress: number;
  length: number;
}
export interface RegionInput {
  name: string;
  startAddress: string;
  length: string;
}
export interface Context {
  vehicleLabel: string;
  controllerLabel: string;
  adapterLabel: string;
  acquisitionTool: string;
  capturedAtUnixMs: number;
  source: 'imported-file' | 'scripted-fixture' | 'transport-capture';
}
export interface Manifest {
  schemaVersion: 1;
  artifactType: 'wraith-firmware-backup-manifest';
  context: Context;
  regions: Array<Region & { fileOffset: number; sha256: string }>;
  sha256: string;
  sizeBytes: number;
  contentWarnings: Array<'all-00' | 'all-ff'>;
  stockStatus: 'unverified';
  recoveryStatus: 'unverified';
  ecuChecksumStatus: 'not-checked';
  restoreSupported: false;
}
export interface Verification {
  matches: boolean;
  sizeMatches: boolean;
  expectedSizeBytes: number;
  actualSizeBytes: number;
  expectedSha256: string;
  actualSha256: string;
  sha256Matches: boolean;
  mismatchedRegions: string[];
  contentWarnings: Manifest['contentWarnings'];
}

export function packet(
  metadata: Record<string, unknown>,
  image: ArrayBuffer,
  second?: ArrayBuffer,
) {
  const bytes = new TextEncoder().encode(JSON.stringify(metadata));
  if (bytes.byteLength > MAX_METADATA) throw new Error('Image metadata exceeds 128 KiB.');
  if (image.byteLength > MAX_FIRMWARE_BYTES) throw new Error('Image exceeds 4 MiB.');
  if (
    second &&
    (metadata.type !== 'compare' ||
      metadata.baselineSize !== image.byteLength ||
      second.byteLength > MAX_FIRMWARE_BYTES)
  )
    throw new Error('Comparison requires two files up to 4 MiB each and a valid boundary.');
  const encoded = new Uint8Array(4 + bytes.length + image.byteLength + (second?.byteLength ?? 0));
  new DataView(encoded.buffer).setUint32(0, bytes.length, true);
  encoded.set(bytes, 4);
  encoded.set(new Uint8Array(image), 4 + bytes.length);
  if (second) encoded.set(new Uint8Array(second), 4 + bytes.length + image.byteLength);
  return encoded;
}

export function compareImages(baseline: ArrayBuffer, candidate: ArrayBuffer) {
  return invoke<ImageComparison>(
    'image_operation',
    packet({ type: 'compare', baselineSize: baseline.byteLength }, baseline, candidate),
  );
}

export const imageOperation = <T>(metadata: Record<string, unknown>, image: ArrayBuffer) =>
  invoke<T>('image_operation', packet(metadata, image));

function unsigned(input: string, field: string) {
  const text = input.trim();
  if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(text) || Number(text) > 0xffffffff)
    throw new Error('Enter a 32-bit ' + field + ' in decimal or 0x hexadecimal.');
  return Number(text);
}

export function parseRegions(inputs: RegionInput[], size: number): Region[] {
  if (!inputs.length || inputs.length > 32) throw new Error('Declare between 1 and 32 regions.');
  let total = 0;
  let end = 0;
  const names = new Set<string>();
  const regions = inputs.map((input) => {
    const name = input.name.trim();
    if (!name || name.length > 64 || names.has(name))
      throw new Error('Give each region a distinct name up to 64 characters.');
    names.add(name);
    const startAddress = unsigned(input.startAddress, 'start address');
    const length = unsigned(input.length, 'length');
    if (!length || startAddress < end || startAddress + length > 0x100000000)
      throw new Error(
        'Use nonempty, ascending, non-overlapping regions inside 32-bit address space.',
      );
    end = startAddress + length;
    total += length;
    return { name, startAddress, length };
  });
  if (total !== size)
    throw new Error('Declared coverage is ' + total + ' bytes. The file has ' + size + ' bytes.');
  return regions;
}

export async function readImage(file: File, allowEmpty = false) {
  if (file.size > MAX_FIRMWARE_BYTES || (!allowEmpty && file.size === 0))
    throw new Error(
      allowEmpty ? 'Select a file up to 4 MiB.' : 'Choose a nonempty binary file of at most 4 MiB.',
    );
  const data = await file.arrayBuffer();
  if (data.byteLength !== file.size)
    throw new Error('The file changed during import. Select it again.');
  return data;
}

export async function loadManifest(file: File) {
  if (!file.size || file.size > MAX_METADATA)
    throw new Error('Choose a nonempty manifest up to 128 KiB.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  return invoke<Manifest>('load_manifest', { text });
}
