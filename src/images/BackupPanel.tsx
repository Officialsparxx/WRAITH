import { useRef } from 'react';
import {
  ArrowDownToLine,
  FileInput,
  Fingerprint,
  FolderOpen,
  Plus,
  ShieldCheck,
  X,
} from 'lucide-react';
import { isDesktop } from '../native';
import { downloadFile } from '../ui/download';
import type { ImageComparison } from './binary';
import type { Images, Labels } from './useImages';

export function FilePicker({
  title,
  choose,
  disabled,
  json = false,
}: {
  title: string;
  choose: (file: File) => void;
  disabled: boolean;
  json?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="button"
        onClick={() => ref.current?.click()}
        disabled={disabled}
      >
        <FileInput size={15} />
        {title}
      </button>
      <input
        hidden
        type="file"
        ref={ref}
        aria-label={title}
        disabled={disabled}
        accept={json ? '.json,application/json' : '.rom,.bin,.dat,application/octet-stream'}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) choose(file);
          event.target.value = '';
        }}
      />
    </>
  );
}

function DifferenceSummary({ report: r }: { report: ImageComparison }) {
  const offset = (value: number) => '0x' + value.toString(16).toUpperCase().padStart(6, '0');
  return (
    <>
      {r.identical ? (
        <p>Both files contain exactly the same bytes.</p>
      ) : (
        <>
          <p>
            {r.changedBytes.toLocaleString()} changed bytes in {r.rangeCount.toLocaleString()}{' '}
            ranges within the shared file length.
          </p>
          {r.missingTailBytes > 0 && (
            <p className="warn-text">
              Second file is {r.missingTailBytes.toLocaleString()} bytes shorter.
            </p>
          )}
          {r.extraTailBytes > 0 && (
            <p className="warn-text">
              Second file is {r.extraTailBytes.toLocaleString()} bytes longer.
            </p>
          )}
          {r.firstDifference !== null && r.lastDifference !== null && (
            <p>
              First difference {offset(r.firstDifference)} · Last {offset(r.lastDifference)}
            </p>
          )}
          {r.ranges.length > 0 && (
            <details className="diag-details">
              <summary>{r.rangesTruncated ? 'First 128 changed ranges' : 'Changed ranges'}</summary>
              <div className="comparison-ranges">
                <table aria-label="Changed file offsets">
                  <thead>
                    <tr>
                      <th>First byte</th>
                      <th>Last byte</th>
                      <th>Length</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.ranges.map((span) => (
                      <tr key={span.fileOffset}>
                        <td>{offset(span.fileOffset)}</td>
                        <td>{offset(span.endOffsetExclusive - 1)}</td>
                        <td>{(span.endOffsetExclusive - span.fileOffset).toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          <p>
            Offsets start at zero in each file. Extra or missing tail bytes are counted separately.
            The comparison assumes aligned files and does not infer PCM addresses.
          </p>
        </>
      )}
      <button
        className="text-button"
        type="button"
        onClick={() =>
          downloadFile(
            'wraith-image-comparison.json',
            JSON.stringify(r, null, 2) + '\n',
            'application/json',
          )
        }
      >
        <ArrowDownToLine size={14} />
        Comparison JSON
      </button>
    </>
  );
}

export function FileComparison({ images: i }: { images: Images }) {
  const { source, comparison: other } = i;
  if (!source) return null;
  const match =
    other &&
    source.inspection.sizeBytes === other.sizeBytes &&
    source.inspection.sha256 === other.sha256;
  return (
    <>
      <div className="button-row">
        <FilePicker title="Compare second image" choose={i.compare} disabled={i.busy} />
        <button
          type="button"
          className="button ghost"
          onClick={() =>
            downloadFile(
              'wraith-fingerprint.json',
              JSON.stringify(source.inspection, null, 2) + '\n',
              'application/json',
            )
          }
        >
          <ArrowDownToLine size={15} />
          Fingerprint
        </button>
      </div>
      {other && (
        <div className="diag-evidence" role="status">
          <strong className={match ? '' : 'warn-text'}>
            {match ? 'File fingerprints match' : 'File fingerprints differ'}
          </strong>
          <p>
            {other.name} · {other.sizeBytes.toLocaleString()} bytes
          </p>
          <code>{other.sha256}</code>
          {other.report && <DifferenceSummary report={other.report} />}
          {!other.report && <p>Use the desktop app for byte offsets and a comparison report.</p>}
        </div>
      )}
      <p className="fine-print">
        Matching hashes establish byte agreement. They cannot show whether either image is the
        factory calibration.
      </p>
    </>
  );
}

const fields: Record<keyof Labels, string> = {
  vehicleLabel: 'Vehicle',
  controllerLabel: 'Controller',
  adapterLabel: 'Adapter',
  acquisitionTool: 'Acquisition tool',
};

function Coverage({ images: i }: { images: Images }) {
  if (!i.source)
    return (
      <p className="panel-intro">
        Choose a binary above to declare its coverage, or open an existing manifest to verify a
        file.
      </p>
    );
  const update = (index: number, patch: Partial<Images['regions'][number]>) =>
    i.setRegions(i.regions.map((r, n) => (n === index ? { ...r, ...patch } : r)));
  return (
    <>
      <p className="panel-intro">
        Declare coverage for <strong>{i.source.inspection.name}</strong>. Use the documented memory
        layout for this image. Leave the manifest uncreated if any address is unknown.
      </p>
      <fieldset disabled={i.busy} className="image-form">
        <legend>Capture labels</legend>
        <div className="image-labels">
          {(Object.keys(fields) as Array<keyof Labels>).map((key) => (
            <label key={key} className="diag-field">
              {fields[key]}
              <input
                maxLength={256}
                placeholder="Label or Unknown"
                value={i.labels[key]}
                onChange={(e) => i.setLabels({ ...i.labels, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <p className="fine-print">
          The source is an imported file. Its timestamp records this import. Preserve original
          acquisition records separately.
        </p>
        <div className="image-coverage">
          {i.regions.map((region, index) => (
            <div className="diag-row" key={index}>
              <label className="diag-field grow">
                Region {index + 1}
                <input
                  maxLength={64}
                  value={region.name}
                  onChange={(e) => update(index, { name: e.target.value })}
                />
              </label>
              <label className="diag-field grow">
                Start address
                <input
                  placeholder="Decimal or 0x…"
                  value={region.startAddress}
                  onChange={(e) => update(index, { startAddress: e.target.value })}
                />
              </label>
              <label className="diag-field grow">
                Length (bytes)
                <input
                  value={region.length}
                  onChange={(e) => update(index, { length: e.target.value })}
                />
              </label>
              {i.regions.length > 1 && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={'Remove region ' + (index + 1)}
                  onClick={() => i.setRegions(i.regions.filter((_, n) => index !== n))}
                >
                  <X size={16} />
                </button>
              )}
            </div>
          ))}
        </div>
        <p className="fine-print">
          List regions by increasing address. The concatenated bytes must cover exactly{' '}
          {i.source.inspection.sizeBytes.toLocaleString()} bytes in file order.
        </p>
        <div className="button-row">
          <button
            type="button"
            className="button"
            disabled={i.regions.length >= 32}
            onClick={() => i.setRegions([...i.regions, { name: '', startAddress: '', length: '' }])}
          >
            <Plus size={14} />
            Add region
          </button>
          <button type="button" className="button primary" onClick={() => void i.makeManifest()}>
            <Fingerprint size={15} />
            Create manifest
          </button>
        </div>
      </fieldset>
    </>
  );
}

function Warnings({ warnings }: { warnings: string[] }) {
  if (!warnings.length) return null;
  return (
    <p role="alert" className="diag-caution">
      Uniform image · {warnings.join(', ')}. Check the acquisition before relying on this file.
    </p>
  );
}

export function BackupPanel({ images: i }: { images: Images }) {
  const m = i.manifest;
  const v = i.verification;
  return (
    <section className="panel diag-panel">
      <div className="panel-head">
        <h2>
          <ShieldCheck size={17} />
          Offline backup verification
        </h2>
        {isDesktop ? (
          <FilePicker json title="Open manifest" choose={i.openManifest} disabled={i.busy} />
        ) : (
          <span className="tag">Desktop tool</span>
        )}
      </div>
      {!isDesktop ? (
        <p>
          Compare file fingerprints above. The desktop app also creates region manifests and checks
          subsequent reads against them.
        </p>
      ) : !m ? (
        <Coverage images={i} />
      ) : (
        <>
          <div className="diag-meta">
            <span>
              {m.context.vehicleLabel} · {m.context.controllerLabel}
            </span>
            <span>
              {m.context.adapterLabel} · {m.context.acquisitionTool}
            </span>
            <span>
              {m.context.source} · {m.sizeBytes.toLocaleString()} bytes
            </span>
          </div>
          <p className="fine-print">
            Expected SHA-256 · <code>{m.sha256}</code>
          </p>
          <Warnings warnings={m.contentWarnings} />
          <div className="diag-table">
            <table>
              <thead>
                <tr>
                  <th>Region</th>
                  <th>Start</th>
                  <th>File offset</th>
                  <th>Bytes</th>
                  <th>SHA-256</th>
                </tr>
              </thead>
              <tbody>
                {m.regions.map((region) => (
                  <tr key={region.name}>
                    <td>{region.name}</td>
                    <td>0x{region.startAddress.toString(16).toUpperCase()}</td>
                    <td>{region.fileOffset}</td>
                    <td>{region.length}</td>
                    <td>
                      <code>{region.sha256}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="button-row">
            <button
              type="button"
              className="button"
              onClick={() =>
                downloadFile(
                  'wraith-' + m.sha256.slice(0, 12) + '.manifest.json',
                  JSON.stringify(m, null, 2) + '\n',
                  'application/json',
                )
              }
            >
              <ArrowDownToLine size={15} />
              Save manifest
            </button>
            <FilePicker title="Verify image" choose={i.verify} disabled={i.busy} />
            <button
              type="button"
              className="button ghost"
              onClick={i.clearManifest}
              disabled={i.busy}
            >
              <FolderOpen size={15} />
              Close manifest
            </button>
          </div>
          {v && (
            <div className="diag-evidence" role="status">
              <strong className={v.report.matches ? '' : 'warn-text'}>
                {v.report.matches ? 'Image matches manifest' : 'Image differs from manifest'}
              </strong>
              <p>
                {v.name} · {v.report.actualSizeBytes.toLocaleString()} of{' '}
                {v.report.expectedSizeBytes.toLocaleString()} expected bytes
              </p>
              <p>
                Actual SHA-256 · <code>{v.report.actualSha256}</code>
              </p>
              {v.report.mismatchedRegions.length > 0 && (
                <p>Different regions · {v.report.mismatchedRegions.join(', ')}</p>
              )}
              <Warnings warnings={v.report.contentWarnings} />
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  downloadFile(
                    'wraith-verification.json',
                    JSON.stringify(v.report, null, 2) + '\n',
                    'application/json',
                  )
                }
              >
                <ArrowDownToLine size={14} />
                Save verification report
              </button>
            </div>
          )}
        </>
      )}
      <p className="fine-print">
        Keep both original images separately. A manifest contains hashes and declared locations
        only. Controller identity, stock status, ECU checksum and recovery remain unverified.
      </p>
    </section>
  );
}
