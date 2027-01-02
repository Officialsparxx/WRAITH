import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowDownToLine, ChevronLeft, ChevronRight } from 'lucide-react';
import { downloadFile } from '../ui/download';
import {
  digitalCsv,
  type DigitalFrame,
  type DigitalReview,
  type Interval,
  type Profile,
} from './digitalTrace';
import './digitalTrace.css';

const us = (n: number) => n.toFixed(3) + ' µs';

function Scope({
  review,
  frame,
  slot,
  onPick,
}: {
  review: DigitalReview;
  frame: DigitalFrame;
  slot: number;
  onPick: (index: number) => void;
}) {
  const [zoom, setZoom] = useState<'all' | 'frame' | 'interval'>('all');
  const holder = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(874);
  useEffect(() => {
    const observer = new ResizeObserver((entries) =>
      resize(Math.max(366, Math.min(1000, Math.round(entries[0].contentRect.width)))),
    );
    if (holder.current) observer.observe(holder.current);
    return () => observer.disconnect();
  }, []);
  const span = width - 110;
  const divisions = Math.max(1, Math.min(6, Math.floor(span / 150)));
  const row = frame.intervals[slot];
  const { samples, rate } = review;
  const last = samples.at(-1)!.tick;
  const end = last || rate;
  const pad = rate * 32;
  const [start, finish] =
    zoom === 'interval' && row
      ? [Math.max(0, row.tick - pad), Math.min(end, row.tick + row.ticks + pad)]
      : zoom === 'frame' && frame.edges.length
        ? [Math.max(0, frame.edges[0] - pad), Math.min(end, frame.edges.at(-1)! + pad)]
        : [0, end];
  const x = (t: number) => 90 + ((t - start) * span) / Math.max(1, finish - start);
  function path(mask: 1 | 2) {
    const y = (s: number) => (mask === 1 ? (s & 1 ? 68 : 24) : s & 2 ? 98 : 142);
    let prior = 0;
    // Only draw up to the last recorded edge. The trace does not give
    // the duration of any later idle interval or an analog voltage.
    const out: string[] = [];
    for (const s of samples) {
      if (s.tick >= start) {
        if (!out.length) out.push('M' + x(start) + ' ' + y(prior));
        out.push('H' + x(Math.min(s.tick, finish)));
        if (s.tick > finish) break;
        out.push('V' + y(s.state));
      }
      prior = s.state;
    }
    return out.join(' ');
  }
  return (
    <>
      <div className="digital-toolbar">
        <span>
          {samples.length} samples · {rate} MHz · {review.dropped} dropped
        </span>
        <div className="digital-tools" role="group" aria-label="Trace scale">
          {(['all', 'frame', 'interval'] as const).map((z, i) => (
            <button
              key={z}
              type="button"
              aria-pressed={(row ? zoom : 'all') === z}
              disabled={z !== 'all' && !row}
              onClick={() => setZoom(z)}
            >
              {['All edges', 'Frame', 'Interval'][i]}
            </button>
          ))}
        </div>
      </div>
      <div className="digital-chart" ref={holder}>
        <svg
          viewBox={'0 0 ' + width + ' 182'}
          role="img"
          aria-label="Recorded digital levels on SEND and LISTEN"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const px = ((e.clientX - rect.left) * width) / rect.width;
            const tick = start + ((px - 90) * (finish - start)) / span;
            if (
              px < 90 ||
              px > 90 + span ||
              !row ||
              tick < frame.edges[0] ||
              tick > frame.edges.at(-1)!
            )
              return;
            const found = frame.intervals.findIndex((r) => tick < r.tick + r.ticks);
            onPick(found < 0 ? frame.intervals.length - 1 : found);
          }}
        >
          <title>
            GPIO9 SEND is active low. GPIO10 LISTEN is active high. Select an interval to inspect
            its measured width.
          </title>
          {Array.from({ length: divisions + 1 }, (_, i) => {
            const t = start + ((finish - start) * i) / divisions;
            return (
              <g key={i}>
                <line x1={x(t)} x2={x(t)} y1="13" y2="155" stroke="var(--seam-2)" />
                <text
                  x={x(t)}
                  y="174"
                  textAnchor={i === divisions ? 'end' : i === 0 ? 'start' : 'middle'}
                >
                  {(t / rate).toFixed((finish - start) / rate < 500 ? 2 : 0)} µs
                </text>
              </g>
            );
          })}
          {[24, 68, 98, 142].map((y, i) => (
            <g key={y}>
              <line
                x1="90"
                x2={span + 90}
                y1={y}
                y2={y}
                stroke="var(--seam-2)"
                strokeDasharray="3 4"
              />
              <text x="79" y={y + 4} textAnchor="end">
                {1 - (i % 2)}
              </text>
            </g>
          ))}
          <text x="12" y="50" style={{ fill: 'var(--core)' }}>
            SEND
          </text>
          <text x="12" y="124" style={{ fill: 'var(--plasma-2)' }}>
            LISTEN
          </text>
          {row && (
            <rect
              x={x(row.tick)}
              y="13"
              width={Math.max(1, x(row.tick + row.ticks) - x(row.tick))}
              height="142"
              fill="var(--warn)"
              opacity=".2"
            />
          )}
          <path
            d={path(1)}
            fill="none"
            stroke="var(--core)"
            strokeWidth={width < 500 ? 1.5 : 2}
            strokeLinejoin="round"
          />
          <path
            d={path(2)}
            fill="none"
            stroke="var(--plasma-2)"
            strokeWidth={width < 500 ? 1.5 : 2}
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </>
  );
}

