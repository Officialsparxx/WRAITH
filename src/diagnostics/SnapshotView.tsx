import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  ChevronDown,
  FileInput,
  FlaskConical,
  ListFilter,
  ShieldCheck,
} from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import { parseSnapshot, readSnapshot, snapshotOrder, snapshotSamples } from './linkSnapshot';
import { categories, channelInfo, type Category } from './readings';
import {
  snapshotReport,
  snapshotCsv,
  type SnapshotReading,
  type SnapshotReport,
} from './snapshotReport';
import { octet } from './vpw';
import './snapshot.css';

const cases = { all: 'All 17 pairs', short: 'Partial · 3 pairs', status: 'MIL on · 2 codes' };
type Scenario = keyof typeof cases;
const format = (n: number, precision = 3) => String(Number(n.toFixed(precision)));
const ms = (us: number) => (us / 1000).toFixed(3) + ' ms';

export function unitValue(value: number, unit: string, us: boolean) {
  if (us) {
    if (unit === '°C') return [format((value * 9) / 5 + 32, 1), '°F'];
    if (unit === 'km/h') return [format(value / 1.609344, 1), 'mph'];
    if (unit === 'kPa') return [format(value / 6.894757293168, 2), 'psia'];
    if (unit === 'g/s') return [format((value * 60) / 453.59237, 3), 'lb/min'];
  }
  return [format(value, unit === '%' ? 2 : 3), unit];
}
function Reading({ row, us }: { row: SnapshotReading; us: boolean }) {
  if (row.value !== null && row.unit) {
    const [v, u] = unitValue(row.value, row.unit, us);
    return (
      <>
        <b>{v}</b> <span>{u}</span>
        {row.trimAvailable !== undefined && (
          <small>
            {row.trimAvailable
              ? 'Trim ' + format(row.trimPercent!, 3) + '%'
              : 'Trim unavailable · FF'}
          </small>
        )}
      </>
    );
  }
  if (row.readiness)
    return (
      <>
        <b className={row.readiness.mil ? 'snap-warn' : ''}>
          MIL {row.readiness.mil ? 'on' : 'off'}
        </b>{' '}
        <small>{row.readiness.confirmedCount} confirmed</small>
      </>
    );
  if (row.fuel)
    return (
      <>
        {row.fuel.map((v, i) => (
          <small key={i}>
            System {i + 1} · {v}
          </small>
        ))}
      </>
    );
  if (row.standard)
    return (
      <>
        {row.standard} <small>0x{row.dataHex}</small>
      </>
    );
  if (row.sensors)
    return (
      <>
        {row.sensors
          .filter((s) => s.present)
          .map((s) => s.label)
          .join(' · ') || 'No presence bits set'}
      </>
    );
  return <>{row.dataHex}</>;
}

function Readiness({ row }: { row?: SnapshotReading }) {
  const status = row?.readiness;
  if (!status)
    return (
      <div className="snap-info">
        Readiness unavailable · PID 01 was not recorded. Check-engine light and fault count are
        unknown.
      </div>
    );
  const list = status.monitors;
  const active = list?.filter((m) => m.status !== 'unsupported') ?? [];
  const complete = active.filter((m) => m.status === 'complete').length;
  return (
    <section className="snap-readiness" aria-label="Readiness since codes were cleared">
      <div className="snap-flex">
        <strong>Readiness since codes were cleared</strong>
        <span className={active.length !== complete || status.mil ? 'snap-warn' : ''}>
          {active.length
            ? complete + ' of ' + active.length + ' supported monitors complete'
            : 'No supported monitor count'}
        </span>
      </div>
      <p>
        Check-engine light commanded{' '}
        <b className={status.mil ? 'snap-warn' : ''}>{status.mil ? 'on' : 'off'}</b> ·{' '}
        {status.confirmedCount} confirmed {status.confirmedCount === 1 ? 'code' : 'codes'}. PID 01
        gives a count only.
      </p>
      {list ? (
        <ul>
          {list.map(({ name, status }) => (
            <li key={name} data-status={status}>
              <span>{name}</span>
              <b>{status}</b>
            </li>
          ))}
        </ul>
      ) : (
        <p className="snap-warn">
          Unexpected monitor layout. Spark-ignition names withheld. Check the raw bytes.
        </p>
      )}
    </section>
  );
}

