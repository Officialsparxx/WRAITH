import { useRef, useState } from 'react';
import { ArrowDownToLine, FileInput, FlaskConical } from 'lucide-react';
import './pinReview.css';
import { downloadFile, errorText } from '../ui/download';
import { inspectLog, openPinLog, pinCsv, type Attempt, type LogReview } from './linkPinLog';
import { stopReason } from './recordedEdges';
import { pinSamples as cases } from './recordingExamples';
import PinPlot from './PinPlot';

export type Capture = Awaited<ReturnType<typeof openPinLog>>;
const choices = {
  negative: 'Negative response',
  prefix: 'Stopped after one reading',
  short: 'Completed three-reading check',
  codes: 'Two code slots in one frame',
  missing: 'No initial echo',
  echo: 'Echo only',
  source: 'Different response source',
  bad: 'Checksum error',
};
type Example = keyof typeof choices;
function demo(name: Example): Capture {
  const spec = cases[name];
  return {
    name: 'Synthetic · ' + choices[name],
    raw: spec.raw,
    hashes: { log: null, tsv: null },
    review: inspectLog(
      spec.kind === 'codes' ? 'codes' : 'snapshot',
      spec.raw,
      'tsv' in spec ? spec.tsv : undefined,
      true,
    ),
  };
}
function title(r: LogReview) {
  if (r.status === 'disputed') return 'Evidence disagrees';
  if (r.status === 'unfinished') return 'Recording incomplete';
  if (r.status === 'stopped') return 'Recorder stopped';
  if (r.kind === 'codes') return 'One stored-code frame';
  return r.limit === 3 ? 'Three-reading check complete' : '17-reading plan complete';
}
function PinBlock({ a }: { a: Attempt }) {
  const p = a.pins;
  const result = a.report.result;
  const facts = [
    ['SEND', p.txOK ? 'Expected request' : 'Unconfirmed'],
    ['Local echo', p.echoOK ? 'Matches SEND' : 'Unconfirmed'],
    ['Gap after echo', p.gapUs === null ? 'Unavailable' : Number(p.gapUs.toFixed(5)) + ' µs'],
    ['Max polling gap', a.report.poll ? a.report.poll + ' µs' : 'Unreported'],
    ['Inhibit record', !a.blockClosed ? 'Missing' : a.inhibited ? 'Reported' : 'Failed'],
  ];
  return (
    <section className="pin-block" aria-label="Selected request">
      <header className="pin-flex">
        <h2>
          {a.index} · {a.title}
        </h2>
        <span>
          {a.pid ? 'Mode 01 · PID ' + a.pid : 'Mode 03'} · result {result}
        </span>
      </header>
      <div className="pin-details" data-alert={!a.summary}>
        <strong>{a.summary ?? (result === 2 ? 'Reading withheld' : stopReason[result])}</strong>
        {p.observation && <p>{p.observation}</p>}
        {p.warnings.map((w) => (
          <p key={w}>{w}</p>
        ))}
        {!a.summary && (
          <p>Raw pin observations only. No reading or trouble code is accepted from this block.</p>
        )}
        {a.summary && a.pid === null && (
          <p>
            The frame can contain up to three confirmed codes. Other frames or controllers may
            exist. Pending and permanent codes are outside this check.
          </p>
        )}
        {a.summary && a.pid === '01' && (
          <p>
            The count does not identify a code. An incomplete monitor does not identify a failed
            part.
          </p>
        )}
      </div>
      <div className="pin-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <span>{k}</span>
            <strong>{v}</strong>
          </div>
        ))}
      </div>
      <PinPlot pins={p} />
      <details className="pin-raw">
        <summary>Recorder counters and pin states</summary>
        <p>
          Firmware reported {a.report.fired} starts, {a.report.seen} echo transitions and{' '}
          {a.report.edges} later transitions. Release {a.report.release || '—'} µs · reply start{' '}
          {a.report.start || '—'} µs · {a.report.discarded} discarded · {a.report.bad} CRC errors.
        </p>
        <p>
          {p.samples.length} of {a.expectedRows} saved rows · {p.lost} dropped.{' '}
          {p.finalFlags === null ? 'No final sample.' : 'Last saved state ' + p.finalFlags + '.'}{' '}
          Each row can contain one or both pin changes. An early stop can leave the last observed
          pin active before the separate inhibit report.
        </p>
        <p>
          The low bit (mask 1) marks active-low SEND. The next bit (mask 2) marks active-high
          LISTEN. State value 3 means both were asserted. The plot ends at the last sample.
        </p>
      </details>
    </section>
  );
}
export function PinResult({ item, startIndex }: { item: Capture; startIndex?: number }) {
  const { review: r, hashes, raw, name } = item;
  const synthetic = r.origin === 'synthetic';
  const [slot, set] = useState(() => {
    if (startIndex !== undefined && r.attempts[startIndex]) return startIndex;
    const i = r.attempts.findIndex((a) => !a.summary || a.pins.warnings.length);
    return i < 0 ? 0 : i;
  });
  const a = r.attempts[slot];
  const prefix = 'wraith-' + r.origin + '-' + r.kind + '-trace-private';
  return (
    <section className="pin-result" aria-label="Trace review">
      <div className="pin-origin" data-synthetic={synthetic}>
        <strong>
          {synthetic ? 'Synthetic rehearsal · no vehicle' : 'Saved recording · origin unverified'}
        </strong>
        <span>Digital levels only · no connector voltage measurement</span>
      </div>
      <div className="pin-summary" data-status={r.status} role="status">
        <div>
          <small>{r.kind === 'snapshot' ? 'Mode 01 · snapshot' : 'Mode 03 · stored codes'}</small>
          <h2>{title(r)}</h2>
          <p>{name}</p>
        </div>
        <div>
          <small>Matching blocks</small>
          <strong>
            {r.aligned} / {r.limit || '—'}
          </strong>
          <p>{r.totalRows.toLocaleString('en-US')} recorded edge rows</p>
        </div>
        <div>
          <small>Table comparison</small>
          <strong>
            {r.tableMatches === null ? 'Log only' : r.tableMatches ? 'Bytes match' : 'Mismatch'}
          </strong>
          <p>
            {r.tableMatches === null
              ? 'No table selected'
              : r.tableMatches
                ? 'Exact rows through the checked prefix'
                : 'Readings withheld'}
          </p>
        </div>
      </div>
      {(r.problems.length > 0 || r.stop || r.status === 'unfinished') && (
        <div className="pin-details" data-alert="true">
          {r.stop && <strong>{r.stop}</strong>}
          {r.problems.map((s) => (
            <p key={s}>{s}</p>
          ))}
          {r.status === 'unfinished' && (
            <p>
              The file ended before the plan closed. Unfinished blocks cannot establish a response.
              {r.tailBytes ? ' A trailing partial line was withheld.' : ''}
            </p>
          )}
          <p>
            Keep all the original files. An incomplete recording cannot establish whether another
            request went out. Do not retry automatically.
          </p>
        </div>
      )}
      {r.attempts.length > 1 && (
        <div className="pin-select" aria-label="Recorded blocks">
          {r.attempts.map((b, i) => (
            <button
              type="button"
              key={i}
              data-pid={b.pid}
              data-alert={!b.summary}
              aria-label={'Slot ' + b.index + ' PID ' + b.pid + ' ' + b.title}
              aria-pressed={slot === i}
              onClick={() => set(i)}
            >
              <small>{b.index}</small>
              <strong>{b.pid}</strong>
            </button>
          ))}
        </div>
      )}
      {a ? (
        <PinBlock key={slot} a={a} />
      ) : (
        <p className="pin-details">
          This file contains no complete trace header with edge rows. See the original text for the
          last recorded step.
        </p>
      )}
      <details className="pin-raw">
        <summary>Original text and file hashes</summary>
        <p>
          Tag {r.tag ?? 'unavailable'} ·{' '}
          {r.finalMarker ? 'final success marker recorded' : 'no final success marker'}.
        </p>
        {hashes.log && (
          <p>
            Log SHA-256 · <code>{hashes.log}</code>
          </p>
        )}
        {hashes.tsv && (
          <p>
            Table SHA-256 · <code>{hashes.tsv}</code>
          </p>
        )}
        <pre tabIndex={0}>{raw}</pre>
      </details>
      <div className="pin-flex">
        <div className="pin-chips">
          <button
            type="button"
            className="button"
            disabled={!r.totalRows}
            onClick={() => downloadFile(prefix + '.csv', pinCsv(r), 'text/csv;charset=utf-8')}
          >
            <ArrowDownToLine size={15} />
            All edge rows CSV
          </button>
          <button
            type="button"
            className="button"
            onClick={() =>
              downloadFile(
                prefix + '.json',
                JSON.stringify({ ...r, hashes }, null, 2) + '\n',
                'application/json',
              )
            }
          >
            <ArrowDownToLine size={15} />
            Private review JSON
          </button>
        </div>
        <small>Each request has a separate time origin.</small>
      </div>
    </section>
  );
}

