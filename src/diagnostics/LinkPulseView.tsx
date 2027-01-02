import { useRef, useState } from 'react';
import { Activity, ArrowDownToLine, ChevronDown, FileInput, Play, X } from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import {
  calibrationLimitMv,
  localDecisionMv,
  parsePulse,
  PULSE_BYTES,
  pulseCsv,
  pulseSamples,
  samplePulse,
  stepUs,
  type Pulse,
} from './linkPulse';

import {
  parseScope,
  SCOPE_BYTES,
  scopeExample,
  scopeSamples,
  spans,
  type Scope,
} from './linkScope';
import VpwExplorer from './VpwExplorer';

type Wave = Pick<Pulse, 'mv' | 'raw'>;
function WavePlot({
  pulse,
  start,
  scope = false,
}: {
  pulse: Wave;
  start: number;
  scope?: boolean;
}) {
  const [index, setIndex] = useState(start);
  const [center, setCenter] = useState<number | null>(null);
  const zoom = center !== null;
  const width = scope ? 128 : 64;
  const from = zoom ? Math.max(0, Math.min(center - (width >> 1), pulse.mv.length - width)) : 0;
  const to = zoom ? from + width - 1 : pulse.mv.length - 1;
  const band = scope ? [128, 130] : [64, 80];
  const x = (i: number) => 63 + ((i - from) * 765) / (to - from);
  const outside = (i: number) => pulse.mv[i] >= calibrationLimitMv || pulse.raw[i] === 4095;
  const y = (mv: number) => 185 - (Math.min(mv, calibrationLimitMv) * 160) / 3000;
  const points = pulse.mv
    .slice(from, to + 1)
    .map((v, i) => x(i + from) + ',' + y(v))
    .join(' ');
  const cursor = Math.min(to, Math.max(from, index));
  return (
    <>
      <div className="pulse-graph">
        <svg
          viewBox="0 0 850 218"
          role="img"
          aria-label={scope ? 'GPIO10 input window' : 'GPIO10 pulse'}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const local = ((e.clientX - rect.left) * 850) / rect.width;
            setIndex(
              Math.max(from, Math.min(to, Math.round(from + ((local - 63) * (to - from)) / 765))),
            );
          }}
        >
          <rect x="63" y="18" width="765" height="167" rx="4" fill="var(--hull-0)" />
          {band[0] <= to && band[1] > from && (
            <rect
              x={x(Math.max(band[0], from))}
              y={18}
              width={Math.max(2, x(Math.min(band[1], to)) - x(Math.max(from, band[0])))}
              height={167}
              fill="var(--plasma)"
              opacity={0.34}
            />
          )}
          {(scope
            ? [0, 800, localDecisionMv, calibrationLimitMv]
            : [0, localDecisionMv, calibrationLimitMv]
          ).map((v) => (
            <g key={v}>
              <text className="pulse-axis" x="54" y={y(v) + 4} textAnchor="end">
                {v}
              </text>
              <line
                x1="63"
                x2="828"
                y1={y(v)}
                y2={y(v)}
                stroke={v === calibrationLimitMv ? 'var(--warn)' : 'var(--seam-3)'}
                strokeDasharray="5 5"
              />
            </g>
          ))}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const i = Math.round(from + t * (to - from));
            return (
              <text key={i} className="pulse-axis" x={x(i)} y="207" textAnchor="middle">
                {((i * stepUs) / 1000).toFixed(2)}
              </text>
            );
          })}
          <polyline
            points={points}
            stroke="var(--core)"
            fill="none"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          {pulse.raw.map((_, i) =>
            i >= from && i <= to && outside(i) ? (
              <circle key={i} cx={x(i)} cy={y(pulse.mv[i])} r="3" fill="var(--warn)" />
            ) : null,
          )}
          <line x1={x(cursor)} x2={x(cursor)} y1="18" y2="185" stroke="var(--plasma-2)" />
          <circle cx={x(cursor)} cy={y(pulse.mv[cursor])} r="4" fill="var(--text)" />
        </svg>
      </div>
      <div className="diag-meta">
        <span>GPIO10 mV · nominal time in ms</span>
        <button
          type="button"
          className="button small"
          aria-pressed={zoom}
          onClick={() => {
            setIndex(cursor);
            setCenter(zoom ? null : cursor);
          }}
        >
          {zoom ? 'Show full window' : 'Zoom to cursor'}
        </button>
      </div>
      <label className="pulse-scrub">
        Sample {cursor} · {(cursor * stepUs).toFixed(1)} µs · ADC {pulse.raw[cursor]} ·{' '}
        {outside(cursor) ? 'outside range' : pulse.mv[cursor] + ' mV'}
        <input
          type="range"
          min={from}
          max={to}
          value={cursor}
          onChange={(e) => setIndex(e.target.valueAsNumber)}
          aria-label={scope ? 'Input sample' : 'Pulse sample'}
        />
      </label>

      <p className="fine-print">
        Purple marks the {scope ? 'trigger pair' : 'expected pulse start'}. Orange marks the ADC
        range limit. The 1,620 mV line is the local decision threshold.
      </p>
    </>
  );
}
function Plot({ pulse, synthetic }: { pulse: Pulse; synthetic: boolean }) {
  const run = pulse.runs.length === 1 ? pulse.runs[0] : null;
  return (
    <section className="diag-evidence pulse-review" aria-label="GPIO10 pulse evidence">
      <div className="diag-meta">
        <span className="tag">{synthetic ? 'Synthetic example' : 'Imported · unverified'}</span>
        <span>384 samples · 78,125 samples/s configured</span>
      </div>
      <p>
        <strong>{pulse.finding}</strong>
      </p>
      <p>
        Baseline maximum {pulse.preMv} mV · Peak{' '}
        {pulse.peakMv == null ? 'outside calibrated range or clipped' : pulse.peakMv + ' mV'} · Tail
        maximum {pulse.tailMv >= calibrationLimitMv ? 'overrange' : pulse.tailMv + ' mV'}
      </p>
      {run && (
        <p>
          {run.length} consecutive samples at or above 1.62 V · approximately{' '}
          {(run.length * stepUs).toFixed(1)} µs
        </p>
      )}
      <WavePlot pulse={pulse} start={pulse.runs[0]?.start ?? 70} />
      <p className="diag-caution">
        Isolated board only. These measurements cannot establish bus voltage, plug continuity or VPW
        compliance.
      </p>
      <button
        className="button small"
        type="button"
        onClick={() =>
          downloadFile('wraith-local-pulse.csv', pulseCsv(pulse, synthetic), 'text/csv')
        }
      >
        <ArrowDownToLine size={14} /> Pulse CSV
      </button>
    </section>
  );
}

