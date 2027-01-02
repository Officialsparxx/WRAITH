import { useRef, useState } from 'react';
import { ArrowDownToLine, ChevronDown, FileInput, FlaskConical, ScanLine } from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import { codesSamples, parseCodes, readCodes, type CodesReport } from './linkCodes';
import './snapshot.css';
const labels = {
  one: 'One entry',
  two: 'Two entries',
  three: 'Three entries',
  empty: 'Padding only',
};
export default function CodesView({
  busy = false,
  standalone = false,
  startup,
}: {
  busy?: boolean;
  standalone?: boolean;
  startup?: { report?: CodesReport; issue?: string };
}) {
  const input = useRef<HTMLInputElement>(null);
  const [result, show] = useState(startup?.report);
  const [issue, error] = useState(startup?.issue ?? '');
  const [example, choose] = useState<keyof typeof labels>('one');
  const [loading, wait] = useState(false);
  const disabled = busy || loading;
  function clear() {
    error('');
    show(undefined);
  }
  async function open(files: File[]) {
    if (disabled || !files.length) return;
    clear();
    wait(true);
    try {
      if (files.length !== 1)
        throw new Error('Select one .codes.tsv. Keep other recordings separate.');
      show(await readCodes(files[0]));
    } catch (e) {
      error(errorText(e));
    } finally {
      wait(false);
    }
  }
  const synthetic = result?.origin === 'synthetic';
  return (
    <details
      id="codes"
      className="saved-evidence link-review snapshot-box"
      open={standalone || location.hash === '#codes' || undefined}
    >
      <summary>
        <ScanLine size={16} />
        Mode 03 · stored codes <span className="tag">{synthetic ? 'Synthetic' : 'File only'}</span>
        <ChevronDown size={14} />
      </summary>
      <section
        className="diag-panel"
        aria-label="Mode 03 file review"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void open(Array.from(e.dataTransfer.files));
        }}
      >
        <p className="fine-print">
          Open a separate .codes.tsv for a single stored-code reply. The count in PID 01 cannot
          identify a code. This panel never sends or clears anything.
        </p>
        <div className="diag-row snap-controls">
          <button
            type="button"
            className="button primary"
            disabled={disabled}
            onClick={() => input.current?.click()}
          >
            <FileInput size={15} />
            Open code file
          </button>
          <input
            type="file"
            hidden
            ref={input}
            aria-label="Mode 03 TSV file"
            disabled={disabled}
            accept=".tsv"
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              void open(files);
            }}
          />
          <label className="diag-field">
            Synthetic code sample
            <select
              disabled={disabled}
              value={example}
              onChange={(e) => choose(e.target.value as keyof typeof labels)}
            >
              {Object.entries(labels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => {
              clear();
              show(parseCodes(codesSamples[example], true));
            }}
          >
            <FlaskConical size={15} />
            Try code sample
          </button>
          {(result || issue) && (
            <button type="button" className="text-button" disabled={disabled} onClick={clear}>
              Clear code view
            </button>
          )}
        </div>
        {issue && (
          <p className="diag-caution" role="alert">
            Code file rejected · {issue}
          </p>
        )}
        {loading && <p role="status">Checking file…</p>}
        {result && (
          <div className="snap-result" data-origin={result.origin}>
            <div className="snap-summary">
              <div>
                <strong className="snap-origin">
                  {synthetic
                    ? 'Synthetic codes · no vehicle'
                    : 'Saved code file · origin unverified'}
                </strong>
                <h3 role="status">
                  {result.codes.length
                    ? result.codes.join(' · ')
                    : 'Padding only · no codes in this frame'}
                </h3>
                <p>One Mode 03 fragment · source 0x10 · both CRCs valid</p>
              </div>
            </div>
            <div className="snap-pair">
              <div className="snap-wire">
                <span>Request</span>
                <code>{result.txHex}</code>
                <span>Reply</span>
                <code>{result.rxHex}</code>
                {result.slots.map((code, i) => (
                  <div className="code-slot" key={i}>
                    <span>Slot {i + 1}</span>
                    <code>
                      {result.rxHex
                        .split(' ')
                        .slice(4 + i * 2, 6 + i * 2)
                        .join(' ')}{' '}
                      · {code ?? 'padding'}
                    </code>
                  </div>
                ))}
              </div>
              <dl>
                {[
                  ['Echo release', result.releaseUs],
                  ['Reply start', result.startUs],
                  ['After echo', result.gapUs],
                  ['Max polling gap', result.maxPollGapUs],
                ].map(([label, t]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{t} µs</dd>
                  </div>
                ))}
              </dl>
            </div>
            <p>
              This frame can carry up to three codes. Other replies may exist. A padded frame cannot
              establish a complete list or a clean scan. Pending and permanent codes were outside
              this check.
            </p>
            <div className="button-row">
              <button
                type="button"
                className="button"
                onClick={() =>
                  downloadFile(
                    'wraith-' + result.origin + '-codes-fragment-private.json',
                    JSON.stringify(result, null, 2) + '\n',
                    'application/json',
                  )
                }
              >
                <ArrowDownToLine size={14} />
                Private code JSON
              </button>
            </div>
          </div>
        )}
      </section>
    </details>
  );
}
