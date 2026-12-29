import { useRef, useState } from 'react';
import { inspectFirmware, isDesktop, type FirmwareInspection } from '../native';
import { MAX_METADATA, type Preview, compareImages, type ImageComparison } from './binary';
import example from '../diagnostics/table.json';
import { errorText } from '../ui/download';
import {
  imageOperation,
  loadManifest,
  parseRegions,
  readImage,
  type Context,
  type Manifest,
  type RegionInput,
  type Verification,
} from './binary';

export type Images = ReturnType<typeof useImages>;
export type Labels = Pick<
  Context,
  'vehicleLabel' | 'controllerLabel' | 'adapterLabel' | 'acquisitionTool'
>;
const initialLabels: Labels = {
  vehicleLabel: '',
  controllerLabel: '',
  adapterLabel: '',
  acquisitionTool: '',
};

interface Source {
  data: ArrayBuffer;
  inspection: FirmwareInspection;
  importedAt: number;
}

export function useImages() {
  const [source, setSource] = useState<Source>();
  const [manifest, setManifest] = useState<Manifest>();
  const [regions, setRegions] = useState<RegionInput[]>([]);
  const [labels, setLabels] = useState<Labels>(initialLabels);
  const [verification, setVerification] = useState<{ name: string; report: Verification }>();
  const [comparison, setComparison] = useState<
    Pick<FirmwareInspection, 'name' | 'sha256' | 'sizeBytes'> & { report?: ImageComparison }
  >();
  const [decoded, setDecoded] = useState<{
    preview: Preview;
    bytes: ArrayBuffer;
    example: boolean;
  }>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  async function run(operation: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setProblem(undefined);
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function clearManifest() {
    setManifest(undefined);
    setVerification(undefined);
    setProblem(undefined);
  }

  function inspect(file?: File) {
    if (!file) return;
    return run(async () => {
      // Do not discard an existing image, its labels or its manifest until
      // the replacement has passed all file and native checks.
      const data = await readImage(file);
      const inspection = await inspectFirmware(file.name, data);
      clearManifest();
      setDecoded(undefined);
      setLabels(initialLabels);
      setComparison(undefined);
      setSource({ data, inspection, importedAt: Date.now() });
      setRegions([{ name: 'Image', startAddress: '', length: String(data.byteLength) }]);
    });
  }

  function compare(file: File) {
    if (!source) return;
    return run(async () => {
      setComparison(undefined);
      const data = await readImage(file, true);
      if (!isDesktop) {
        setComparison(await inspectFirmware(file.name, data));
        return;
      }
      const report = await compareImages(source.data, data);
      if (
        report.baselineSha256 !== source.inspection.sha256 ||
        report.baselineSizeBytes !== source.data.byteLength ||
        report.candidateSizeBytes !== data.byteLength ||
        report.writeSupported !== false ||
        report.identityVerified !== false ||
        report.identical !==
          (report.baselineSha256 === report.candidateSha256 &&
            report.baselineSizeBytes === report.candidateSizeBytes)
      ) {
        throw new Error(
          'Comparison returned inconsistent file identities. Select both files again.',
        );
      }
      setComparison({
        name: file.name,
        sha256: report.candidateSha256,
        sizeBytes: data.byteLength,
        report,
      });
    });
  }

  function makeManifest() {
    if (!source) return;
    return run(async () => {
      clearManifest();
      const entries = parseRegions(regions, source.data.byteLength);
      if (Object.values(labels).some((text) => !text.trim()))
        throw new Error('Complete the capture labels. Use “Unknown” for unavailable identifiers.');
      const context: Context = {
        ...labels,
        capturedAtUnixMs: source.importedAt,
        source: 'imported-file',
      };
      const result = await imageOperation<Manifest>(
        { type: 'manifest', context, regions: entries },
        source.data,
      );
      if (result.sha256 !== source.inspection.sha256)
        throw new Error('The manifest fingerprint differs from the imported file.');
      setManifest(result);
    });
  }

  function openManifest(file: File) {
    return run(async () => {
      const next = await loadManifest(file);
      clearManifest();
      setManifest(next);
    });
  }

  function verify(file: File) {
    if (!manifest) return;
    return run(async () => {
      setVerification(undefined);
      const bytes = await readImage(file, true);
      const report = await imageOperation<Verification>({ type: 'verify', manifest }, bytes);
      setVerification({ name: file.name, report });
    });
  }

  function decode(file?: File) {
    return run(async () => {
      setDecoded(undefined);
      let bytes: ArrayBuffer;
      let definition: string;
      if (file) {
        if (!source || !isDesktop) throw new Error('Choose an image in the desktop app first.');
        if (file.size === 0 || file.size > MAX_METADATA / 2)
          throw new Error('Choose a nonempty table definition up to 64 KiB.');
        definition = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        bytes = source.data;
      } else {
        bytes = new Uint8Array(example.args.bytes).buffer;
        definition = JSON.stringify(example.args.definition);
      }
      const preview = isDesktop
        ? await imageOperation<Preview>({ type: 'decode', definition }, bytes)
        : (example.preview as Preview);
      if (
        preview.writeSupported !== false ||
        preview.definitionVerified !== false ||
        preview.artifactType !== 'wraith-table-preview' ||
        preview.imageSha256 !==
          (file ? source?.inspection.sha256 : example.args.definition.imageSha256)
      ) {
        throw new Error('Unexpected preview identity. Choose the image and definition again.');
      }
      setDecoded({ preview, bytes, example: !file });
    });
  }

  return {
    source,
    inspect,
    comparison,
    compare,
    manifest,
    regions,
    setRegions,
    labels,
    setLabels,
    decoded,
    decode,
    verification,
    makeManifest,
    openManifest,
    verify,
    clearManifest,
    busy,
    problem,
  };
}