export default function LinkPulseView({ busy = false }: { busy?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{ pulse: Pulse; synthetic: boolean } | null>(null);
  const [mode, setMode] = useState<keyof typeof pulseSamples>('normal');
  const [issue, setIssue] = useState('');
  const [loading, setLoading] = useState(false);
  const revision = useRef(0);
  function clear() {
    setIssue('');
    setResult(null);
    revision.current++;
  }
  async function open(file: File) {
    clear();
    setLoading(true);
    try {
      if (!file.size || file.size > PULSE_BYTES)
        throw new Error('Expected a PULSE text file up to 32 KiB.');
      const pulse = parsePulse(
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()),
      );
      setResult({ pulse, synthetic: false });
    } catch (error) {
      setIssue(errorText(error));
    } finally {
      setLoading(false);
    }
  }
  return (
    <details className="saved-evidence link-review">
      <summary>
        <Activity size={15} /> WRAITH-Link pulse plot <span className="tag">Detached bench</span>
        <ChevronDown size={14} />
      </summary>
      <section className="diag-panel" aria-label="Detached pulse review">
        <div className="diag-row">
          <button
            type="button"
            className="button"
            disabled={busy || loading}
            onClick={() => input.current?.click()}
          >
            <FileInput size={14} /> Open pulse file
          </button>
          <input
            type="file"
            hidden
            ref={input}
            accept=".txt"
            aria-label="PULSE capture file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void open(file);
            }}
          />
          <label className="diag-field grow">
            Pulse example
            <select
              value={mode}
              disabled={loading || busy}
              onChange={(e) => setMode(e.target.value as keyof typeof pulseSamples)}
            >
              {Object.entries(pulseSamples).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={busy || loading}
            onClick={() => {
              clear();
              setResult({ pulse: samplePulse(mode), synthetic: true });
            }}
          >
            <Play size={14} /> Plot example
          </button>
          {(issue || result) && (
            <button type="button" className="text-button" onClick={clear}>
              <X size={14} /> Dismiss plot
            </button>
          )}
        </div>
        <p className="fine-print">
          Review a previously saved Rev C PULSE v1 report. Opening a file never loads firmware or
          triggers a pulse.
        </p>
        {issue && (
          <p className="diag-caution" role="alert">
            {issue}
          </p>
        )}
        {result && <Plot {...result} key={revision.current} />}
      </section>
    </details>
  );
}

