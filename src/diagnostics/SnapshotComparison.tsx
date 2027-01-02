import { useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ChevronDown,
  FileInput,
  FlaskConical,
  RotateCcw,
  Search,
} from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import { snapshotOrder, snapshotSamples } from './linkSnapshot';
import { channelInfo } from './readings';
import { type SnapshotReading } from './snapshotReport';
import {
  comparisonCsv,
  deltaText,
  differenceText,
  diffSnapshots,
  openForComparison,
  selectSnapshot,
  trimText,
  valueText,
  type Diff,
  type DiffRow,
  type Selection,
} from './snapshotDiff';
import './snapshotDiff.css';

type Choice = 'Reference' | 'Comparison';
type Filter = 'All' | 'Changed' | 'Unchanged' | 'Missing' | 'Status';
const cases = {
  status: 'Status and oxygen changes',
  short: 'Partial second run',
  all: 'Same values twice',
};
const sample = (id: keyof typeof cases) =>
  selectSnapshot(
    snapshotSamples[id],
    null,
    'Synthetic · ' + (id === 'all' ? 'all 17 readings' : cases[id]),
    true,
  );
const actions: Filter[] = ['All', 'Changed', 'Unchanged', 'Missing', 'Status'];

function Picker({
  slot,
  record,
  enabled,
  onOpen,
}: {
  slot: Choice;
  record?: Selection;
  enabled: boolean;
  onOpen: (files: File[]) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <section
      className="compare-pick"
      aria-label={slot + ' input'}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (enabled) onOpen(Array.from(e.dataTransfer.files));
      }}
    >
      <div className="compare-flex">
        <span className="compare-key">
          {slot === 'Reference' ? 'A' : 'B'} · {slot}
        </span>
        <span>
          {record
            ? (record.report.complete ? 'Complete' : 'Partial') +
              ' · ' +
              record.report.recorded +
              '/17'
            : 'File needed'}
        </span>
      </div>
      <strong>{record?.label ?? 'Drop a closed .snapshot.tsv here'}</strong>
      {record?.sha256 && (
        <details>
          <summary>SHA-256 · {record.sha256.slice(0, 10)}…</summary>
          <code>{record.sha256}</code>
        </details>
      )}
      {record && !record.sha256 && (
        <small>
          {record.report.origin === 'synthetic' ? 'Synthetic example' : 'File hash unavailable'}
        </small>
      )}
      {!record && <small>One 17-channel run or a saved partial run</small>}
      <button
        className={slot === 'Comparison' ? 'button primary' : 'button'}
        type="button"
        disabled={!enabled}
        onClick={() => picker.current?.click()}
      >
        <FileInput size={15} />
        {slot === 'Reference' ? 'Choose reference' : 'Open comparison'}
      </button>
      <input
        hidden
        disabled={!enabled}
        ref={picker}
        type="file"
        accept=".tsv"
        aria-label={slot + ' snapshot'}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          onOpen(files);
        }}
      />
    </section>
  );
}

function SingleValue({ d }: { d?: SnapshotReading | null }) {
  return d ? (
    <span className="compare-value">
      {valueText(d)}
      {d.trimAvailable !== undefined && <small>{trimText(d)}</small>}
    </span>
  ) : (
    <span className="compare-empty">— Missing</span>
  );
}

