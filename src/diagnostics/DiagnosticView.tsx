import { useState, type ReactNode } from 'react';
import {
  Activity,
  ArrowDownToLine,
  Cable,
  Clock3,
  FileJson,
  Gauge,
  ShieldCheck,
} from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import { isDesktop, saveArtifact } from '../native';
import CoveragePanel from './CoveragePanel';
import SerialPreview from './SerialPreview';
import { ImportLog, Rehearsal, Trouble } from './Controls';
import {
  hex,
  observationsCsv,
  protocolName,
  segments,
  signal,
  statusName,
  suggestedCheck,
  toLog,
  toNdjson,
} from './session';
import type { Diagnostics } from './useDiagnostics';
import type { Capture, Observation } from './types';

const reading = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: 3 });
const seconds = (ms: number) => (ms / 1000).toFixed(3).replace(/\.?0+$/, '') + ' s';

function sourceName(c: Capture) {
  if (c.header.provenance === 'scripted-replay')
    return c.origin === 'import' ? 'Imported rehearsal' : 'Scripted rehearsal';
  return c.origin === 'import' ? 'Imported · unverified' : 'Vehicle diagnostics';
}
function resultName(c: Capture) {
  if (c.interruption) return 'Interrupted';
  return c.summary ? statusName[c.summary.status] : 'Recording';
}

