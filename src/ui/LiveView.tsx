import { useId, useMemo, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, Pause, Play, Radio } from 'lucide-react';
import type { CalibrationMap } from '../domain';
import { formatValue } from '../editor/tableOps';
import { heatColor, normalizer } from './palette';
import {
  CHANNELS,
  coverage,
  sampleCell,
  traceable,
  type ChannelSpec,
  type Sample,
} from './simulation';

/** Readings with grouping separators, such as 2,499 rpm. */
function reading(value: number, decimals: number) {
  return value.toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function ticks(min: number, max: number, count = 5) {
  return Array.from({ length: count }, (_, i) => max - ((max - min) * i) / (count - 1));
}

/** Blur in user space so flat lines, whose bounding box has no height, still glow. */
function GlowFilter({
  id,
  width,
  height,
  blur,
}: {
  id: string;
  width: number;
  height: number;
  blur: number;
}) {
  return (
    <filter
      id={id}
      filterUnits="userSpaceOnUse"
      x={-blur * 4}
      y={-blur * 4}
      width={width + blur * 8}
      height={height + blur * 8}
    >
      <feGaussianBlur stdDeviation={blur} />
    </filter>
  );
}

function Sparkline({ samples, spec }: { samples: Sample[]; spec: ChannelSpec }) {
  const id = useId();
  const width = 240;
  const height = 48;
  const y = (value: number) =>
    height - 4 - ((value - spec.min) / (spec.max - spec.min)) * (height - 8);
  const points = samples.map(
    (s, i) => `${(i / Math.max(1, samples.length - 1)) * width},${y(s[spec.field])}`,
  );
  return (
    <svg
      className="sparkline"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={spec.color} stopOpacity="0.32" />
          <stop offset="1" stopColor={spec.color} stopOpacity="0" />
        </linearGradient>
        <GlowFilter id={`${id}glow`} width={width} height={height} blur={2.5} />
      </defs>
      <polygon points={`0,${height} ${points.join(' ')} ${width},${height}`} fill={`url(#${id})`} />
      <polyline
        className="line-glow"
        points={points.join(' ')}
        fill="none"
        stroke={spec.color}
        strokeWidth={4}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        filter={`url(#${id}glow)`}
      />
      <polyline
        points={points.join(' ')}
        fill="none"
        stroke={spec.color}
        strokeWidth={1.75}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function TimeChart({ samples, spec }: { samples: Sample[]; spec: ChannelSpec }) {
  const id = useId();
  const width = 800;
  const height = 260;
  const y = (value: number) => height - ((value - spec.min) / (spec.max - spec.min)) * height;
  const points = samples.map(
    (s, i) => `${(i / Math.max(1, samples.length - 1)) * width},${y(s[spec.field])}`,
  );
  const last = samples[samples.length - 1];
  const levels = ticks(spec.min, spec.max);
  return (
    <div className="time-chart">
      <div className="chart-y" aria-hidden="true">
        {levels.map((level) => (
          <span key={level}>{reading(level, spec.decimals)}</span>
        ))}
      </div>
      <div className="chart-plot">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Simulated ${spec.label.toLowerCase()} from ${samples[0].time.toFixed(1)} to ${last.time.toFixed(1)} seconds. Latest ${formatValue(last[spec.field], spec.decimals)} ${spec.unit}.`}
        >
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={spec.color} stopOpacity="0.28" />
              <stop offset="1" stopColor={spec.color} stopOpacity="0" />
            </linearGradient>
            <GlowFilter id={`${id}glow`} width={width} height={height} blur={5} />
          </defs>
          {levels.map((level) => (
            <line
              key={level}
              x1="0"
              x2={width}
              y1={y(level)}
              y2={y(level)}
              className="gridline"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <polygon
            points={`0,${height} ${points.join(' ')} ${width},${height}`}
            fill={`url(#${id})`}
          />
          <polyline
            className="line-glow"
            points={points.join(' ')}
            fill="none"
            stroke={spec.color}
            strokeWidth={6}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeLinecap="round"
            filter={`url(#${id}glow)`}
          />
          <polyline
            points={points.join(' ')}
            fill="none"
            stroke={spec.color}
            strokeWidth={2.25}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
        <span
          className="chart-head"
          style={{
            top: `${(y(last[spec.field]) / height) * 100}%`,
            background: spec.color,
            color: spec.color,
          }}
          aria-hidden="true"
        />
      </div>
      <div className="chart-x" aria-hidden="true">
        <span>{samples[0].time.toFixed(1)} s</span>
        <span>Simulated time</span>
        <span>{last.time.toFixed(1)} s</span>
      </div>
    </div>
  );
}

function OperatingPoint({
  map,
  samples,
  onOpenMap,
}: {
  map: CalibrationMap;
  samples: Sample[];
  onOpenMap: () => void;
}) {
  const hits = useMemo(() => coverage(map, samples), [map, samples]);
  const heat = useMemo(() => normalizer(map.values), [map.values]);
  const current = sampleCell(map, samples[samples.length - 1]);
  const maxHits = Math.max(1, ...hits.flat());
  const visited = hits.flat().filter(Boolean).length;
  const rows = map.values.length;
  const cols = map.xAxis.values.length;
  return (
    <section className="panel op-point">
      <div className="panel-head">
        <h2>Operating point</h2>
        <button type="button" className="text-button" onClick={onOpenMap}>
          {map.name}
          <ArrowUpRight size={13} />
        </button>
      </div>
      <p className="panel-intro">
        Where the simulated engine sits on this table. Dots show how often each cell was visited in
        the window: {visited} of {rows * cols} cells.
      </p>
      <div className="op-grid-wrap">
        <span className="op-axis-y" aria-hidden="true">
          {map.yAxis.unit}
        </span>
        <div
          className="op-grid-cells"
          style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}
          role="img"
          aria-label={`Current simulated cell: ${map.xAxis.values[current.col]} ${map.xAxis.unit}, ${map.yAxis.values[current.row]} ${map.yAxis.unit}. ${visited} cells visited.`}
        >
          {map.values.map((row, r) =>
            row.map((value, c) => {
              const count = hits[r][c];
              const isCurrent = current.row === r && current.col === c;
              return (
                <span
                  key={`${r}-${c}`}
                  className={isCurrent ? 'op-cell current' : 'op-cell'}
                  style={{ background: heatColor(heat.at(value)) }}
                >
                  {count > 0 && (
                    <i
                      style={{
                        opacity: 0.35 + (0.65 * count) / maxHits,
                        transform: `scale(${0.45 + (0.55 * count) / maxHits})`,
                      }}
                    />
                  )}
                </span>
              );
            }),
          )}
        </div>
        <span className="op-axis-x" aria-hidden="true">
          {map.xAxis.values[0].toLocaleString()} – {map.xAxis.values[cols - 1].toLocaleString()}{' '}
          {map.xAxis.unit}
        </span>
      </div>
    </section>
  );
}

interface Props {
  sourceSwitch: React.ReactNode;
  samples: Sample[];
  playing: boolean;
  onTogglePlaying: () => void;
  onExport: () => void;
  map: CalibrationMap;
  onOpenMap: () => void;
}

export default function LiveView({
  sourceSwitch,
  samples,
  playing,
  onTogglePlaying,
  onExport,
  map,
  onOpenMap,
}: Props) {
  const [channel, setChannel] = useState<ChannelSpec['field']>('rpm');
  const spec = CHANNELS.find((item) => item.field === channel) ?? CHANNELS[0];
  const latest = samples[samples.length - 1];
  return (
    <div className="view-scroll">
      <div className="view-inner">
        {sourceSwitch}
        <header className="view-head">
          <div>
            <h1>
              Live data <span className="tag tag-sim">Simulated</span>
            </h1>
            <p>Generated demonstration signals. Nothing here is read from a vehicle.</p>
          </div>
          <div className="view-actions">
            <button type="button" className="button" onClick={onExport}>
              <ArrowDownToLine size={15} />
              Export CSV
            </button>
            <button
              type="button"
              className="button primary"
              onClick={onTogglePlaying}
              aria-pressed={playing}
            >
              {playing ? <Pause size={15} /> : <Play size={15} />}
              {playing ? 'Pause simulation' : 'Run simulation'}
            </button>
          </div>
        </header>

        <div className="channel-tiles" role="radiogroup" aria-label="Chart channel">
          {CHANNELS.map((item) => (
            <button
              type="button"
              key={item.field}
              role="radio"
              aria-checked={item.field === channel}
              className={item.field === channel ? 'channel-tile active' : 'channel-tile'}
              style={{ '--channel': item.color } as React.CSSProperties}
              onClick={() => setChannel(item.field)}
            >
              <span className="channel-label">{item.label}</span>
              <span className="channel-value">
                {reading(latest[item.field], item.decimals)}
                <small>{item.unit}</small>
              </span>
              <Sparkline samples={samples} spec={item} />
            </button>
          ))}
        </div>

        <div className="live-grid">
          <section className="panel chart-panel">
            <div className="panel-head">
              <h2>
                {spec.label} <small>{spec.unit}</small>
              </h2>
              <span className={playing ? 'run-state running' : 'run-state'}>
                <i />
                {playing ? 'Simulation running' : 'Simulation paused'}
              </span>
            </div>
            <TimeChart samples={samples} spec={spec} />
          </section>
          {traceable(map) ? (
            <OperatingPoint map={map} samples={samples} onOpenMap={onOpenMap} />
          ) : (
            <section className="panel op-point">
              <div className="panel-head">
                <h2>Operating point</h2>
              </div>
              <p className="panel-intro">
                The active table is indexed by {map.xAxis.name} ({map.xAxis.unit}) and{' '}
                {map.yAxis.name} ({map.yAxis.unit}). The simulation can trace tables indexed by rpm
                and kPa.
              </p>
            </section>
          )}
        </div>

        <div className="notice-banner">
          <Radio size={18} aria-hidden="true" />
          <div>
            <strong>Explore before you connect.</strong>
            <p>
              The simulation traces the generated operating point across compatible maps in
              Calibrate. Switch to Diagnostics for separate read-only logs and rehearsals.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
