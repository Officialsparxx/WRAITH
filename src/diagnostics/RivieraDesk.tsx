import { useState, useRef, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDownToLine,
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  Code2,
  Columns2,
  FlaskConical,
  LockKeyhole,
  ScanLine,
  SquareActivity,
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
import WraithMark from '../ui/WraithMark';
import { downloadFile } from '../ui/download';
import { DigitalInspection } from './DigitalTraceView';
import { type EvidencePair, readEvidence } from './riviera';
import { snapshotCsv, type SnapshotReading } from './snapshotReport';
import { selectSnapshot, trimText, valueText } from './snapshotDiff';
import { unitValue } from './SnapshotView';
import SnapshotComparison from './SnapshotComparison';
import PinReviewPanel, { PinResult, type Capture } from './PinReviewPanel';
import { inspectLog } from './linkPinLog';
import { FieldInspector, OtherFrames } from './FieldInspector';
import CodesView from './CodesView';
import VpwExplorer from './VpwExplorer';
import { manualFrames } from './frameArchive';
import WriteLab from './WriteLabView';
import './rivieraDesk.css';

declare const __DESK__: { probe: EvidencePair; run: EvidencePair };
const { probe, run } = __DESK__;
const discovery = readEvidence(probe);
const reference = selectSnapshot(
  run.inputs.summary,
  run.files.summary.sha256,
  run.base + '.snapshot.tsv',
);
const report = reference.report;
const original: Capture = {
  name: run.base + '.snapshot.log',
  raw: run.inputs.trace,
  hashes: { log: run.files.trace.sha256, tsv: run.files.summary.sha256 },
  review: inspectLog('snapshot', run.inputs.trace, run.inputs.summary),
};
const status = report.readings.find((row) => row.pid === 1)?.readiness;
if (
  !status ||
  !report.complete ||
  original.review.origin !== 'unverified-file' ||
  original.review.status !== 'closed' ||
  original.review.aligned !== report.readings.length ||
  !original.review.tableMatches
)
  throw new Error('This desk requires the original complete reference and its matching trace.');
const monitor = status.monitors?.filter((x) => x.status !== 'unsupported');
const pending = monitor?.filter((x) => x.status === 'incomplete').map((m) => m.name);
const count = status.confirmedCount,
  lit = status.mil;
const when = run.base.slice(8, 16);
const date = new Date(
  Date.UTC(+when.slice(0, 4), +when.slice(4, 6) - 1, +when.slice(6)),
).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const frameData = manualFrames(
  [discovery.request, discovery.hex, ...report.readings.flatMap((d) => [d.txHex, d.rxHex])].join(
    '\n',
  ),
);
const tabs = {
  visit: ['Visit', CalendarDays],
  stored: ['Stored codes', ScanLine],
  compare: ['Compare', Columns2],
  trace: ['Digital traces', SquareActivity],
  frames: ['VPW frames', Code2],
  write: ['Write rehearsal', FlaskConical],
} as const;
type Tab = keyof typeof tabs;
const tabFromHash = () => {
  const key = location.hash.slice(1);
  return Object.hasOwn(tabs, key) ? (key as Tab) : 'visit';
};
function file(text: string, name: string, mime = 'text/plain') {
  downloadFile(name, text, mime);
}
function Unit({ d, us }: { d: SnapshotReading; us: boolean }) {
  if (us && d.value !== null && d.unit && ['°C', 'km/h', 'kPa', 'g/s'].includes(d.unit)) {
    const [n, u] = unitValue(d.value, d.unit, true);
    return (
      <strong>
        {n} {u}
      </strong>
    );
  }
  return (
    <strong>
      {valueText(d)}
      {d.trimAvailable !== undefined && <small>{trimText(d)}</small>}
    </strong>
  );
}
function Start({ go, pins }: { go: (t: Tab) => void; pins: (where: number) => void }) {
  const [us, units] = useState(false);
  const [mode, change] = useState<'value' | 'bytes'>('value');
  const [search, find] = useState('');
  const visible = report.readings.filter((d) =>
    (d.id + ' ' + d.name).toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div className="visit-start">
      <div className="visit-intro">
        <section className="visit-alert" data-warning={lit || count > 0}>
          <div className="visit-flex">
            <span className="visit-kicker">Engine computer · PID 01</span>
            <b>Check-engine light {lit ? 'requested' : 'not requested'}</b>
          </div>
          <h2>
            {count} confirmed {count === 1 ? 'code' : 'codes'} reported
          </h2>
          <p>
            {count
              ? 'The snapshot gives a count only. The code number is still unknown.'
              : 'This count only covers the status request.'}{' '}
            Preserve the saved evidence before considering any change.
          </p>
          <button className="button primary" type="button" onClick={() => go('stored')}>
            <ScanLine size={15} />
            Review a stored-code file
          </button>
        </section>
        <section className="visit-good">
          <div>
            <span className="visit-kicker">Mode 01 · source 0x{discovery.source}</span>
            <h2>
              {report.recorded} of {discovery.pids.length} readings
            </h2>
            <p>
              One discovery request, then one reply per advertised channel. Both digital traces
              agree with the files.
            </p>
          </div>
          <div className="visit-mask" aria-label="Mode 01 availability mask">
            {Array.from({ length: 32 }, (_, i) => (
              <i
                key={i}
                data-set={discovery.pids.includes(i + 1)}
                title={'PID ' + (i + 1).toString(16).padStart(2, '0').toUpperCase()}
              />
            ))}
          </div>
          <button className="visit-link" type="button" onClick={() => pins(-1)}>
            Discovery · {discovery.mask.join(' ')}
            <ChevronRight size={15} />
          </button>
        </section>
        <section>
          <span className="visit-kicker">Readiness</span>
          <h2>
            {monitor && pending
              ? monitor.length - pending.length + ' of ' + monitor.length + ' complete'
              : 'Layout unavailable'}
          </h2>
          <div className="visit-monitor" aria-label="Supported monitors">
            {monitor?.map((m) => (
              <i key={m.name} data-state={m.status} title={m.name + ' · ' + m.status} />
            ))}
          </div>
          <p>
            {pending?.length
              ? 'Incomplete checks include ' + pending.join(' and ').toLowerCase() + '. '
              : ''}
            Readiness alone cannot identify a failed part.
          </p>
          <button type="button" className="visit-link" onClick={() => pins(16)}>
            Check status byte {report.readings[16].dataHex.slice(0, 2)}
            <ChevronRight size={15} />
          </button>
        </section>
      </div>
      <div className="visit-flex visit-heading">
        <div>
          <h2>Recorded channels</h2>
          <p>Sequential, engine off. Select a row for its SEND, echo and reply.</p>
        </div>
        <div className="visit-tools">
          <div>
            <button
              type="button"
              aria-pressed={mode === 'value' && !us}
              onClick={() => {
                units(false);
                change('value');
              }}
            >
              Metric
            </button>
            <button
              type="button"
              aria-pressed={mode === 'value' && us}
              onClick={() => {
                units(true);
                change('value');
              }}
            >
              US
            </button>
            <button type="button" aria-pressed={mode === 'bytes'} onClick={() => change('bytes')}>
              Raw bytes
            </button>
          </div>
          <input
            type="search"
            aria-label="Filter visit channels"
            placeholder="Filter by PID or name"
            value={search}
            onChange={(e) => find(e.target.value)}
          />
        </div>
      </div>
      <div className="visit-data" data-raw={mode === 'bytes'}>
        {visible.map((d) => (
          <button key={d.id} type="button" data-channel={d.id} onClick={() => pins(d.index - 1)}>
            <code>{d.id}</code>
            <span>{d.name}</span>
            {mode === 'bytes' ? <code>{d.rxHex}</code> : <Unit d={d} us={us} />}
            <ArrowUpRight size={14} />
          </button>
        ))}
        {!visible.length && <p>No readings match this search.</p>}
      </div>
      <div className="visit-flex">
        <div className="button-row">
          <button
            className="button"
            type="button"
            onClick={() =>
              file(
                snapshotCsv(report),
                run.base + '.snapshot.private.csv',
                'text/csv;charset=utf-8',
              )
            }
          >
            <ArrowDownToLine size={15} />
            All readings CSV
          </button>
          <button
            className="button"
            type="button"
            onClick={() =>
              file(
                JSON.stringify(report, null, 2) + '\n',
                run.base + '.snapshot.private.json',
                'application/json',
              )
            }
          >
            <ArrowDownToLine size={15} />
            Private JSON
          </button>
        </div>
        <p>Exports retain the original units and all 17 positions.</p>
      </div>
      <details className="visit-sources">
        <summary>Source files and checksums</summary>
        <p>
          Save a private copy of a recording. Keep the original operator notes alongside it. A hash
          checks file equality only.
        </p>
        {[probe, run].flatMap((p) =>
          ['summary', 'trace'].map((k) => {
            const key = k as 'summary' | 'trace',
              name =
                p.base +
                (p === probe ? '.probe.' : '.snapshot.') +
                (key === 'trace' ? 'log' : p === probe ? 'txt' : 'tsv');
            return (
              <div key={name}>
                <button
                  className="visit-link"
                  type="button"
                  onClick={() => file(p.inputs[key], name)}
                >
                  <ArrowDownToLine size={14} />
                  {name}
                </button>
                <code>{p.files[key].sha256}</code>
              </div>
            );
          }),
        )}
      </details>
    </div>
  );
}

function Expand({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const d = box.current?.querySelector('details');
    if (d) d.open = true;
  }, []);
  return <div ref={box}>{children}</div>;
}
function Desk() {
  const [page, select] = useState<Tab>(tabFromHash);
  const [trace, setTrace] = useState<number | null>(null);
  const [version, key] = useState(0);
  const [archive, show] = useState(true);
  const [visited, mark] = useState<Set<Tab>>(() => new Set<Tab>([page]));
  useEffect(() => {
    function navigate() {
      const next = tabFromHash();
      select(next);
      mark((s) => new Set(s).add(next));
      window.scrollTo(0, 0);
    }
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  function go(tab: Tab) {
    if (location.hash !== '#' + tab) location.hash = tab;
    else window.scrollTo(0, 0);
  }
  function pins(index: number) {
    setTrace(index);
    key((n) => n + 1);
    go('trace');
  }
  return (
    <main className="field visit-app">
      <div className="field-brand">
        <WraithMark size={34} />
        <strong>WRAITH</strong>
        <span>
          <LockKeyhole size={14} />
          Private · offline
        </span>
      </div>
      <header className="field-header">
        <div>
          <h1>Riviera diagnostics</h1>
          <p>1997 Buick Riviera · 3.8 L supercharged · J1850 VPW</p>
        </div>
        <div className="visit-date">
          {date}
          <small>Saved visit · parked, key on, engine off</small>
        </div>
      </header>
      <nav aria-label="Diagnostic tools" className="visit-nav">
        {(Object.keys(tabs) as Tab[]).map((t) => {
          const [name, Icon] = tabs[t];
          return (
            <button
              type="button"
              aria-current={page === t ? 'page' : undefined}
              key={t}
              onClick={() => go(t)}
            >
              <Icon size={16} />
              {name}
            </button>
          );
        })}
      </nav>
      <section hidden={page !== 'visit'} aria-label="Saved visit">
        <Start go={go} pins={pins} />
      </section>
      <section hidden={page !== 'stored'} aria-label="Stored-code tool">
        <div className="visit-tip">
          <strong>One separate file per attempt</strong>
          <p>
            A saved .codes.tsv shows one response fragment. No Mode 03 result is included in the
            January 2 visit. No request is sent from this page.
          </p>
          <button
            type="button"
            className="visit-link"
            onClick={() => {
              setTrace(null);
              go('trace');
            }}
          >
            Have a .codes.log instead or want to check both files?
            <ChevronRight size={15} />
          </button>
        </div>
        {visited.has('stored') && <CodesView standalone />}
      </section>
      <section hidden={page !== 'compare'} aria-label="Compare snapshots">
        {visited.has('compare') && <SnapshotComparison initial={reference} />}
      </section>
      <section hidden={page !== 'trace'} aria-label="Digital trace tools">
        <div className="visit-traces">
          <div className="visit-tools">
            <div>
              <button type="button" aria-pressed={trace === null} onClick={() => setTrace(null)}>
                New recording
              </button>
              <button type="button" aria-pressed={trace === -1} onClick={() => setTrace(-1)}>
                Saved discovery
              </button>
              <button
                type="button"
                aria-pressed={trace !== null && trace >= 0}
                onClick={() => setTrace(0)}
              >
                Saved snapshot
              </button>
            </div>
          </div>
          <div hidden={trace !== null}>{visited.has('trace') && <PinReviewPanel />}</div>
          {trace === -1 && (
            <section className="visit-probe digital" aria-label="Discovery digital evidence">
              <div className="visit-tip">
                <strong>One support request · source 0x{discovery.source}</strong>
                <p>{discovery.hex}</p>
                <p>
                  {discovery.pids.length} advertised channels ·{' '}
                  {(discovery.gapUs / 1000).toFixed(4)} ms after echo. Pin levels are digital
                  observations. No connector voltage or controller identity is established.
                </p>
              </div>
              <DigitalInspection review={discovery.edge} />
            </section>
          )}
          {trace !== null && trace >= 0 && (
            <div className="pin-desk">
              <PinResult key={version} item={original} startIndex={trace} />
            </div>
          )}
        </div>
      </section>
      <section hidden={page !== 'frames'} aria-label="VPW file tools">
        <div className="visit-tools">
          <div>
            <button type="button" aria-pressed={archive} onClick={() => show(true)}>
              Saved visit
            </button>
            <button type="button" aria-pressed={!archive} onClick={() => show(false)}>
              Inspect other frames
            </button>
          </div>
        </div>
        <div hidden={!archive}>
          <div className="visit-tip">
            <strong>{frameData.frames.length} raw frames · two saved sessions</strong>
            <p>
              Discovery first, then the snapshot. Each pair contributes the SEND request and the
              separate response. Echoes are excluded. Each request had a separate clock, so no
              timestamps were inferred.
            </p>
          </div>
          {visited.has('frames') && (
            <div className="diag-panel visit-frames">
              <FieldInspector archive={frameData} origin="saved-visit" />
              <VpwExplorer {...frameData} />
            </div>
          )}
        </div>
        <div hidden={archive}>{visited.has('frames') && <OtherFrames />}</div>
      </section>
      <section hidden={page !== 'write'} aria-label="Simulation tools">
        <div className="visit-tip">
          <strong>Simulation only · zero vehicle commands</strong>
          <p>
            Practice with an invented controller. The Riviera observations are kept out of these
            exercises. The successful visit transmitted diagnostic read requests only.
          </p>
        </div>
        {visited.has('write') && (
          <Expand>
            <WriteLab />
          </Expand>
        )}
        <details className="visit-sources">
          <summary>Before considering a real change</summary>
          <p>
            Keep the original fault, freeze and readiness evidence. Identify the exact controller
            and software, establish the supported service and verify the loaded electrical
            interface. No acquisition or programming method has been validated here.
          </p>
          <p>
            Configuration, outputs and programming need separate test plans, stable power,
            independent readback and a demonstrated recovery path on suitable bench equipment. A
            simulated recovery cannot establish a real one.
          </p>
        </details>
      </section>
      <footer>
        The saved visit stays separate from new files and examples. This page has no serial access,
        clear function or vehicle write path. Keep the page and its exports private.
      </footer>
    </main>
  );
}
for (const kind of ['dragover', 'drop']) document.addEventListener(kind, (e) => e.preventDefault());
createRoot(document.getElementById('root')!).render(<Desk />);
