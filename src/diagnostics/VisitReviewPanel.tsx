import { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ChevronDown,
  Files,
  FileCheck2,
  FolderOpen,
  Play,
} from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import {
  compareInventory,
  reviewVisit,
  visitCounts,
  kinds,
  findings,
  type Visit,
  type InventoryCheck,
} from './visitReview';
import { traceExample } from './serialTrace';
import './visitReview.css';

const sampleFiles = () =>
  (['echo', 'damaged', 'matching'] as const).map(
    (s) => new File([JSON.stringify(traceExample(s))], s + '.elm.json'),
  );
function save(name: string, value: unknown) {
  downloadFile(name, JSON.stringify(value, null, 2) + '\n', 'application/json');
}

function InventoryMatch({ current, busy }: { current: Visit; busy: boolean }) {
  const chooser = useRef<HTMLInputElement>(null);
  const [results, set] = useState<InventoryCheck>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  async function open(file: File) {
    setLoading(true);
    setError('');
    set(undefined);
    try {
      if (file.size > 512 * 1024)
        throw new Error('Select a private WRAITH visit inventory up to 512 KiB.');
      let prior: unknown;
      try {
        prior = JSON.parse(await file.text());
      } catch {
        throw new Error('Choose a readable private inventory JSON file.');
      }
      set(compareInventory(current, prior));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }
  const allMatch =
    results && !results.added.length && !results.changed.length && !results.missing.length;
  return (
    <div>
      <button
        type="button"
        disabled={busy || loading}
        className="button small"
        onClick={() => chooser.current?.click()}
      >
        <FileCheck2 size={14} /> Compare saved inventory
      </button>
      <input
        type="file"
        hidden
        ref={chooser}
        accept=".json"
        aria-label="Prior private visit inventory"
        disabled={busy || loading}
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) void open(f);
        }}
      />
      {error && (
        <p className="diag-caution" role="alert">
          {error}
        </p>
      )}
      {results && (
        <div className="visit-comparison">
          <p role="status" className={allMatch ? 'fine-print' : 'diag-caution'}>
            {results.matches} matching files · {results.changed.length} changed ·{' '}
            {results.missing.length} missing · {results.added.length} added
          </p>
          {(['changed', 'missing', 'added'] as const).map((key) =>
            results[key].map((name) => (
              <div key={key + name}>
                {key} · <bdi>{name}</bdi>
              </div>
            )),
          )}
          <p className="fine-print">
            Comparison checks file names, sizes and SHA-256 digests. It cannot verify who made a
            recording.
          </p>
        </div>
      )}
    </div>
  );
}