function Pair({ row, synthetic }: { row: SnapshotReading; synthetic: boolean }) {
  return (
    <div className="snap-pair">
      <div className="snap-flex">
        <strong>
          Pair {row.index} · {synthetic ? 'Synthetic' : 'Origin unverified'}
        </strong>
        <span>
          <ShieldCheck size={13} /> Both CRCs valid
        </span>
      </div>
      <div className="snap-wire">
        <span>Request</span>
        <code>{row.txHex}</code>
        <span>Reply</span>
        <code>{row.rxHex}</code>
        <span>Data</span>
        <code>{row.dataHex}</code>
      </div>
      <p>{row.detail}</p>
      <dl>
        {[
          ['Echo release', row.echoReleaseUs],
          ['Reply start', row.replyStartUs],
          ['After echo', row.turnaroundUs],
          ['Max polling gap', row.maxPollGapUs],
        ].map(([title, v]) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{v} µs</dd>
          </div>
        ))}
      </dl>
      <p>
        Times start over for each request. The file contains no shared clock or digital edge log.
      </p>
    </div>
  );
}

const groups = ['All', ...categories] as const;
function SnapshotResult({ report }: { report: SnapshotReport }) {
  const [filter, select] = useState<'All' | Category>('All');
  const [us, units] = useState(false);
  const [expanded, expand] = useState<number[]>([]);
  const synthetic = report.origin === 'synthetic';
  const { complete, recorded, expected, readings } = report;
  const status = readings.find((d) => d.pid === 1);
  const prefix =
    'wraith-' + report.origin + '-' + (complete ? 'full' : 'partial') + '-snapshot-private';
  const all = snapshotOrder.map((pid, i) => ({ pid, info: channelInfo(pid), row: readings[i] }));
  const visible = all.filter((o) => filter === 'All' || o.info.category === filter);
  const presence = readings.find((d) => d.pid === 0x13)?.sensors;
  return (
    <div className="snap-result" data-origin={report.origin}>
      <div className="snap-summary">
        <div>
          <strong className="snap-origin">
            {synthetic ? 'Synthetic snapshot · no vehicle' : 'Saved snapshot · origin unverified'}
          </strong>
          <h3 role="status">
            {complete ? 'Complete' : 'Partial'} · {recorded} of {expected} pairs
          </h3>
          <p>Mode 01 · source 0x10 · request order, sizes, CRCs and timing checked</p>
        </div>
        <div className="snap-ruler" aria-label="Request progress">
          {all.map(({ pid, info, row }) => (
            <span
              key={pid}
              data-present={!!row}
              title={info.name + ' · ' + (row ? 'Recorded' : 'Missing')}
            >
              {octet(pid)}
            </span>
          ))}
        </div>
      </div>
      {!complete && (
        <p className="snap-warn">
          {expected - recorded} missing · first absent PID {report.missingPidsHex[0]}. A valid
          prefix cannot tell us why recording stopped.
        </p>
      )}
      <div className="snap-metrics">
        {[0x0c, 0x05, 0x11, 0x0b].map((pid) => {
          const row = readings.find((d) => d.pid === pid);
          return (
            <div key={pid}>
              <span>{channelInfo(pid).name}</span>
              <div>{row ? <Reading row={row} us={us} /> : <span>— Missing</span>}</div>
            </div>
          );
        })}
      </div>
      <Readiness row={status} />
      <div className="snap-flex snap-toolbar">
        <div className="snap-tabs" aria-label="Channel groups">
          {groups.map((name) => (
            <button
              type="button"
              key={name}
              aria-pressed={filter === name}
              onClick={() => select(name)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="snap-tabs" aria-label="Display units">
          {['Metric', 'US'].map((name, i) => (
            <button type="button" key={name} aria-pressed={us === !!i} onClick={() => units(!!i)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="snap-flex snap-caption">
        <span>
          <ListFilter size={13} /> {visible.length} channels · open a row to inspect bytes and
          timing
        </span>
        {visible.some(({ row }) => row) && (
          <button
            type="button"
            className="text-button"
            onClick={() =>
              expand(expanded.length ? [] : visible.filter((o) => o.row).map((o) => o.pid))
            }
          >
            {expanded.length ? 'Collapse pairs' : 'Show all pairs'}
          </button>
        )}
      </div>
      <div className="snap-list">
        {visible.map(({ pid, info, row }) => {
          const open = expanded.includes(pid);
          const inconsistent =
            (pid === 0x14 || pid === 0x15) && presence && !presence[pid - 0x14].present;
          return (
            <div key={pid} className="snap-line" data-pid={info.id} data-recorded={!!row}>
              <button
                type="button"
                className="snap-row"
                disabled={!row}
                aria-expanded={row ? open : undefined}
                onClick={() =>
                  expand(open ? expanded.filter((p) => p !== pid) : [...expanded, pid])
                }
              >
                <code>{info.id}</code>
                <span>
                  {info.name}
                  {inconsistent && row && (
                    <small className="snap-warn">PID 13 did not flag this sensor</small>
                  )}
                </span>
                <span className="snap-value">
                  {row ? (
                    <Reading row={row} us={us} />
                  ) : (
                    <>
                      — <small>Missing</small>
                    </>
                  )}
                </span>
                <span className="snap-time">{row ? ms(row.turnaroundUs) : '—'}</span>
                {row && <ChevronDown size={14} />}
              </button>
              {open && row && <Pair row={row} synthetic={synthetic} />}
            </div>
          );
        })}
      </div>
      <div className="snap-info">
        Reply after echo · {ms(report.minTurnaroundUs)}
        {report.minTurnaroundUs !== report.maxTurnaroundUs
          ? ' – ' + ms(report.maxTurnaroundUs)
          : ''}{' '}
        · maximum polling gap {report.maxPollGapUs} µs. These are sequential readings. File checks
        cannot establish an engine state, controller identity or sensor health.
      </div>
      <div className="button-row">
        <button
          type="button"
          className="button"
          onClick={() =>
            downloadFile(prefix + '.csv', snapshotCsv(report), 'text/csv;charset=utf-8')
          }
        >
          <ArrowDownToLine size={15} /> Snapshot CSV
        </button>
        <button
          type="button"
          className="button"
          onClick={() =>
            downloadFile(
              prefix + '.json',
              JSON.stringify(report, null, 2) + '\n',
              'application/json',
            )
          }
        >
          <ArrowDownToLine size={15} /> Private snapshot JSON
        </button>
        <span className="fine-print">
          Original units and raw frames · {synthetic ? 'synthetic' : 'unverified file'}
        </span>
      </div>
    </div>
  );
}

export default function SnapshotView({
  busy = false,
  standalone = false,
  startup,
}: {
  busy?: boolean;
  standalone?: boolean;
  startup?: { report?: SnapshotReport; issue?: string };
}) {
  const file = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDetailsElement>(null);
  const [report, set] = useState(startup?.report);
  const [issue, error] = useState(startup?.issue ?? '');
  const [loading, wait] = useState(false);
  const [scenario, choose] = useState<Scenario>('all');
  const [session, increment] = useState(0);
  const disabled = busy || loading;
  useEffect(() => {
    if (location.hash === '#snapshot' && box.current) {
      box.current.open = true;
      box.current.scrollIntoView({ block: 'start' });
    }
  }, []);
  function reset() {
    set(undefined);
    error('');
    increment((n) => n + 1);
  }
  async function open(files: File[]) {
    if (disabled || !files.length) return;
    reset();
    wait(true);
    try {
      if (files.length !== 1)
        throw new Error('Choose a single .snapshot.tsv. Keep its engineering log separate.');
      set(snapshotReport(await readSnapshot(files[0])));
    } catch (e) {
      error(errorText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className="saved-evidence link-review snapshot-box"
      id="snapshot"
      ref={box}
      open={standalone || undefined}
    >
      <summary>
        <Activity size={16} />
        Mode 01 snapshot{' '}
        <span className="tag">
          {report
            ? (report.origin === 'synthetic' ? 'Synthetic · ' : '') + report.recorded + '/17'
            : '17 channels'}
        </span>
        <ChevronDown size={14} />
      </summary>
      <section
        className="diag-panel"
        aria-label="Snapshot file review"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void open(Array.from(e.dataTransfer.files));
        }}
      >
        <p className="fine-print">
          Open one completed .snapshot.tsv or a saved partial run. Every reading needs its own
          reply. This viewer sends no requests.
        </p>
        <div className="diag-row snap-controls">
          <button
            type="button"
            className="button primary"
            disabled={disabled}
            onClick={() => file.current?.click()}
          >
            <FileInput size={15} />
            Open snapshot
          </button>
          <input
            ref={file}
            type="file"
            hidden
            disabled={disabled}
            aria-label="Snapshot TSV file"
            accept=".tsv"
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              void open(files);
            }}
          />
          <label className="diag-field">
            Synthetic rehearsal
            <select
              disabled={disabled}
              value={scenario}
              onChange={(e) => choose(e.target.value as Scenario)}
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
            disabled={disabled}
            onClick={() => {
              reset();
              set(snapshotReport(parseSnapshot(snapshotSamples[scenario], true)));
            }}
          >
            <FlaskConical size={15} />
            Try snapshot
          </button>
          {startup?.report && startup.report !== report && (
            <button
              type="button"
              className="button"
              disabled={disabled}
              onClick={() => {
                reset();
                set(startup.report);
              }}
            >
              Restore original snapshot
            </button>
          )}
          {(report || issue) && (
            <button type="button" className="text-button" disabled={disabled} onClick={reset}>
              Clear snapshot
            </button>
          )}
        </div>
        {loading && <p role="status">Checking file…</p>}
        {issue && (
          <p role="alert" className="diag-caution">
            Snapshot rejected · {issue}
          </p>
        )}
        {startup?.report && report && startup.report !== report && (
          <p role="status" className="diag-caution">
            Viewing a different recording. Use Restore original snapshot to return to the opening
            file.
          </p>
        )}
        {report && <SnapshotResult key={session} report={report} />}
      </section>
    </details>
  );
}
