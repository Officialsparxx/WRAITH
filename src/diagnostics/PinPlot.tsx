import { useState } from 'react';
import type { PinEvidence, PinFrame } from './recordedEdges';

const lanes = { send: 'SEND', echo: 'LISTEN · local window', reply: 'LISTEN · later' };
type Lane = keyof typeof lanes;
const us = (v: number) => Number(v.toFixed(5)) + ' µs';
function label(frame: PinFrame) {
  if (frame.hex) return frame.hex;
  return frame.times.length ? 'Incomplete or invalid pulse sequence' : 'No recorded edges';
}

function Overview({ pins, lane, byte }: { pins: PinEvidence; lane: Lane; byte: number | null }) {
  const [mode, choose] = useState<'Whole capture' | 'Selected lane' | 'One byte'>('Whole capture');
  if (!pins.samples.length)
    return <p className="pin-note">No digital sample rows in this block.</p>;
  const { rate, samples } = pins;
  const end = samples.at(-1)!.tick;
  const frame = pins[lane];
  const bitStart = byte === null ? null : frame.times[byte * 8 + 1];
  const bitEnd = byte === null ? null : frame.times[byte * 8 + 9];
  const show = mode === 'One byte' && bitStart === null ? 'Selected lane' : mode;
  const range =
    show === 'Whole capture' || !frame.times.length
      ? [0, end]
      : show === 'One byte'
        ? [bitStart!, bitEnd!]
        : [frame.times[0], frame.times.at(-1)!];
  const from = Math.max(0, range[0] - 32 * rate),
    to = Math.min(end, range[1] + 32 * rate);
  const x = (t: number) => (1000 * (t - from)) / Math.max(1, to - from);
  function points(bit: number) {
    const y = (v: number) => (bit === 1 ? (v & 1 ? 49 : 13) : v & 2 ? 82 : 118);
    let d = '',
      old = 0;
    for (const e of samples) {
      if (e.tick >= from) {
        if (!d) d = 'M0 ' + y(old);
        d += 'H' + x(Math.min(to, e.tick));
        if (e.tick > to) break;
        if ((old ^ e.state) & bit) d += 'V' + y(e.state);
      }
      old = e.state;
    }
    return d;
  }
  return (
    <div className="pin-chart">
      <div className="pin-flex">
        <span>Digital pad levels · {rate} ticks/µs</span>
        <div className="pin-chips">
          {(['Whole capture', 'Selected lane', 'One byte'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={m === show}
              disabled={
                m === 'One byte' ? byte === null : m === 'Selected lane' && !frame.times.length
              }
              onClick={() => choose(m)}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className="pin-plot">
        <div>
          <span>
            SEND<small>Low active</small>
          </span>
          <span>
            LISTEN<small>High active</small>
          </span>
        </div>
        <div>
          <svg
            viewBox="0 0 1000 132"
            preserveAspectRatio="none"
            role="img"
            aria-label="Observed digital SEND and LISTEN transitions"
          >
            {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <path
                key={i}
                d={'M' + i * 125 + ' 0 V132'}
                stroke="var(--seam)"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {[13, 49, 82, 118].map((y) => (
              <path
                key={y}
                d={'M0 ' + y + ' H1000'}
                stroke="var(--seam-2)"
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {bitStart !== null && bitEnd !== null && (
              <rect
                x={x(bitStart)}
                y={lane === 'send' ? 3 : 72}
                width={x(bitEnd) - x(bitStart)}
                height={56}
                fill="var(--warn)"
                opacity=".18"
              />
            )}
            {[1, 2].map((b) => (
              <path
                key={b}
                d={points(b)}
                stroke={b === 1 ? 'var(--core)' : 'var(--plasma-2)'}
                strokeWidth="1.6"
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          <div className="pin-ticks">
            <span>{us(from / rate)}</span>
            <span>{us((from + to) / 2 / rate)}</span>
            <span>{us(to / rate)}</span>
          </div>
        </div>
      </div>
      {end === 0 && <p>Only one instant was recorded. No interval duration is available.</p>}
    </div>
  );
}

export default function PinPlot({ pins }: { pins: PinEvidence }) {
  const [lane, choose] = useState<Lane>(
    pins.reply.times.length ? 'reply' : pins.echo.times.length ? 'echo' : 'send',
  );
  const [which, pick] = useState(0);
  const frame = pins[lane],
    bytes = frame.hex?.split(' ') ?? [];
  const byte = bytes.length ? which : null;
  const symbols = byte !== null ? frame.symbols.slice(which * 8 + 1, which * 8 + 9) : [];
  return (
    <>
      <div className="pin-lanes" role="group" aria-label="Choose a pin sequence">
        {(Object.keys(lanes) as Lane[]).map((l) => {
          const f = pins[l];
          return (
            <button
              key={l}
              type="button"
              data-lane={l}
              aria-pressed={lane === l}
              onClick={() => {
                choose(l);
                pick(0);
              }}
            >
              <strong>{lanes[l]}</strong>
              <code>{label(f)}</code>
              <span>
                {f.times.length} edges ·{' '}
                {f.crc === null ? 'CRC unavailable' : f.crc ? 'CRC valid' : 'CRC failed'}
              </span>
            </button>
          );
        })}
      </div>
      <Overview key={lane} pins={pins} lane={lane} byte={byte} />
      {byte !== null && (
        <div className="pin-symbols">
          <div className="pin-flex">
            <span>{lanes[lane]} · select a byte</span>
            <div className="pin-chips" role="group" aria-label="Byte positions">
              {bytes.map((v, i) => (
                <button
                  type="button"
                  key={i}
                  aria-label={'Byte ' + (i + 1) + ' hex ' + v}
                  aria-pressed={which === i}
                  onClick={() => pick(i)}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
          <div className="pin-bits" aria-label="Selected byte bits">
            {symbols.map((s, i) => (
              <div key={s.startTick}>
                <small>
                  Bit {7 - i} · {(lane === 'send' ? !s.active : s.active) ? 'high' : 'low'}
                </small>
                <b>{s.bit}</b>
                <span>{us(s.us)}</span>
              </div>
            ))}
          </div>
          <p>
            Byte {which + 1} of {bytes.length} · <strong>0x{bytes[which]}</strong> ·{' '}
            {symbols.map((s) => s.bit).join('')} ·{' '}
            {which === bytes.length - 1 ? 'CRC byte' : 'most significant bit first'}. The shaded
            span shows the measured byte.
          </p>
        </div>
      )}
      {frame.symbols.length > 0 && (
        <details className="pin-raw">
          <summary>
            Interval measurements · {lanes[lane]} · {frame.symbols.length}
          </summary>
          <div>
            <table>
              <thead>
                <tr>
                  <th>Interval</th>
                  <th>Start tick</th>
                  <th>Ticks</th>
                  <th>Duration</th>
                  <th>Pad</th>
                  <th>Bit</th>
                </tr>
              </thead>
              <tbody>
                {frame.symbols.map((s, i) => (
                  <tr key={s.startTick}>
                    <td>{i + 1}</td>
                    <td>{s.startTick}</td>
                    <td>{s.ticks}</td>
                    <td>{us(s.us)}</td>
                    <td>{(lane === 'send' ? !s.active : s.active) ? 'High' : 'Low'}</td>
                    <td>{s.bit}</td>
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
