import { useState } from 'react';
import {
  ArrowDownToLine,
  Diff,
  FileJson,
  FileSearch,
  GitBranch,
  RotateCcw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { Project } from '../domain';
import type { Images } from '../images/useImages';
import { BackupPanel, FileComparison } from '../images/BackupPanel';
import TablePreview from '../images/TablePreview';

interface Props {
  project: Project;
  dirty: boolean;
  images: Images;
  theme: string;
  onChooseProject: () => void;
  onImportFile: (file: File) => void;
  onExport: () => void;
  onChooseFirmware: () => void;
  onReset: () => void;
  comparison: string | null;
  onChooseComparison: () => void;
  onCompareFile: (file: File) => void;
  onStopComparing: () => void;
}

function useDrop(onFile: (file: File) => void) {
  const [over, setOver] = useState(false);
  return {
    over,
    handlers: {
      onDragOver: (event: React.DragEvent) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (event: React.DragEvent) => {
        event.preventDefault();
        setOver(false);
        const file = event.dataTransfer.files[0];
        if (file) onFile(file);
      },
    },
  };
}

export default function FilesView({
  project,
  dirty,
  images,
  theme,
  onChooseProject,
  onImportFile,
  onExport,
  onChooseFirmware,
  onReset,
  comparison,
  onChooseComparison,
  onCompareFile,
  onStopComparing,
}: Props) {
  const projectDrop = useDrop(onImportFile);
  const firmwareDrop = useDrop(images.inspect);
  const inspection = images.source?.inspection;
  const inspecting = images.busy;
  const compareDrop = useDrop(onCompareFile);
  const cells = project.maps.reduce(
    (sum, map) => sum + map.values.length * map.xAxis.values.length,
    0,
  );
  return (
    <div className="view-scroll">
      <div className="view-inner">
        <header className="view-head">
          <div>
            <h1>Files</h1>
            <p>Portable, inspectable project files. Everything stays on this machine.</p>
          </div>
        </header>
        <div className="two-up">
          <section className="panel">
            <div className="panel-head">
              <h2>
                <FileJson size={17} aria-hidden="true" />
                Project
              </h2>
              <span className="tag tag-sim">Schema v1 · synthetic</span>
            </div>
            <div
              className={projectDrop.over ? 'drop-zone over' : 'drop-zone'}
              {...projectDrop.handlers}
            >
              <FileJson size={28} strokeWidth={1.3} aria-hidden="true" />
              <strong>{project.name}</strong>
              <span>
                {dirty
                  ? 'Unsaved changes · export to keep them'
                  : 'No changes since load or export'}
              </span>
              <span className="drop-hint">Drop a .wraith.json project here to open it</span>
            </div>
            <dl className="detail-list">
              <div>
                <dt>Tables</dt>
                <dd>{project.maps.length}</dd>
              </div>
              <div>
                <dt>Total cells</dt>
                <dd>{cells.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Validation</dt>
                <dd>Dimensions, axes, bounds &amp; provenance</dd>
              </div>
              <div>
                <dt>Storage</dt>
                <dd>In memory · export to keep changes</dd>
              </div>
            </dl>
            <div className="button-row">
              <button type="button" className="button" onClick={onChooseProject}>
                <Upload size={15} />
                Import JSON
              </button>
              <button type="button" className="button primary" onClick={onExport}>
                <ArrowDownToLine size={15} />
                Export JSON
              </button>
            </div>
            <div
              className={compareDrop.over ? 'compare-row over' : 'compare-row'}
              {...compareDrop.handlers}
            >
              <Diff size={16} aria-hidden="true" />
              <div>
                <strong>Compare</strong>
                <span>
                  {comparison
                    ? `Showing differences from ${comparison}`
                    : 'Diff this project against another .wraith.json file. Nothing is modified.'}
                </span>
              </div>
              {comparison ? (
                <button type="button" className="button small" onClick={onStopComparing}>
                  Stop comparing
                </button>
              ) : (
                <button type="button" className="button small" onClick={onChooseComparison}>
                  Compare with file…
                </button>
              )}
            </div>
            <p className="fine-print">
              Project JSON contains synthetic tables for offline editing only.
            </p>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>
                <FileSearch size={17} aria-hidden="true" />
                Firmware fingerprint
              </h2>
              <span className="tag">Read only</span>
            </div>
            <p className="panel-intro">
              Inspect a local binary and calculate its SHA-256 fingerprint. The file stays on your
              machine.
            </p>
            <button
              type="button"
              className={firmwareDrop.over ? 'drop-zone over' : 'drop-zone'}
              onClick={onChooseFirmware}
              disabled={inspecting}
              {...firmwareDrop.handlers}
            >
              <FileSearch size={28} strokeWidth={1.3} aria-hidden="true" />
              <strong>{inspecting ? 'Inspecting file…' : 'Choose or drop a binary'}</strong>
              <span>Local inspection · up to 4 MiB</span>
            </button>
            {inspection ? (
              <dl className="detail-list">
                <div>
                  <dt>File</dt>
                  <dd>{inspection.name}</dd>
                </div>
                <div>
                  <dt>Size</dt>
                  <dd>{inspection.sizeBytes.toLocaleString()} bytes</dd>
                </div>
                <div>
                  <dt>Identification</dt>
                  <dd className="warn-text">Controller unidentified</dd>
                </div>
                <div className="hash">
                  <dt>SHA-256</dt>
                  <dd>
                    <code>{inspection.sha256}</code>
                  </dd>
                </div>
              </dl>
            ) : (
              <div className="callout">
                <ShieldCheck size={16} aria-hidden="true" />
                <p>
                  A fingerprint identifies file contents. ECU compatibility and flash safety remain
                  unverified.
                </p>
              </div>
            )}
            {inspection && <FileComparison images={images} />}
          </section>
        </div>
        {images.problem && (
          <div className="callout diag-trouble" role="alert">
            {images.problem}
          </div>
        )}
        <TablePreview images={images} theme={theme} />
        <BackupPanel images={images} />

        <div className="notice-banner">
          <GitBranch size={18} aria-hidden="true" />
          <div>
            <strong>Open tools need trustworthy definitions.</strong>
            <p>
              The Calibrate editor uses synthetic maps. File previews remain separate and read-only.
            </p>
          </div>
          <button type="button" className="text-button" onClick={onReset}>
            Reset demo
            <RotateCcw size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