function Original({ slot, d }: { slot: Choice; d: SnapshotReading | null }) {
  if (!d) return <div>{slot} · unavailable</div>;
  return (
    <div>
      <strong>
        {slot} · pair {d.index}
      </strong>
      <code>TX · {d.txHex}</code>
      <code>RX · {d.rxHex}</code>
      <p>{d.detail}</p>
      <p>
        {d.echoReleaseUs} µs release · {d.replyStartUs} µs start
        <br />
        {d.turnaroundUs} µs after echo · {d.maxPollGapUs} µs max polling gap
      </p>
    </div>
  );
}
function Row({ r }: { r: DiffRow }) {
  return (
    <details className="compare-channel" data-result={r.result} data-pid={r.id}>
      <summary className="compare-grid">
        <span className="compare-name">
          <code>{r.id}</code>
          {r.name}
        </span>
        <span className="compare-left">
          <SingleValue d={r.before} />
        </span>
        <span className="compare-right">
          <SingleValue d={r.after} />
        </span>
        <span className="compare-delta">
          {deltaText(r)}
          {r.availabilityChanged && <small>Trim availability changed</small>}
          {r.trimChange != null && r.trimChange !== 0 && (
            <small>Trim {differenceText(r.trimChange, '%')}</small>
          )}
        </span>
        <ChevronDown size={15} />
      </summary>
      <div className="compare-original">
        <Original slot="Reference" d={r.before} />
        <Original slot="Comparison" d={r.after} />
      </div>
    </details>
  );
}
function MonitorDiff({ diff }: { diff: Diff }) {
  const changes = diff.monitors?.filter((m) => m.changed);
  if (!changes)
    return (
      <div className="compare-callout">
        Monitor comparison unavailable. Both recordings need PID 01 with a recognized monitor
        layout.
      </div>
    );
  const a = diff.rows.at(-1)!.before!.readiness!;
  const b = diff.rows.at(-1)!.after!.readiness!;
  const changedLamp = a.mil !== b.mil || a.confirmedCount !== b.confirmedCount;
  return (
    <details className="compare-monitors" open={!!changes.length || changedLamp}>
      <summary>
        <span>
          Readiness · {changes.length} monitor {changes.length === 1 ? 'change' : 'changes'}
          {changedLamp && ' · Lamp or code count changed'}
        </span>
        <ChevronDown size={15} />
      </summary>
      <p>
        MIL {a.mil ? 'on' : 'off'} → {b.mil ? 'on' : 'off'} · confirmed count {a.confirmedCount} →{' '}
        {b.confirmedCount}. This does not identify any codes.
      </p>
      <ul>
        {diff.monitors!.map((m) => (
          <li key={m.name} data-changed={m.changed}>
            <span>{m.name}</span>
            <strong>
              {m.changed ? m.before + ' → ' : ''}
              {m.after}
            </strong>
          </li>
        ))}
      </ul>
    </details>
  );
}
function Results({ diff }: { diff: Diff }) {
  const [filter, choose] = useState<Filter>('All');
  const [search, find] = useState('');
  const prefix = 'wraith-' + diff.origin + '-comparison-private';
  const visible = diff.rows.filter(
    (r) =>
      (filter === 'All' ||
        (filter === 'Status' && r.format === 'status') ||
        (filter === 'Unchanged' && r.result === 'same') ||
        filter.toLowerCase() === r.result) &&
      (r.id + ' ' + r.name).toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <section className="compare-results" aria-label="Comparison results">
      <div className="compare-origin">
        {diff.origin === 'synthetic'
          ? 'Synthetic rehearsal · no vehicle'
          : 'Private files · origin unverified'}
        <span>Source 0x10 · B minus A</span>
      </div>
      <div className="compare-counts" role="status">
        {[
          [diff.paired, 'Paired'],
          [diff.changed, 'Changed'],
          [diff.unchanged, 'Unchanged'],
          [diff.missing, 'Missing pair'],
        ].map(([v, label]) => (
          <div key={label}>
            <b>{v}</b>
            <span>{label}</span>
          </div>
        ))}
      </div>
      {diff.sameFile && (
        <p className="compare-callout warn">
          The files are byte-identical. This comparison gives no independent evidence of a second
          run.
        </p>
      )}
      <div className="compare-index" aria-label="PID data comparison">
        {diff.rows.map((r) => (
          <span key={r.id} title={r.name + ' · ' + deltaText(r)} data-result={r.result}>
            {r.id}
          </span>
        ))}
      </div>
      <p>
        Only changes in the returned data bytes count. Timing differences are shown in each row.
        Percentages are compared in percentage points (pp).
      </p>
      <MonitorDiff diff={diff} />
      <div className="compare-flex">
        <div className="compare-filter">
          {actions.map((f) => (
            <button type="button" key={f} aria-pressed={filter === f} onClick={() => choose(f)}>
              {f}
            </button>
          ))}
        </div>
        <label className="compare-search">
          <Search size={14} />
          <input
            type="search"
            aria-label="Find channels"
            value={search}
            onChange={(e) => find(e.target.value)}
            placeholder="PID or channel"
          />
        </label>
      </div>
      <div className="compare-table">
        <div className="compare-grid compare-head">
          <b>Channel</b>
          <b>A · Reference</b>
          <b>B · Comparison</b>
          <b>Difference</b>
        </div>
        {!visible.length && <p className="compare-callout">No channels match these filters.</p>}
        {visible.map((r) => (
          <Row key={r.id} r={r} />
        ))}
      </div>
      <div className="compare-flex">
        <div className="button-row">
          <button
            className="button"
            type="button"
            onClick={() =>
              downloadFile(prefix + '.csv', comparisonCsv(diff), 'text/csv;charset=utf-8')
            }
          >
            <ArrowDownToLine size={15} />
            Comparison CSV
          </button>
          <button
            className="button"
            type="button"
            onClick={() =>
              downloadFile(
                prefix + '.json',
                JSON.stringify(diff, null, 2) + '\n',
                'application/json',
              )
            }
          >
            <ArrowDownToLine size={15} />
            Private comparison JSON
          </button>
        </div>
        <small>
          All 17 positions · original units ·{' '}
          {diff.origin === 'synthetic' ? 'synthetic' : 'file origin unverified'}
        </small>
      </div>
    </section>
  );
}

