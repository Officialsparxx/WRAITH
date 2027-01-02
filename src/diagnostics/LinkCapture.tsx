import { useEffect, useRef, useState } from 'react';
import { ChevronDown, FileInput, Radio, X, Play, Pause, ArrowDownToLine } from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import type { LinkCaptureSummary } from './linkCaptureLog';
import type { LinkFixture } from './linkFixture';
import {
  countsOnly,
  example,
  readFixture,
  readPair,
  scenarios,
  type LinkReview,
  type PairSnapshot,
} from './linkReview';
import { pid00Request } from './vpw';
import VisitNotes from './VisitNotes';
import { SupportMask } from './FirstContactView';
import VpwExplorer from './VpwExplorer';

const statusLabel = {
  stopped: 'Recording stopped',
  interrupted: 'Recording interrupted',
  unconfirmed: 'Open or incomplete recording',
};

function CaptureSummary({ data }: { data: LinkCaptureSummary }) {
  const frames =
    data.frames === 0
      ? 'No frames recorded'
      : `Frames marked good by the listener · ${data.good} of ${data.frames}`;
  return (
    <div className="diag-evidence" role="region" aria-label="WRAITH-Link capture summary">
      <div className="diag-meta">
        <span>{statusLabel[data.status]}</span>
        <span title={data.startedAt}>Started {new Date(data.startedAt).toLocaleString()}</span>
        <span>Startup GPIO10 {data.restMv} mV</span>
      </div>
      <p>
        <strong>{frames}</strong> · {data.edges} signal {data.edges === 1 ? 'edge' : 'edges'} ·{' '}
        {data.highMs} high samples at 1 ms intervals
      </p>
      <p>
        {data.ticks} {data.ticks === 1 ? 'heartbeat' : 'heartbeats'} · {data.missingTicks} missing ·
        Device drops {data.drops}
        {data.invalidSerial !== null && ` · Invalid serial records ${data.invalidSerial}`}
      </p>
      {data.warnings.map((warning) => (
        <p key={warning} className="diag-caution">
          {warning}
        </p>
      ))}
      {(data.frames > 0 || data.edges > 0 || data.highMs > 0) && (
        <p>USB heartbeats alone cannot tell whether the adapter was plugged into the car.</p>
      )}
    </div>
  );
}

function FixtureSummary({ record: f }: { record: LinkFixture }) {
  return (
    <div className="diag-evidence" role="region" aria-label="Isolated fixture summary">
      <div className="diag-meta">
        <span className="tag tag-warn">Isolated fixture · v1</span>
        <span>Result {f.code}</span>
        <span>Startup GPIO10 {f.startupMv} mV</span>
      </div>
      <p>
        <strong>{f.outcome}</strong>
      </p>
      <p>
        Planned request <code>{pid00Request}</code> · {f.pulses}/25 timer starts · {f.echoEdges}/50
        echo edges
      </p>
      <p>
        Last echo {f.lastEchoUs} µs · {f.rxEdges} later edges · {f.discarded} discarded · {f.badCrc}{' '}
        CRC errors · max poll gap {f.maxGapUs} µs
      </p>
      {f.startUs > 0 && (
        <p>
          Candidate start {f.startUs} µs after request start
          {f.reply && ' · ' + (f.startUs - f.lastEchoUs) + ' µs after release'}
        </p>
      )}
      {f.reply && (
        <SupportMask frame={f.reply.hex} source={f.reply.source!} supported={f.reply.supported!} />
      )}
      <details className="diag-details">
        <summary>Raw fixture record · private</summary>
        <pre className="pid00-hex">{f.raw}</pre>
      </details>
      <p className="diag-caution">
        Detached experiment only. Local echo cannot establish delivery at the plug. This record
        never enables a vehicle operation.
      </p>
    </div>
  );
}

type FilePicker = (options: { multiple: true }) => Promise<FileSystemFileHandle[]>;