function ScopePlot({ signal, synthetic }: { signal: Scope; synthetic: boolean }) {
  const { trigger, mv, peakMv, frames } = signal;
  return (
    <section className="diag-evidence pulse-review" aria-label="Input window evidence">
      <div className="diag-meta">
        <span className="tag">{synthetic ? 'Synthetic example' : 'Imported · unverified'}</span>
        <span>Peak {peakMv == null ? 'outside calibrated range or clipped' : peakMv + ' mV'}</span>
      </div>
      {trigger === null ? (
        <>
          <p>
            <strong>No qualifying pair in the 30 s trigger period</strong>
          </p>
          <p>
            {mv[0] >= 800
              ? 'An isolated excursion or a high level during initial history was recorded. '
              : ''}
            The file contains only a maximum reading. A timeout cannot establish bus silence.
          </p>
        </>
      ) : (
        <>
          <p>
            Trigger at acquisition sample {trigger} · 2,048 samples saved · 78,125 samples/s
            configured
          </p>
          <p>
            {[800, localDecisionMv].map((t) => {
              const groups = spans(mv, t);
              return (
                <span key={t}>
                  {groups.length - 1} crossings at {t.toLocaleString('en-US')} mV · starts{' '}
                  {groups[0].high ? 'high' : 'low'}
                  <br />
                </span>
              );
            })}
          </p>
          <WavePlot pulse={signal} start={128} scope />
          <div className="diag-row">
            <button
              className="button small"
              type="button"
              onClick={() =>
                downloadFile('wraith-input-window.csv', pulseCsv(signal, synthetic), 'text/csv')
              }
            >
              <ArrowDownToLine size={14} /> Input CSV
            </button>
          </div>
          <p>
            <strong>
              {frames.length
                ? 'CRC-consistent VPW candidates at window indices ' +
                  frames.map((f) => Math.round((f.ms! * 1000) / stepUs)).join(', ')
                : 'No complete, unambiguous VPW candidate at 1,620 mV'}
            </strong>
          </p>
          <VpwExplorer frames={frames} origin={synthetic ? 'scope-example' : 'scope'} />
        </>
      )}
      <p className="diag-caution">
        This recording measures the local input. Plug voltage, source identity and vehicle
        communication remain unverified.
      </p>
    </section>
  );
}

export function LinkScopeView({ busy = false }: { busy?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{ signal: Scope; synthetic: boolean } | null>(null);
  const [mode, setMode] = useState<keyof typeof scopeSamples>('reply');
  const [issue, setIssue] = useState('');
  const [loading, setLoading] = useState(false);
  const revision = useRef(0);
  function clear() {
    setIssue('');
    setResult(null);
    revision.current++;
  }
  async function open(file: File) {
    clear();
    setLoading(true);
    try {
      if (!file.size || file.size > SCOPE_BYTES)
        throw new Error('Expected a SCOPE text file up to 64 KiB.');
      const signal = parseScope(
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()),
      );
      setResult({ signal, synthetic: false });
    } catch (error) {
      setIssue(errorText(error));
    } finally {
      setLoading(false);
    }
  }
  return (
    <details className="saved-evidence link-review">
      <summary>
        <Activity size={15} /> WRAITH-Link input scope <span className="tag">Input only</span>
        <ChevronDown size={14} />
      </summary>
      <section className="diag-panel" aria-label="Input scope review">
        <div className="diag-row">
          <button
            type="button"
            className="button"
            disabled={busy || loading}
            onClick={() => input.current?.click()}
          >
            <FileInput size={14} /> Open scope file
          </button>
          <input
            type="file"
            hidden
            ref={input}
            accept=".txt"
            aria-label="SCOPE capture file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void open(file);
            }}
          />
          <label className="diag-field grow">
            Input example
            <select
              value={mode}
              disabled={loading || busy}
              onChange={(e) => setMode(e.target.value as keyof typeof scopeSamples)}
            >
              {Object.entries(scopeSamples).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={busy || loading}
            onClick={() => {
              clear();
              setResult({ signal: parseScope(scopeExample(mode)), synthetic: true });
            }}
          >
            <Play size={14} /> Inspect example
          </button>
          {(issue || result) && (
            <button type="button" className="text-button" onClick={clear}>
              <X size={14} /> Dismiss input
            </button>
          )}
        </div>
        <p className="fine-print">
          Review one SCOPE v1 recording. The trigger uses two consecutive local samples at or above
          800 mV. Candidate times start at the saved window.
        </p>
        {issue && (
          <p className="diag-caution" role="alert">
            {issue}
          </p>
        )}
        {result && <ScopePlot {...result} key={revision.current} />}
      </section>
    </details>
  );
}