export default function SnapshotComparison({ initial }: { initial?: Selection }) {
  const [first, setA] = useState(initial);
  const [second, setB] = useState<Selection>();
  const [diff, setDiff] = useState<Diff>();
  const [scenario, choose] = useState<keyof typeof cases>('status');
  const [issue, error] = useState('');
  const [busy, wait] = useState(false);
  const [version, inc] = useState(0);
  const synthetic = (first ?? second)?.report.origin === 'synthetic';
  function pair(a?: Selection, b?: Selection) {
    setA(a);
    setB(b);
    error('');
    inc((n) => n + 1);
    setDiff(a && b ? diffSnapshots(a, b) : undefined);
  }
  async function open(slot: Choice, files: File[]) {
    if (!files.length || busy) return;
    const a = slot === 'Reference' ? undefined : first;
    const b = slot === 'Comparison' ? undefined : second;
    pair(a, b);
    wait(true);
    try {
      if (files.length !== 1) throw new Error('Choose a single .snapshot.tsv file for each side.');
      const item = await openForComparison(files[0]);
      if ((a ?? b) && (a ?? b)?.report.origin !== item.report.origin)
        throw new Error(
          'Synthetic examples stay separate from saved visits. Select Try rehearsal for two samples or reset to use a saved recording.',
        );
      if (slot === 'Reference') pair(item, b);
      else pair(a, item);
    } catch (e) {
      error(errorText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div className="compare" data-origin={synthetic ? 'synthetic' : 'file'}>
      <div className="compare-callout">
        <strong>
          {synthetic
            ? 'Synthetic rehearsal · no vehicle'
            : initial && first === initial
              ? 'Embedded reference · private recording'
              : 'Saved files only · unverified origin'}
        </strong>
        <span>
          {synthetic
            ? 'Practice data stays separate from saved visits. Reset to return to saved files.'
            : 'Source 0x10 · Compare files from the same vehicle and operating conditions. No file authenticates the controller.'}
        </span>
      </div>
      <div className="compare-picks">
        <Picker
          slot="Reference"
          record={first}
          enabled={!busy}
          onOpen={(files) => void open('Reference', files)}
        />
        <Picker
          slot="Comparison"
          record={second}
          enabled={!busy}
          onOpen={(files) => void open('Comparison', files)}
        />
      </div>
      <div className="compare-flex">
        <div className="button-row">
          <label className="compare-sample">
            Synthetic examples
            <select
              aria-label="Rehearsal choice"
              disabled={busy}
              value={scenario}
              onChange={(e) => choose(e.target.value as keyof typeof cases)}
            >
              {Object.entries(cases).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => pair(sample('all'), sample(scenario))}
          >
            <FlaskConical size={15} />
            Try rehearsal
          </button>
        </div>
        <button type="button" className="text-button" disabled={busy} onClick={() => pair(initial)}>
          <RotateCcw size={14} /> Reset comparison
        </button>
      </div>
      {busy && <p role="status">Checking the file…</p>}
      {issue && (
        <p role="alert" className="compare-callout warn">
          {issue}
        </p>
      )}
      {diff ? (
        <Results key={version} diff={diff} />
      ) : first ? (
        <section className="compare-baseline">
          <h2>Reference · {first.report.recorded} of 17 readings</h2>
          <p>Choose a second snapshot to see changes. Missing readings have no numeric value.</p>
          <div>
            {snapshotOrder.map((pid, i) => (
              <div key={pid} data-ref={channelInfo(pid).id}>
                <span>
                  <code>{channelInfo(pid).id}</code>
                  {channelInfo(pid).name}
                </span>
                <SingleValue d={first.report.readings[i]} />
              </div>
            ))}
          </div>
        </section>
      ) : (
        <p className="compare-callout">
          Choose a reference file to begin. Both files stay on this computer.
        </p>
      )}
    </div>
  );
}