export default function LinkCapture({
  busy,
  standalone = false,
}: {
  busy: boolean;
  standalone?: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const fixture = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [following, setFollowing] = useState(false);
  const [progress, setProgress] = useState('');
  const [issue, setIssue] = useState('');
  const [review, setReview] = useState<LinkReview | null>(null);
  const [scenario, setScenario] = useState<keyof typeof scenarios>('traffic');
  const canPick =
    typeof (window as Window & { showOpenFilePicker?: FilePicker }).showOpenFilePicker ===
    'function';
  const disabled = busy || loading || following;

  function stop() {
    generation.current++;
    window.clearTimeout(timer.current);
    setFollowing(false);
    setLoading(false);
    setProgress('File follow stopped. Showing the last snapshot.');
  }

  useEffect(
    () => () => {
      generation.current++;
      window.clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    if (busy && (following || loading)) stop();
  }, [busy, following, loading]);

  function clear() {
    stop();
    setIssue('');
    setProgress('');
    setReview(null);
  }

  async function open(files: File[], mode: 'pair' | 'fixture') {
    if (disabled || !files.length) return;
    clear();
    const id = generation.current;
    setLoading(true);
    try {
      const data = mode === 'pair' ? (await readPair(files)).review : await readFixture(files[0]);
      if (generation.current === id) setReview(data);
    } catch (error) {
      if (generation.current === id) setIssue(errorText(error));
    } finally {
      if (generation.current === id) setLoading(false);
    }
  }

  async function follow() {
    if (disabled) return;
    const pick = (window as Window & { showOpenFilePicker?: FilePicker }).showOpenFilePicker;
    if (!pick) return;
    clear();
    setLoading(true);
    const id = generation.current;
    let handles: FileSystemFileHandle[];
    try {
      handles = await pick.call(window, { multiple: true });
    } catch (e) {
      if (generation.current === id) {
        setLoading(false);
        if (!(e instanceof DOMException && e.name === 'AbortError'))
          setIssue(
            'File follow is unavailable here. Open a snapshot or use the standalone viewer in Edge.',
          );
      }
      return;
    }
    if (generation.current !== id) return;
    setLoading(false);
    setFollowing(true);
    setProgress('Waiting for the selected files…');
    let previous: PairSnapshot | undefined;
    let changedAt = performance.now();
    let advanced = false;
    let errors = 0;
    async function poll() {
      if (generation.current !== id) return;
      try {
        const files = await Promise.all(handles.map((handle) => handle.getFile()));
        const snapshot = await readPair(files, previous, true);
        if (generation.current !== id) return;
        const summary = snapshot.review.summary!;
        if (previous && (summary.lastTick ?? 0) > (previous.review.summary?.lastTick ?? 0)) {
          changedAt = performance.now();
          advanced = true;
        }
        if (previous !== snapshot) setReview(snapshot.review);
        previous = snapshot;
        errors = 0;
        setIssue('');
        if (summary.status !== 'unconfirmed') {
          setFollowing(false);
          setProgress('Closing record found. File follow finished.');
          return;
        }
        const stale = performance.now() - changedAt >= 5000;
        setProgress(
          stale
            ? 'No new heartbeat for 5 seconds. Showing a stale snapshot.'
            : advanced
              ? 'Heartbeat advanced · reading selected files only'
              : 'Waiting for a new heartbeat · file status unconfirmed',
        );
      } catch (e) {
        if (generation.current !== id) return;
        // A concurrent append can temporarily invalidate a file handle or
        // expose an unfinished final row. Never display a partial update.
        if (++errors >= 3 || /restarted|Choose the|Over 150,000/.test(errorText(e))) {
          stop();
          setIssue(errorText(e));
          return;
        }
        setProgress(
          previous
            ? 'File update incomplete. Holding the last snapshot.'
            : 'Waiting for both file headers and complete rows…',
        );
      }
      timer.current = window.setTimeout(() => void poll(), 1000);
    }
    await poll();
  }

  return (
    <details
      className="saved-evidence link-review"
      open={standalone || undefined}
      onToggle={(e) => {
        if (!e.currentTarget.open && (following || loading)) stop();
      }}
    >
      <summary>
        <Radio size={15} /> Review WRAITH-Link capture
        <span className="tag">{following ? 'File follow' : 'Offline'}</span>
        <ChevronDown size={14} />
      </summary>
      <section className="diag-panel" aria-label="Passive listener logs">
        <div className="diag-row">
          <button
            type="button"
            className="button primary"
            disabled={disabled}
            onClick={() => picker.current?.click()}
          >
            <FileInput size={14} /> Open capture pair
          </button>
          <input
            hidden
            multiple
            type="file"
            accept=".txt,.tsv"
            aria-label="WRAITH-Link capture files"
            ref={picker}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              void open(files, 'pair');
            }}
          />
          {following ? (
            <button type="button" className="button" onClick={stop}>
              <Pause size={14} /> Stop following
            </button>
          ) : (
            canPick && (
              <button
                type="button"
                className="button"
                disabled={disabled}
                onClick={() => void follow()}
              >
                <Radio size={14} /> Follow growing files
              </button>
            )
          )}
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => fixture.current?.click()}
          >
            Open fixture result
          </button>
          <input
            hidden
            type="file"
            accept=".txt"
            aria-label="WRAITH-Link fixture result"
            ref={fixture}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              void open(files, 'fixture');
            }}
          />
          {(review || issue) && (
            <button className="text-button" type="button" disabled={following} onClick={clear}>
              <X size={14} /> Dismiss capture
            </button>
          )}
        </div>
        <p className="fine-print">
          Select the matching .txt and .health.tsv files together, or a single .fixture.txt bench
          report. The Rev C listener owns its serial port. Keep ELM controls off that port.
          {!canPick && ' For automatic file updates use the standalone viewer in Edge.'}
        </p>
        <div className="diag-row">
          <label className="diag-field grow">
            Offline example
            <select
              value={scenario}
              disabled={disabled}
              onChange={(e) => setScenario(e.target.value as keyof typeof scenarios)}
            >
              {Object.entries(scenarios).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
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
              setReview(example(scenario));
            }}
          >
            <Play size={14} /> Inspect example
          </button>
        </div>
        <VisitNotes standalone={standalone} summary={following ? review?.summary : undefined} />
        {loading && <p role="status">Reading files…</p>}
        {progress && (
          <p role="status" className={progress.includes('stale') ? 'diag-caution' : 'fine-print'}>
            {progress}
          </p>
        )}
        {issue && (
          <p role="alert" className="diag-caution">
            {issue}
          </p>
        )}
        {review && (
          <>
            <div className="vpw-identity">
              <strong>
                {review.origin === 'example'
                  ? 'Synthetic example · no hardware'
                  : review.origin === 'fixture'
                    ? 'Imported fixture · unverified'
                    : 'Listener files · unverified origin'}
              </strong>
              <button
                className="button small"
                type="button"
                onClick={() =>
                  downloadFile(
                    'wraith-vpw-counts.json',
                    JSON.stringify(countsOnly(review), null, 2) + '\n',
                    'application/json',
                  )
                }
              >
                <ArrowDownToLine size={14} /> Counts only
              </button>
            </div>
            {review.summary && <CaptureSummary data={review.summary} />}
            {review.fixture && <FixtureSummary record={review.fixture} />}
            <VpwExplorer key={generation.current} frames={review.frames} origin={review.origin} />
          </>
        )}
      </section>
    </details>
  );
}