type SessionProps = {
  capture: Capture;
  disabled: boolean;
  onExport: (c: Capture, path: string) => void;
};
function Exports({ capture: c, disabled, onExport }: SessionProps) {
  const name = 'wraith-' + c.header.provenance + '-' + c.header.startedAtUnixMs;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function save(stream: boolean) {
    if (saving || disabled) return;
    setSaving(true);
    setError('');
    try {
      const text = stream ? toNdjson(c) : JSON.stringify(toLog(c)) + '\n';
      if (!isDesktop) {
        downloadFile(
          name + (stream ? '.ndjson' : '.json'),
          text,
          stream ? 'application/x-ndjson' : 'application/json',
        );
        return;
      }
      const path = await saveArtifact(c.interruption ? 'partial' : stream ? 'stream' : 'log', text);
      onExport(c, path);
    } catch (e) {
      setError('Could not save the log. ' + errorText(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="button-row diag-exports" aria-label="Diagnostic exports">
      {c.summary && !c.interruption && (
        <button
          type="button"
          className="button small"
          disabled={disabled || saving}
          onClick={() => void save(false)}
        >
          <ArrowDownToLine size={14} />
          Log JSON
        </button>
      )}
      <button
        type="button"
        className="button small"
        disabled={disabled || saving}
        onClick={() => void save(true)}
      >
        <ArrowDownToLine size={14} />
        {c.interruption ? 'Partial NDJSON' : 'NDJSON'}
      </button>
      {saving && <span role="status">Saving…</span>}
      {error && (
        <span className="diag-save-path warn-text" role="alert">
          {error}
        </span>
      )}
      <button
        type="button"
        className="button small"
        disabled={disabled}
        onClick={() => downloadFile(name + '.csv', observationsCsv(c), 'text/csv')}
      >
        <ArrowDownToLine size={14} />
        CSV
      </button>
      {c.report && (
        <button
          type="button"
          className="button small"
          disabled={disabled}
          onClick={() =>
            downloadFile(
              name + '-report.json',
              JSON.stringify(c.report, null, 2) + '\n',
              'application/json',
            )
          }
        >
          <FileJson size={14} />
          Review JSON
        </button>
      )}
    </div>
  );
}

function Chart({ points, endMs, pid }: { points: Observation[]; endMs: number; pid: number }) {
  const spec = signal(pid)!;
  const values = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  if (!values.length)
    return <div className="diag-no-values">No valid readings for this channel.</div>;
  const min = Math.min(...values),
    max = Math.max(...values);
  const pad = Math.max((max - min) * 0.12, Math.abs(max) * 0.005, 0.05);
  const top = max + pad,
    bottom = min - pad;
  const x = (pt: Observation) => (pt.elapsedMs / Math.max(1, endMs)) * 800;
  const y = (pt: Observation) => ((top - pt.value!) / (top - bottom)) * 220;
  const levels = Array.from({ length: 5 }, (_, i) => top - ((top - bottom) * i) / 4);
  const missing = points.filter((pt) => pt.value === null);
  const tooltip = (pt: Observation) =>
    seconds(pt.elapsedMs) + ' · ' + reading(pt.value) + ' ' + spec.unit;
  return (
    <div className="time-chart diag-chart">
      <div className="chart-y" aria-hidden="true">
        {levels.map((v, index) => (
          <span key={index}>{reading(v)}</span>
        ))}
      </div>
      <div className="chart-plot">
        <svg
          viewBox="0 0 800 220"
          preserveAspectRatio="none"
          role="img"
          aria-label={
            spec.name +
            ', ' +
            values.length +
            ' valid readings, ' +
            missing.length +
            ' missing. Range ' +
            reading(min) +
            ' to ' +
            reading(max) +
            ' ' +
            spec.unit +
            '.'
          }
        >
          {levels.map((_, i) => (
            <line
              key={i}
              className="gridline"
              x1="0"
              x2="800"
              y1={i * 55}
              y2={i * 55}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {missing.map((pt) => (
            <line
              key={pt.seq}
              x1={x(pt)}
              x2={x(pt)}
              y1="0"
              y2="220"
              stroke="var(--warn)"
              strokeDasharray="4 6"
              vectorEffect="non-scaling-stroke"
            >
              <title>Missing · {seconds(pt.elapsedMs)}</title>
            </line>
          ))}
          {segments(points).map((part) => (
            <g key={part[0].seq}>
              {part.length > 1 && (
                <polyline
                  points={part.map((pt) => x(pt) + ',' + y(pt)).join(' ')}
                  fill="none"
                  stroke="var(--core)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {(points.length <= 80 ? part : part.slice(-1)).map((pt) => (
                <circle key={pt.seq} cx={x(pt)} cy={y(pt)} r="3.25" fill="var(--core)">
                  <title>{tooltip(pt)}</title>
                </circle>
              ))}
            </g>
          ))}
        </svg>
      </div>
      <div className="chart-x" aria-hidden="true">
        <span>0 s</span>
        <span>Elapsed time</span>
        <span>{seconds(endMs)}</span>
      </div>
    </div>
  );
}

function Session({ capture: c, disabled, onExport }: SessionProps) {
  const [selected, setSelected] = useState<number>();
  const { header, summary, observations, report } = c;
  const { connection, activePids, unsupportedPids } = header;
  const pid = selected && activePids.includes(selected) ? selected : activePids[0];
  const spec = signal(pid)!;
  const points = observations.filter((o) => o.pid === pid);
  const channel = report?.channels.find((s) => s.pid === pid);
  const missing = observations.filter((o) => o.status === 'no_data').length;
  const elapsed = summary?.elapsedMs ?? observations.at(-1)?.elapsedMs ?? 0;
  const issue = summary?.issue;
  const hint = issue && suggestedCheck(issue.code, undefined, issue.adapterAlert);
  return (
    <>
      <section className="panel diag-session">
        <div className="panel-head">
          <h2>
            <Activity size={17} />
            {sourceName(c)}{' '}
            <span className={summary?.complete ? 'tag' : 'tag tag-warn'}>{resultName(c)}</span>
          </h2>
          <Exports capture={c} onExport={onExport} disabled={disabled} />
        </div>
        <div className="diag-meta">
          <span>
            {protocolName[connection.protocol]} · ECU 0x{connection.ecuSource}
          </span>
          <span>
            {observations.length - missing} valid · {missing} missing
          </span>
          <span>
            {summary?.completedCycles ?? Math.floor(observations.length / activePids.length)} /{' '}
            {header.config.cycles} cycles
          </span>
          <span>
            <Clock3 size={13} />
            {seconds(elapsed)}
          </span>
        </div>
        {c.savedPath && (
          <p role="status" className="fine-print diag-save-path">
            Saved to {c.savedPath}
          </p>
        )}
        {c.origin === 'adapter' && !disabled && !c.savedPath && (
          <p className="fine-print">
            {c.interruption
              ? 'Only in memory. Save Partial NDJSON to keep the received events.'
              : 'Only in memory. Save Log JSON or NDJSON to keep this session.'}
          </p>
        )}
        {issue && (
          <div className="diag-caution" role="alert">
            <strong>{issue.code}</strong> · {issue.message}
            {hint && <p>{hint}</p>}
          </div>
        )}
        {c.interruption && (
          <p role="alert" className="diag-caution">
            Unconfirmed stream ending. {c.interruption} Partial NDJSON preserves the received events
            for investigation.
          </p>
        )}
        {unsupportedPids.length > 0 && (
          <p className="fine-print">
            Skipped unsupported channels ·{' '}
            {unsupportedPids.map((id) => signal(id)?.name ?? 'PID ' + hex(id)).join(', ')}
          </p>
        )}
      </section>
      <div className="diag-tile-grid" role="group" aria-label="Recorded channels">
        {activePids.map((id) => {
          const data = observations.filter((p) => p.pid === id);
          const latest = data.at(-1);
          const item = signal(id)!;
          return (
            <button
              type="button"
              className="diag-tile"
              key={id}
              aria-pressed={pid === id}
              onClick={() => setSelected(id)}
            >
              <span>{item.name}</span>
              <strong>
                {reading(latest?.value)} <small>{item.unit}</small>
              </strong>
              <small>
                {latest
                  ? latest.status === 'ok'
                    ? seconds(latest.elapsedMs)
                    : 'No reply'
                  : 'Awaiting sample'}{' '}
                · PID {hex(id)}
              </small>
            </button>
          );
        })}
      </div>
      <div className="diag-chart-row">
        <section className="panel chart-panel">
          <div className="panel-head">
            <h2>
              <Gauge size={17} />
              {spec.name} <small>{spec.unit}</small>
            </h2>
            <span className="tag">{points.length} samples</span>
          </div>
          <Chart points={points} endMs={elapsed} pid={pid} />
          {points.some((pt) => pt.status === 'no_data') && (
            <p className="diag-caution">
              Dashed markers show missing replies. Gaps have no interpolated values.
            </p>
          )}
        </section>
        <section className="panel diag-panel">
          <div className="panel-head">
            <h2>Channel review</h2>
            <span className="tag">PID {hex(pid)}</span>
          </div>
          {channel ? (
            <dl className="detail-list">
              <div>
                <dt>Valid / missing</dt>
                <dd>
                  {channel.valid} / {channel.missing}
                </dd>
              </div>
              <div>
                <dt>Minimum</dt>
                <dd>
                  {reading(channel.minimum)} {spec.unit}
                </dd>
              </div>
              <div>
                <dt>Mean</dt>
                <dd>
                  {reading(channel.mean)} {spec.unit}
                </dd>
              </div>
              <div>
                <dt>Maximum</dt>
                <dd>
                  {reading(channel.maximum)} {spec.unit}
                </dd>
              </div>
              <div>
                <dt>Mean interval</dt>
                <dd>{reading(channel.meanIntervalMs)} ms</dd>
              </div>
              <div>
                <dt>Longest gap</dt>
                <dd>{reading(channel.longestGapMs)} ms</dd>
              </div>
            </dl>
          ) : (
            <p className="panel-intro">
              {c.interruption
                ? 'Review requires a confirmed ending.'
                : 'Review becomes available when the session ends.'}
            </p>
          )}
          <p className="fine-print">
            Intervals use successive valid readings. Each channel is sampled separately.
          </p>
        </section>
      </div>
      {report && <CoveragePanel report={report} />}
      <section className="panel diag-panel">
        <div className="panel-head">
          <h2>
            <ShieldCheck size={17} /> Session evidence
          </h2>
          <span className="tag">Identity unverified</span>
        </div>
        <p>
          {connection.adapterIdentity} · {connection.port} · {connection.baudRate} baud
        </p>
        {c.header.provenance === 'vehicle-diagnostic' && (
          <p className="fine-print">
            Started {new Date(c.header.startedAtUnixMs).toLocaleString()}
          </p>
        )}
        <ul className="diag-notes">
          {(report?.warnings ?? header.notes).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <details className="diag-details">
          <summary>Recent {spec.name.toLowerCase()} readings</summary>
          <div className="diag-table">
            <table>
              <thead>
                <tr>
                  <th>Cycle</th>
                  <th>Elapsed</th>
                  <th>Value ({spec.unit})</th>
                  <th>Poll (ms)</th>
                  <th>Latency (ms)</th>
                  <th>Payload</th>
                </tr>
              </thead>
              <tbody>
                {points
                  .slice(-20)
                  .reverse()
                  .map((pt) => (
                    <tr key={pt.seq}>
                      <td>{pt.cycle}</td>
                      <td>{seconds(pt.elapsedMs)}</td>
                      <td>{reading(pt.value)}</td>
                      <td>{pt.pollDurationMs}</td>
                      <td>{reading(pt.responseLatencyMs)}</td>
                      <td>{pt.rawPayload?.map(hex).join(' ') ?? 'No data'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </details>
      </section>
    </>
  );
}

export default function DiagnosticView({
  diagnostics: d,
  sourceSwitch,
  onVehicle,
}: {
  diagnostics: Diagnostics;
  sourceSwitch: ReactNode;
  onVehicle: () => void;
}) {
  return (
    <div className="view-scroll" key={d.captureId}>
      <div className="view-inner">
        {sourceSwitch}
        <header className="view-head">
          <div>
            <h1>Live data</h1>
            <p>Review a session or rehearse the connection before using a vehicle.</p>
          </div>
          <div className="view-actions">
            <ImportLog diagnostics={d} />
            <button type="button" className="button primary" onClick={onVehicle}>
              <Cable size={15} />
              {isDesktop ? 'Set up diagnostics' : 'Vehicle details'}
            </button>
          </div>
        </header>
        <Trouble diagnostics={d} />
        {isDesktop && <SerialPreview diagnostics={d} />}
        {d.capture && (
          <>
            {d.prior.length > 0 && (
              <label className="diag-field diag-history">
                Recent sessions · held in memory
                <select
                  disabled={!!d.task}
                  value=""
                  onChange={(e) => d.selectCapture(Number(e.target.value))}
                >
                  <option value="" disabled>
                    Viewing {sourceName(d.capture)} · ECU 0x{d.capture.header.connection.ecuSource}{' '}
                    · {resultName(d.capture)}
                  </option>
                  {d.prior.map((item, i) => (
                    <option key={i} value={i}>
                      {i + 1}. {item.origin === 'adapter' && !item.savedPath ? 'In memory · ' : ''}
                      {sourceName(item)} · {protocolName[item.header.connection.protocol]} · ECU 0x
                      {item.header.connection.ecuSource} · {resultName(item)} ·{' '}
                      {item.observations.length} readings
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Session capture={d.capture} disabled={!!d.task} onExport={d.markSaved} />
          </>
        )}
        <div className="two-up">
          <Rehearsal diagnostics={d} />
          <section className="panel diag-panel">
            <div className="panel-head">
              <h2>
                <FileJson size={17} /> Keep your data
              </h2>
            </div>
            <p className="panel-intro">
              Save JSON or NDJSON to reopen a session in the desktop app. CSV is for analysis.
              Review JSON gives an AI assistant compact channel statistics and warnings.
            </p>
            <p className="fine-print">
              Up to five sessions stay in memory until you close the app. Unexported vehicle logs
              take priority. Files may include adapter and port identifiers. Nothing is sent to a
              model automatically.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
