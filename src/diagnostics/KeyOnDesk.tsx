import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  CheckCircle2,
  AlertTriangle,
  FileInput,
  ShieldCheck,
  X,
} from 'lucide-react';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/exo-2/latin-600.css';
import '@fontsource/exo-2/latin-700.css';
import '../styles.css';
import './diagnostics.css';
import './field.css';
import './keyOnDesk.css';
import WraithMark from '../ui/WraithMark';
import { downloadFile } from '../ui/download';
import VpwExplorer from './VpwExplorer';
import { parseScope, type Scope } from './linkScope';
import { calibrationLimitMv, stepUs, pulseCsv } from './linkPulse';
import { reviewKeyOn, keyOnName, SCOPE_BYTES, keyOnLogLimit } from './keyOnReview';

const messages = {
  'missing-log': 'Scope only · session log missing',
  incomplete: 'Incomplete recording pair',
  inconsistent: 'Recorder details disagree',
  stopped: 'Recorder stopped before completion',
  matched: 'Scope and session summary agree',
};
const outcomes = {
  'missing-scope': 'No scope file selected',
  'invalid-or-partial-scope': 'Scope file incomplete or invalid',
  'timeout-with-excursion': 'Timeout with a high reading',
  timeout: 'No trigger in 30 seconds',
  'input-trigger': 'Input triggered · no complete VPW candidate',
  'candidate-frames': 'VPW candidates in the input window',
};
type RecordInfo = { bytes: number; sha256: string | null };
type Result = {
  stem: string;
  scope?: Scope;
  files: Partial<Record<'scope' | 'audit', RecordInfo>>;
  report: ReturnType<typeof reviewKeyOn>;
};
async function readSelected(selected: File[]): Promise<Result> {
  const names = selected.map((f) => keyOnName.exec(f.name));
  const stem = names[0]?.[1];
  if (
    !stem ||
    names.length > 2 ||
    names.some((m) => m?.[1] !== stem) ||
    new Set(names.map((m) => m?.[2])).size !== names.length
  ) {
    throw new Error(
      'Choose the original Riviera .scope.txt and .visit.log with the same timestamp. A single original is also accepted.',
    );
  }
  const contents: Partial<Record<'scope' | 'audit', string>> = {},
    files: Result['files'] = {};
  for (const file of selected) {
    const key = file.name.endsWith('.scope.txt') ? 'scope' : 'audit';
    if (file.size > (key === 'scope' ? SCOPE_BYTES : keyOnLogLimit))
      throw new Error('Unexpected size for this recording.');
    const buffer = await file.arrayBuffer();
    contents[key] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    const sha256 = globalThis.crypto?.subtle
      ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer)), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('')
      : null;
    files[key] = { bytes: buffer.byteLength, sha256 };
  }
  const report = reviewKeyOn(stem + '.scope.txt', contents.scope, contents.audit);
  return { stem, files, report, scope: report.evidence ? parseScope(contents.scope!) : undefined };
}