export default function PinReviewPanel() {
  const [item, set] = useState<Capture>();
  const [example, pick] = useState<Example>('negative');
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const [version, bump] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  function replace(c?: Capture) {
    set(c);
    bump((v) => v + 1);
    fail('');
  }
  async function open(files: File[]) {
    if (!files.length || busy) return;
    replace();
    wait(true);
    try {
      replace(await openPinLog(files));
    } catch (e) {
      fail(errorText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="pin-desk">
      <section
        aria-label="Open files"
        className="pin-pick"
        onDrop={(e) => {
          e.preventDefault();
          void open(Array.from(e.dataTransfer.files));
        }}
      >
        <div>
          <strong>Drop one .snapshot.log or .codes.log here</strong>
          <p>
            For a byte-by-byte check, select the matching .tsv at the same time. Use closed
            recordings only.
          </p>
        </div>
        <input
          ref={file}
          type="file"
          aria-label="Log and optional table"
          multiple
          hidden
          accept=".log,.tsv"
          disabled={busy}
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = '';
            void open(files);
          }}
        />
        <button
          className="button primary"
          type="button"
          disabled={busy}
          onClick={() => file.current?.click()}
        >
          <FileInput size={16} />
          Open recording
        </button>
      </section>
      <div className="pin-flex">
        <div className="pin-chips">
          <label>
            Practice offline
            <select
              aria-label="Choose synthetic recording"
              value={example}
              disabled={busy}
              onChange={(e) => pick(e.target.value as Example)}
            >
              {Object.entries(choices).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => replace(demo(example))}
          >
            <FlaskConical size={16} />
            Try example
          </button>
        </div>
        {(item || error) && (
          <button type="button" className="text-button" disabled={busy} onClick={() => replace()}>
            Close recording
          </button>
        )}
      </div>
      {error && (
        <p className="pin-details" role="alert" data-alert="true">
          {error} No readings imported.
        </p>
      )}
      {busy && <p role="status">Checking saved bytes and pin intervals…</p>}
      {item ? (
        <PinResult key={version} item={item} />
      ) : (
        !busy &&
        !error && (
          <div className="pin-intro">
            <div>
              <span>01</span>
              <h2>Request</h2>
              <p>Check the request observed at SEND against the digital LISTEN echo.</p>
            </div>
            <div>
              <span>02</span>
              <h2>Response</h2>
              <p>
                Inspect the gap, data bytes and checksum, including unexpected or incomplete
                traffic.
              </p>
            </div>
            <div>
              <span>03</span>
              <h2>Evidence</h2>
              <p>
                Choose any decoded byte to see its eight measured intervals. Save all edge rows for
                review.
              </p>
            </div>
          </div>
        )
      )}
    </div>
  );
}
