import { createRoot } from 'react-dom/client';
import { useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  ArrowDown,
  CheckCircle2,
  ChevronDown,
  FileInput,
  LockKeyhole,
  Radio,
  SlidersHorizontal,
} from 'lucide-react';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/exo-2/latin-600.css';
import '@fontsource/exo-2/latin-700.css';
import '../styles.css';
import './diagnostics.css';
import './field.css';
import './firstContact.css';
import './riviera.css';
import WraithMark from '../ui/WraithMark';
import { downloadFile, errorText } from '../ui/download';
import { DigitalInspection } from './DigitalTraceView';
import { digitalCsv } from './digitalTrace';
import VpwExplorer from './VpwExplorer';
import CodesView from './CodesView';
import SnapshotView from './SnapshotView';
import { parseSnapshot, snapshotOrder } from './linkSnapshot';
import { snapshotReport } from './snapshotReport';
import { categories, channelInfo, explainReading, type Category } from './readings';
import {
  readEvidence,
  channelRows,
  csvChannels,
  readAdditional,
  pastedFrames,
  type EvidencePair,
  type Additional,
} from './riviera';
import { octet } from './vpw';

declare const __RIVIERA__: {
  pair: EvidencePair;
  keyOn: boolean;
  snapshot?: { name: string; text: string; sha256: string; bytes: number };
};
const { pair, keyOn, snapshot } = __RIVIERA__;
const baseline = readEvidence(pair);
const { edge, result, request, hex, mask, gapUs, pids, source } = baseline;
const snapshotAtBuild = snapshot ? snapshotReport(parseSnapshot(snapshot.text)) : undefined;
const capturedStatus = snapshotAtBuild?.readings.find((d) => d.pid === 1)?.readiness;
const dateMatch = /^Riviera-(\d{4})(\d{2})(\d{2})-/.exec(pair.base);
const visitDate = dateMatch
  ? new Date(Date.UTC(+dateMatch[1], +dateMatch[2] - 1, +dateMatch[3])).toLocaleDateString(
      'en-US',
      { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' },
    )
  : '';
const ms = (us: number) => (us / 1000).toFixed(3);
const after = edge.later.at(-1)!;
const checks = [
  ['Reply source', '0x' + source, 'Address in the frame'],
  ['Advertised PIDs', String(pids.length), 'Mode 01 · first page'],
  ['Time after echo', ms(gapUs) + ' ms', 'From recorded edges'],
  ['Checksums', '2 passed', 'Discovery pair only'],
];
function moveTo(id: string) {
  const panel = document.getElementById(id);
  if (panel instanceof HTMLDetailsElement) panel.open = true;
  panel?.scrollIntoView({ block: 'start' });
}
function Overview() {
  return (
    <section className="rv-cover" aria-label="First reply">
      <div className="rv-header">
        <div>
          <p className="rv-kicker">
            <CheckCircle2 size={15} /> Matching reply captured
          </p>
          <h1>1997 Buick Riviera</h1>
          <p>Supercharged 3.8 L · L67 · J1850 VPW{visitDate && ' · ' + visitDate}</p>
        </div>
        <div className="rv-frames">
          <span>Request</span>
          <code>{request}</code>
          <span>Reply</span>
          <code>{hex}</code>
          <span>PID mask</span>
          <code>{mask.join(' ')}</code>
        </div>
      </div>
      <div className="rv-metrics">
        {checks.map(([name, value, detail]) => (
          <div key={name}>
            <span>{name}</span>
            <b>{value}</b>
            <small>{detail}</small>
          </div>
        ))}
      </div>
      <div className="rv-context">
        <div>
          <h2>The first request found {pids.length} available channels</h2>
          <p>
            {keyOn
              ? 'The operator reported the car connected with the ignition on and engine off. '
              : ''}
            The local echo ended before a separate response arrived. PID 00 reported availability
            only.
            {snapshotAtBuild
              ? ' A later, separate file contains ' + snapshotAtBuild.recorded + ' readings.'
              : ' This request contains no live sensor values or code list.'}
          </p>
        </div>
        <button type="button" className="button primary" onClick={() => moveTo('snapshot')}>
          <Activity size={16} />
          {snapshotAtBuild ? 'View saved readings' : 'Review a snapshot'}
        </button>
      </div>
      {capturedStatus && (
        <div className="rv-fault">
          <div>
            <strong>
              Saved visit · check-engine light commanded {capturedStatus.mil ? 'on' : 'off'}
            </strong>
            <p>
              {capturedStatus.confirmedCount} confirmed{' '}
              {capturedStatus.confirmedCount === 1 ? 'code' : 'codes'} reported. The snapshot
              provides a count only.
              {capturedStatus.monitors?.some((m) => m.status === 'incomplete') &&
                ' Incomplete monitors include ' +
                  capturedStatus.monitors
                    .filter((m) => m.status === 'incomplete')
                    .map((m) => m.name.toLowerCase())
                    .join(' and ') +
                  '.'}
            </p>
          </div>
          <button type="button" className="button" onClick={() => moveTo('codes')}>
            Review a code file
          </button>
        </div>
      )}
      <nav aria-label="Review sections">
        <button type="button" onClick={() => moveTo('channels')}>
          Channel map <ArrowDown size={14} />
        </button>
        <button type="button" onClick={() => moveTo('trace')}>
          Digital trace <ArrowDown size={14} />
        </button>
        <button type="button" onClick={() => moveTo('originals')}>
          Original files <ArrowDown size={14} />
        </button>
      </nav>
    </section>
  );
}
function Trace() {
  return (
    <details id="trace" className="saved-evidence link-review rv-section">
      <summary>
        <Radio size={16} />
        Digital trace · 01 00<span className="tag">{edge.samples.length} samples</span>
        <ChevronDown size={15} />
      </summary>
      <div className="diag-panel">
        <p>
          Digital levels only · unverified origin. SEND is active low and LISTEN is active high.
          Choose Later 1 to inspect the received data. The trace cannot verify loaded connector
          voltage or authenticate the sender.
        </p>
        <div className="digital">
          <DigitalInspection review={edge} />
        </div>
        <div className="rv-events">
          {[
            ['SEND began', edge.send.edges[0]],
            ['Echo ended', edge.echo.edges.at(-1)!],
            ['Reply began', after.edges[0]],
            ['Last reply edge', after.edges.at(-1)!],
          ].map(([label, ticks]) => (
            <div key={label}>
              <span>{label}</span>
              <code>{(Number(ticks) / edge.rate).toFixed(4)} µs</code>
            </div>
          ))}
        </div>
        <p className="fine-print">
          Times above come from the {edge.rate} MHz edge clock. The two-line result reported echo
          release at {result.lastEchoUs} µs and reply start at {result.startUs} µs. The two timing
          measurements agree within the recording tolerance.
        </p>
        <div className="button-row">
          <button
            type="button"
            className="button"
            onClick={() =>
              downloadFile(pair.base + '.probe.digital.csv', digitalCsv(edge), 'text/csv')
            }
          >
            <ArrowDownToLine size={14} />
            Save digital edges
          </button>
        </div>
      </div>
    </details>
  );
}
function OriginalFiles() {
  const records = [
    { name: pair.base + '.probe.txt', text: pair.inputs.summary, ...pair.files.summary },
    { name: pair.base + '.probe.log', text: pair.inputs.trace, ...pair.files.trace },
    ...(snapshot ? [snapshot] : []),
  ];
  return (
    <details id="originals" className="saved-evidence link-review rv-section">
      <summary>
        <LockKeyhole size={15} />
        Original files<span className="tag">Private</span>
        <ChevronDown size={15} />
      </summary>
      <div className="diag-panel">
        <p>
          These embedded copies remain unchanged when you open another file. SHA-256 values identify
          the bytes used to build this report.
        </p>
        {records.map((file) => (
          <div className="rv-file" key={file.name}>
            <div>
              <strong>{file.name}</strong>
              <p>{file.bytes} bytes · SHA-256</p>
              <code>{file.sha256}</code>
            </div>
            <button
              type="button"
              className="button"
              onClick={() => downloadFile(file.name, file.text, 'text/plain;charset=utf-8')}
            >
              <ArrowDownToLine size={14} />
              Save copy
            </button>
          </div>
        ))}
        <pre>{pair.inputs.summary}</pre>
      </div>
    </details>
  );
}

function ChannelMap() {
  const [group, select] = useState<Category | 'All'>('All');
  const [extra, set] = useState<Additional>();
  const [issue, error] = useState('');
  const [busy, wait] = useState(false);
  const [text, paste] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const [version, inc] = useState(0);
  const readings = useMemo(
    () => channelRows([...snapshotOrder], source, extra && !extra.excluded ? extra.frames : []),
    [extra],
  );
  const filled = readings.filter((r) => r.observations.length);
  function reset() {
    error('');
    set(undefined);
    inc((n) => n + 1);
  }
  async function get(files?: File[]) {
    if (busy || files?.length === 0) return;
    reset();
    wait(true);
    try {
      set(files ? await readAdditional(files) : pastedFrames(text));
    } catch (e) {
      error(errorText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <section
      id="channels"
      className="rv-section rv-map diag-panel"
      aria-label="Channels advertised by PID 00"
    >
      <div className="rv-flex">
        <h2>Advertised channels</h2>
        <button
          type="button"
          className="button"
          onClick={() =>
            downloadFile(
              'wraith-channel-map-private.csv',
              csvChannels(
                readings,
                source,
                extra && !extra.excluded ? extra.label : 'support-only',
              ),
              'text/csv;charset=utf-8',
            )
          }
        >
          <ArrowDownToLine size={14} />
          Channel CSV
        </button>
      </div>
      <p>
        These {pids.length} PIDs were set in the reply from 0x{source}. The shaded bits below were
        clear, including PID 20 for a further support page. Proprietary messages may exist outside
        this list.
      </p>
      <div className="rv-mask" aria-label="First 32 support bits">
        {mask.map((value, i) => (
          <div key={i}>
            <code>{value}</code>
            <span>{parseInt(value, 16).toString(2).padStart(8, '0')}</span>
            <div>
              {Array.from({ length: 8 }, (_, j) => i * 8 + j + 1).map((pid) => {
                const supported = pids.includes(pid);
                const label =
                  'PID ' +
                  octet(pid) +
                  ' · ' +
                  (pid === 32 ? 'Further support page' : channelInfo(pid).name) +
                  ' · ' +
                  (supported ? 'advertised' : 'not advertised');
                return (
                  <span key={pid} title={label} aria-label={label} data-active={supported}>
                    {octet(pid)}
                  </span>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <details className="rv-more">
        <summary>
          <SlidersHorizontal size={14} />
          Check another recording against this map
        </summary>
        <p>
          Choose a matching listener pair, a VPW result, ELM transcript, receiver log, SCOPE file,
          NDJSON frame export or plain hex. Use the separate snapshot panel for .snapshot.tsv.
        </p>
        <div className="button-row">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            <FileInput size={14} />
            Open recording
          </button>
          <input
            type="file"
            ref={file}
            multiple
            hidden
            disabled={busy}
            accept=".tsv,.txt,.json,.ndjson"
            aria-label="Other VPW recording"
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              void get(files);
            }}
          />
        </div>
        <label className="diag-field">
          Or paste full VPW bytes, one frame per line including the received CRC
          <textarea
            rows={3}
            value={text}
            disabled={busy}
            maxLength={524288}
            spellCheck={false}
            onChange={(e) => {
              reset();
              paste(e.target.value);
            }}
          />
        </label>
        <button
          type="button"
          className="button"
          disabled={busy || !text.trim()}
          onClick={() => void get()}
        >
          Inspect pasted frames
        </button>
      </details>
      {busy && <p role="status">Reading the file…</p>}
      {issue && (
        <p className="diag-caution" role="alert">
          {issue}
        </p>
      )}
      {extra ? (
        <div className="rv-extra">
          <div className="rv-flex">
            <strong>{extra.label}</strong>
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => {
                reset();
                paste('');
              }}
            >
              Clear recording
            </button>
          </div>
          <p>
            {extra.caution} {extra.frames.length} total frames. {filled.length} channels with
            eligible readings. Each value below is from the last valid matching reply in the
            additional recording.
          </p>
          {!extra.synthetic && (
            <VpwExplorer key={version} frames={extra.frames} origin={extra.origin} />
          )}
        </div>
      ) : (
        <p className="rv-note">
          Support map only · open another recording to compare values here. The snapshot panel stays
          independent.
        </p>
      )}
      <div className="snap-tabs" aria-label="Filter advertised channels">
        {(['All', ...categories] as const).map((c) => (
          <button type="button" key={c} onClick={() => select(c)} aria-pressed={group === c}>
            {c}
          </button>
        ))}
      </div>
      <div className="rv-channels">
        {readings
          .filter((r) => group === 'All' || group === r.category)
          .map((r) => {
            const f = r.observations.at(-1);
            return (
              <div key={r.pid} data-channel={r.id}>
                <code>{r.id}</code>
                <div>
                  <strong>{r.name}</strong>
                  <p>
                    {r.width} {r.width === 1 ? 'byte' : 'bytes'} · {r.unit ?? 'Status'}
                    {(r.pid === 20 || r.pid === 21) && ' + trim'}
                  </p>
                  {f && (
                    <div className="rv-value">
                      {explainReading(f)}
                      <code>{f.hex}</code>
                      <p>
                        {r.observations.length} matching{' '}
                        {r.observations.length === 1 ? 'frame' : 'frames'}
                      </p>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
      </div>
    </section>
  );
}

function Riviera() {
  return (
    <main className="field riviera">
      <div className="field-brand">
        <WraithMark size={34} />
        <strong>WRAITH</strong>
        <span>
          <LockKeyhole size={14} />
          Private · offline review
        </span>
      </div>
      <Overview />
      <SnapshotView standalone startup={{ report: snapshotAtBuild }} />
      <CodesView />
      <ChannelMap />
      <Trace />
      <OriginalFiles />
      <footer>
        This local report contains private recordings. Exported copies can include identifying
        bytes. It never accesses a car, writes settings or opens a serial device.
      </footer>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Riviera />);