function WindowPlot({ signal }: { signal: Scope }) {
  const [index, set] = useState(128);
  const [zoomStart, zoom] = useState<number | null>(null);
  const from = zoomStart ?? 0;
  const to = zoomStart === null ? 2047 : from + 127;
  const startAround = (i: number) => Math.min(1920, Math.max(0, i - 64));
  function shift(n: number) {
    const next = Math.min(1920, Math.max(0, from + n));
    set(index + next - from);
    zoom(next);
  }
  const y = (code: number) => 126 - (code * 120) / 4095;
  const x = (i: number) => ((i - from) * 1000) / (to - from);
  const outside = signal.raw[index] === 4095 || signal.mv[index] >= calibrationLimitMv;
  const values = signal.raw.slice(from, to + 1);
  return (
    <section className="ko-wave" aria-label="Stored ADC samples">
      <div className="ko-row">
        <strong>
          <Activity size={15} /> Local input · raw ADC
        </strong>
        <button
          className="button small"
          onClick={() =>
            downloadFile('wraith-input-window.csv', pulseCsv(signal, false), 'text/csv')
          }
        >
          <ArrowDownToLine size={14} /> Input CSV
        </button>
      </div>
      <div className="ko-plot">
        <div>
          <span>4095</span>
          <span>0</span>
        </div>
        <svg
          viewBox="0 0 1000 132"
          preserveAspectRatio="none"
          role="img"
          aria-label="ADC codes by sample index"
          onPointerDown={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            set(
              Math.max(
                from,
                Math.min(to, from + Math.round(((e.clientX - box.left) / box.width) * (to - from))),
              ),
            );
          }}
        >
          {[6, 66, 126].map((pos) => (
            <path
              d={'M0 ' + pos + 'H1000'}
              key={pos}
              stroke="var(--seam-2)"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {from <= 128 && to >= 128 && (
            <path
              d={'M' + x(128) + ' 0V132'}
              stroke="var(--plasma-2)"
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <polyline
            fill="none"
            stroke="var(--core)"
            strokeWidth="1.4"
            vectorEffect="non-scaling-stroke"
            points={values.map((v, i) => x(i + from) + ',' + y(v)).join(' ')}
          />
          <path
            stroke="var(--warn)"
            strokeWidth="3"
            vectorEffect="non-scaling-stroke"
            d={values
              .flatMap((v, i) =>
                v === 4095 || signal.mv[from + i] >= calibrationLimitMv
                  ? ['M' + x(from + i) + ' 1v4']
                  : [],
              )
              .join(' ')}
          />
          <path
            d={'M' + x(index) + ' 0V132'}
            stroke="var(--warn)"
            strokeWidth="1.8"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      <input
        type="range"
        aria-label="Window sample"
        min={from}
        max={to}
        value={index}
        onChange={(e) => set(Number(e.target.value))}
      />
      <div className="ko-row ko-caption">
        <span>
          Sample {index} · {(index * stepUs).toFixed(1)} µs nominal · ADC {signal.raw[index]} ·{' '}
          {outside ? 'outside range' : signal.mv[index] + ' mV'}
        </span>
        <button
          className="text-button"
          onClick={() => {
            set(128);
            if (zoomStart !== null) zoom(startAround(128));
          }}
        >
          Trigger at 128
        </button>
      </div>
      <div className="ko-row ko-caption">
        <span>
          Samples {from}–{to} · 12.8 µs apart nominally
        </span>
        <div className="ko-buttons">
          {zoomStart !== null && (
            <>
              <button className="button small" disabled={from === 0} onClick={() => shift(-128)}>
                Earlier
              </button>
              <button className="button small" disabled={to === 2047} onClick={() => shift(128)}>
                Later
              </button>
            </>
          )}
          <button
            className="button small"
            onClick={() => zoom(zoomStart === null ? startAround(index) : null)}
          >
            {zoomStart === null ? 'Zoom to sample' : 'Full window'}
          </button>
        </div>
      </div>
    </section>
  );
}
function Results({ value }: { value: Result }) {
  const { stem, report, files, scope } = value;
  const { audit, evidence } = report;
  return (
    <article className="ko-result diag-panel" aria-label="Visit comparison">
      <div className="ko-row">
        <div className={report.agreement ? 'ko-match' : 'ko-warn'} role="status">
          {report.agreement ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}{' '}
          {messages[audit.status]}
        </div>
        <small>{stem} · Unverified origin</small>
      </div>
      {audit.status === 'matched' && (
        <p>
          Detached GPIO10 idle {audit.idleMv} mV · 3 clean heartbeats ·{' '}
          {(audit.hostWindowMs / 1000).toFixed(3)} s between host prompts, including transfer
        </p>
      )}
      <hr />
      <h2>{outcomes[report.outcome]}</h2>
      {evidence && (
        <div className="ko-facts">
          <div>
            <small>Local peak</small>
            <strong>
              {evidence.peakGpio10Mv === null ? 'Unavailable' : evidence.peakGpio10Mv + ' mV'}
            </strong>
          </div>
          <div>
            <small>Samples acquired</small>
            <strong>{evidence.sampled.toLocaleString('en-US')}</strong>
          </div>
          <div>
            <small>Waveform saved</small>
            <strong>{evidence.savedWaveformSamples ? '2,048 samples' : 'Maximum only'}</strong>
          </div>
          <div>
            <small>VPW candidates</small>
            <strong>{scope?.trigger === null ? 'No window' : evidence.candidates.length}</strong>
          </div>
        </div>
      )}
      {report.warnings.map((warning, i) => (
        <p key={i} className="ko-note">
          {warning}
        </p>
      ))}
      {scope && scope.trigger !== null && (
        <>
          <p>
            Trigger at acquisition sample {scope.trigger.toLocaleString('en-US')} ·{' '}
            {evidence?.clippedOrOutsideRangeSamples} samples outside range or clipped
          </p>
          <WindowPlot signal={scope} />
          {evidence?.thresholds?.map((t) => (
            <p className="ko-counts" key={t.localMv}>
              <b>{t.localMv.toLocaleString('en-US')} mV</b> · {t.crossings} crossings ·{' '}
              {t.samplesAtOrAbove} samples at or above · longest run {t.longestRunSamples} · starts{' '}
              {t.startsHigh ? 'high' : 'low'}, ends {t.endsHigh ? 'high' : 'low'}
            </p>
          ))}
          {!!scope.frames.length && (
            <>
              <p>Scope file only · CRC-consistent candidates</p>
              <div className="ko-candidates">
                {evidence?.candidates.map((f) => (
                  <div key={f.windowIndex}>
                    <small>Index {f.windowIndex}</small> <code>{f.hex}</code>
                  </div>
                ))}
              </div>
              <VpwExplorer frames={scope.frames} origin="scope" />
            </>
          )}
        </>
      )}
      <p>{report.limits}</p>
      <div className="ko-row">
        <button
          type="button"
          className="button"
          onClick={() =>
            downloadFile(
              'wraith-key-on-private.json',
              JSON.stringify({ ...report, files }, null, 2) + '\n',
              'application/json',
            )
          }
        >
          <ArrowDownToLine size={15} /> Save private review
        </button>
        <small>Keep both originals. Saved data may include identifiers.</small>
      </div>
      <details>
        <summary>File sizes and SHA-256</summary>
        {Object.entries(files).map(([k, f]) => (
          <p key={k}>
            {k === 'scope' ? 'Scope' : 'Session log'} · {f.bytes.toLocaleString('en-US')} bytes
            <br />
            <code>{f.sha256 ?? 'Digest unavailable'}</code>
          </p>
        ))}
      </details>
    </article>
  );
}

function Desk() {
  const chooser = useRef<HTMLInputElement>(null);
  const [result, set] = useState<Result>();
  const [error, problem] = useState('');
  const [busy, loading] = useState(false);
  async function open(files: File[]) {
    if (!files.length) return;
    set(undefined);
    problem('');
    loading(true);
    try {
      set(await readSelected(files));
    } catch (e) {
      problem(
        e instanceof Error && e.name === 'Error'
          ? e.message
          : 'Unable to open a saved text file. Preserve the original and check that recording has ended.',
      );
    } finally {
      loading(false);
    }
  }
  return (
    <main className="field ko">
      <div className="field-brand">
        <WraithMark size={34} />
        <strong>WRAITH</strong>
        <span>
          <ShieldCheck size={14} /> Local files only
        </span>
      </div>
      <header className="field-header">
        <div>
          <h1>Key-on review</h1>
          <p>1997 Buick Riviera · Rev C · Passive input</p>
        </div>
      </header>
      <section className="ko-choose">
        <div>
          <strong>Compare a saved recording</strong>
          <p>
            Select the matching <b>.scope.txt</b> and <b>.visit.log</b> together from Records. A
            single file gives a partial review.
          </p>
        </div>
        <div className="ko-buttons">
          <input
            hidden
            type="file"
            accept=".txt,.log"
            ref={chooser}
            aria-label="Key-on files"
            multiple
            disabled={busy}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              void open(files);
            }}
          />
          <button
            type="button"
            disabled={busy}
            className="button primary"
            onClick={() => chooser.current?.click()}
          >
            <FileInput size={16} /> {busy ? 'Checking…' : 'Choose files'}
          </button>
          {(result || error) && (
            <button
              className="text-button"
              onClick={() => {
                set(undefined);
                problem('');
              }}
            >
              <X size={14} /> Clear
            </button>
          )}
        </div>
      </section>
      {error && (
        <p role="alert" className="ko-warn">
          {error}
        </p>
      )}
      {result ? (
        <Results value={result} />
      ) : (
        <section className="ko-guide">
          <h2>What the files can tell you</h2>
          <p>
            <b>Session log</b> records the detached idle check, the capture prompts and whether the
            recorder finished.
          </p>
          <p>
            <b>Scope file</b> contains the local input window or a timeout with a single maximum
            reading. A trigger can occur before key-on.
          </p>
          <p>
            <b>File agreement</b> means the session summary matches the saved readings. It cannot
            confirm a vehicle connection or identify a controller.
          </p>
        </section>
      )}
      <footer>Offline review only. This page cannot connect to hardware or send commands.</footer>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Desk />);