function position(index: number, row: Interval) {
  return index === 0
    ? 'Start · ' + row.bit
    : 'Byte ' +
        (1 + Math.floor((index - 1) / 8)) +
        ' · bit ' +
        (7 - ((index - 1) % 8)) +
        ' = ' +
        row.bit;
}
export function DigitalInspection({ review }: { review: DigitalReview }) {
  const [lane, setLane] = useState(0);
  const [slot, pick] = useState(0);
  const frames = [review.send, review.echo, ...review.later];
  const names = ['SEND', 'LISTEN', ...review.later.map((_, i) => 'Later ' + (i + 1))];
  const frame = frames[lane];
  const rows = frame.intervals;
  const row = rows[slot];
  const comparative = lane < 2;
  return (
    <>
      <div className="digital-frames" role="group" aria-label="Choose a digital frame">
        {frames.map((f, i) => (
          <button
            type="button"
            key={i}
            aria-pressed={lane === i}
            onClick={() => {
              setLane(i);
              pick(0);
            }}
          >
            <span>
              <strong>{names[i]}</strong> · {f.edges.length} edges
            </span>
            <code>{f.hex ?? (f.edges.length ? 'Incomplete or invalid' : 'No edges')}</code>
            <small>
              {f.hex
                ? f.crc
                  ? 'CRC valid'
                  : 'CRC failed'
                : i === 0
                  ? 'GPIO9 · active low'
                  : 'GPIO10 · active high'}
              {f.worstUs !== null && ' · max error ' + us(f.worstUs)}
            </small>
          </button>
        ))}
      </div>
      {!review.samples.length ? (
        <p>No transitions were recorded. There is no waveform to plot.</p>
      ) : (
        <>
          <Scope review={review} frame={frame} slot={slot} onPick={pick} />
          {row ? (
            <div className="digital-reader">
              <div className="digital-scrub">
                <button
                  type="button"
                  aria-label="Previous interval"
                  disabled={!slot}
                  onClick={() => pick(slot - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                <input
                  type="range"
                  aria-label="Measured interval"
                  min={1}
                  max={rows.length}
                  step={1}
                  value={slot + 1}
                  onChange={(e) => pick(Number(e.currentTarget.value) - 1)}
                />
                <button
                  type="button"
                  aria-label="Next interval"
                  disabled={slot >= rows.length - 1}
                  onClick={() => pick(slot + 1)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
              <div className="pid00-meta" aria-live="polite">
                <strong>
                  {names[lane]} · {slot + 1} / {rows.length}
                </strong>
                <span>
                  {position(slot, row)} · {row.active === (lane !== 0) ? 'high' : 'low'}
                </span>
                <span>
                  Start <code>{us(row.tick / review.rate)}</code>
                </span>
                <span>
                  Width <code>{us(row.us)}</code>
                </span>
                {row.nominal !== null && (
                  <span className={row.inScreen ? '' : 'diag-caution'}>
                    Target {row.nominal} µs · {row.inScreen ? 'in range' : 'outside range'}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <p>No complete interval on the selected channel.</p>
          )}
        </>
      )}
      {row && (
        <details className="digital-intervals">
          <summary>
            Measured widths · {names[lane]} · {rows.length} intervals
          </summary>
          <div role="region" aria-label="Measured widths" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Start (µs)</th>
                  <th>Ticks</th>
                  <th>Width (µs)</th>
                  {comparative && (
                    <>
                      <th>Target (µs)</th>
                      <th>Δ (µs)</th>
                      <th>LISTEN − SEND at start (µs)</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={i === slot ? 'current' : undefined}>
                    <td>
                      <button type="button" onClick={() => pick(i)}>
                        {position(i, r)}
                      </button>
                    </td>
                    <td>{(r.tick / review.rate).toFixed(3)}</td>
                    <td>{r.ticks}</td>
                    <td className={r.inScreen === false ? 'diag-caution' : ''}>
                      {r.us.toFixed(3)}
                    </td>
                    {comparative && (
                      <>
                        <td>{r.nominal ?? '—'}</td>
                        <td>{r.nominal === null ? '—' : (r.us - r.nominal).toFixed(3)}</td>
                        <td>{review.lagUs[i]?.toFixed(3) ?? '—'}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </>
  );
}
export default function DigitalTraceView({
  profile,
  review,
  issue,
  disabled,
  onFiles,
  clear,
}: {
  profile: Profile;
  review?: DigitalReview;
  issue?: string;
  disabled: boolean;
  onFiles: (files: File[]) => void;
  clear: () => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const ext = '.' + profile.toLowerCase() + '.log';
  return (
    <section className="digital" aria-label="Digital edge comparison">
      <div className="diag-row">
        <input
          hidden
          type="file"
          ref={file}
          aria-label="Matching digital trace"
          accept=".log"
          disabled={disabled}
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = '';
            onFiles(files);
          }}
        />
        <button
          type="button"
          className="button"
          disabled={disabled}
          onClick={() => file.current?.click()}
        >
          <Activity size={15} />
          Compare digital edges
        </button>
        {!review && (
          <span>
            Optional · choose the matching <code>{ext}</code>
          </span>
        )}
        {review && review.samples.length > 0 && (
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() =>
              downloadFile(
                'wraith-' + profile.toLowerCase() + '-digital.csv',
                digitalCsv(review),
                'text/csv',
              )
            }
          >
            <ArrowDownToLine size={15} />
            Save edge CSV
          </button>
        )}
        {(review || issue) && (
          <button type="button" className="text-button" disabled={disabled} onClick={clear}>
            Clear comparison
          </button>
        )}
      </div>
      {issue && (
        <p role="alert" className="diag-caution">
          {issue}
        </p>
      )}
      {review && (
        <>
          <h4>{review.verdict}</h4>
          <p>
            Digital levels only · unverified origin ·{' '}
            {profile === 'FIXTURE' ? 'detached fixture' : 'one-request file'}
          </p>
          <p className="fine-print">
            SEND on GPIO9 is active low. LISTEN on GPIO10 is active high. These edges cannot
            establish connector voltage, signal quality or vehicle identity.
          </p>
          {review.warnings.map((w) => (
            <p className="diag-caution" key={w}>
              {w}
            </p>
          ))}
          <DigitalInspection review={review} />
          <div className="pid00-meta digital-stats">
            {!!review.lagUs.length && (
              <span>
                LISTEN − SEND{' '}
                <code>
                  {us(Math.min(...review.lagUs))} to {us(Math.max(...review.lagUs))}
                </code>
              </span>
            )}
            {review.echo.edges.length === 50 && (
              <span>
                Local release <code>{us(review.echo.edges[49] / review.rate)}</code>
              </span>
            )}
            <span>
              Later LISTEN edges <code>{review.laterEdges}</code>
            </span>
            {review.gapUs !== null && (
              <span>
                Gap before final group <code>{us(review.gapUs)}</code>
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}