export default function VisitReviewPanel({ busy = false }: { busy?: boolean }) {
  const chooser = useRef<HTMLInputElement>(null);
  const ticket = useRef(0);
  const [visit, set] = useState<Visit>();
  const [state, setState] = useState('');
  const [error, setError] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [example, setExample] = useState(false);
  const disabled = busy || !!state;
  function clear() {
    ticket.current++;
    set(undefined);
    setError('');
    setState('');
    setOnlyIssues(false);
    setExample(false);
  }
  async function open(files: File[], demo = false) {
    if (!files.length || disabled) return;
    clear();
    const id = ticket.current;
    try {
      const result = await reviewVisit(files, (done, total) => {
        if (id !== ticket.current) return false;
        setState('Checking record ' + (done + 1) + ' of ' + total + '…');
        return true;
      });
      if (id === ticket.current) {
        set(result);
        setExample(demo);
      }
    } catch (e) {
      if (id === ticket.current) setError(errorText(e));
    } finally {
      if (id === ticket.current) setState('');
    }
  }
  const counts = visit && visitCounts(visit);
  const files = visit?.entries.flatMap((e) => e.files) ?? [];
  const hasHashes = files.every((f) => f.sha256);
  return (
    <details className="saved-evidence link-review visit-review">
      <summary>
        <Files size={15} /> Review visit files <span className="tag">Offline</span>
        <ChevronDown size={14} />
      </summary>
      <section className="diag-panel" aria-label="Visit file review">
        <p className="fine-print">
          Check up to 64 saved files together. Select matching listener pairs, receiver logs, ELM
          transcripts, VPW results, snapshots, digital logs with their result files, frame exports,
          notes or input captures. Use completed files. Each recording stands on its own.
        </p>
        <div className="button-row">
          <button
            type="button"
            className="button primary"
            disabled={disabled}
            onClick={() => chooser.current?.click()}
          >
            <FolderOpen size={14} />
            Choose visit files
          </button>
          <input
            type="file"
            hidden
            multiple
            ref={chooser}
            accept=".tsv,.txt,.json,.ndjson,.log"
            aria-label="Visit recordings"
            disabled={disabled}
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              void open(files);
            }}
          />
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => void open(sampleFiles(), true)}
          >
            <Play size={14} />
            Try visit example
          </button>
          {(visit || state || error) && (
            <button type="button" className="text-button" onClick={clear}>
              {state ? 'Cancel review' : 'Clear visit'}
            </button>
          )}
        </div>
        {state && <p role="status">{state}</p>}
        {error && (
          <p role="alert" className="diag-caution">
            {error}
          </p>
        )}
        {visit && counts && (
          <>
            <div className="vpw-identity">
              <div>
                <strong>
                  {example
                    ? 'Synthetic example · no hardware'
                    : 'Selected files · unverified origin'}
                </strong>
                <p role="status">
                  {files.length} files · {visit.entries.length} records · {counts.flagged} flagged
                </p>
              </div>
              {counts.flagged > 0 && (
                <label className="visit-flag">
                  <input
                    type="checkbox"
                    checked={onlyIssues}
                    onChange={(e) => setOnlyIssues(e.target.checked)}
                  />{' '}
                  Flagged only
                </label>
              )}
            </div>
            <p className="fine-print">
              A flag marks a recording problem or an exception. A quiet recording can be complete.
              No file establishes a working vehicle connection on its own.
            </p>
            <ol className="visit-records">
              {visit.entries.map((entry, i) =>
                onlyIssues && !entry.problem ? null : (
                  <li key={i} className={entry.problem ? 'visit-problem' : ''}>
                    <div className="visit-type">
                      <span>
                        {entry.problem && <AlertTriangle size={13} />} {kinds[entry.kind]}
                      </span>
                      {entry.example && <b>Example</b>}
                    </div>
                    <div className="visit-body">
                      <strong>{findings[entry.finding]}</strong>
                      <p>{entry.description}</p>
                      <p className="visit-next">{entry.next}</p>
                      <details>
                        <summary>
                          {entry.files.map((f) => (
                            <bdi key={f.name}>{f.name}</bdi>
                          ))}
                        </summary>
                        {entry.files.map((f) => (
                          <p key={f.name} className="visit-digest">
                            {f.bytes.toLocaleString()} bytes · SHA-256{' '}
                            <code>{f.sha256 ?? 'unavailable'}</code>
                          </p>
                        ))}
                        {entry.counts && (
                          <p>
                            Request {entry.counts.request} · Reply {entry.counts.reply} · Negative{' '}
                            {entry.counts.negative} · Raw {entry.counts.unknown} · Withheld{' '}
                            {entry.counts.damaged}
                          </p>
                        )}
                      </details>
                    </div>
                  </li>
                ),
              )}
            </ol>
            <div className="button-row">
              <button
                type="button"
                className="button small"
                onClick={() => save('wraith-visit-counts.json', counts)}
              >
                <ArrowDownToLine size={14} />
                Save visit counts
              </button>
              <button
                type="button"
                className="button small"
                disabled={!hasHashes}
                onClick={() => save('wraith-private.visit.json', visit)}
              >
                <ArrowDownToLine size={14} />
                Save private inventory
              </button>
            </div>
            <p className="fine-print">
              Counts cover the entire selection and omit names, byte data, timestamps and
              identifiers. The private inventory includes filenames, findings and file hashes. Keep
              the original files.
            </p>
            {hasHashes ? (
              <InventoryMatch key={ticket.current} current={visit} busy={disabled} />
            ) : (
              <p className="diag-caution">
                At least one digest is unavailable. Recheck the file sizes and use the viewer in
                Edge before saving an inventory.
              </p>
            )}
          </>
        )}
      </section>
    </details>
  );
}
