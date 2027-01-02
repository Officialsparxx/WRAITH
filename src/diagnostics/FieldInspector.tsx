import { useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, FileInput } from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import {
  fieldCsv,
  fieldSeries,
  groupFields,
  standardFields,
  type FieldRule,
  type FieldGroup,
  type Series,
} from './fieldValues';
import { type Archive, manualFrames, readFrameBlob } from './frameArchive';
import VpwExplorer from './VpwExplorer';
import './fieldValues.css';

const options = (n: number, start = 0) =>
  Array.from({ length: n }, (_, i) => (
    <option key={i} value={i + start}>
      {i + start}
    </option>
  ));
const fmt = (v: number) => String(Number(v.toPrecision(10)));
function Samples({ series, origin }: { series: Series; origin: string }) {
  const { samples, rule, unit, meaning, range } = series;
  const [requested, select] = useState<number | null>(null);
  const selected = Math.min(samples.length - 1, requested ?? samples.length - 1);
  const s = samples[selected];
  const binary = s.word.toString(2).padStart(rule.bytes * 8, '0');
  const focus = rule.bytes * 8 - rule.lsb - rule.bits;
  const values = samples.slice(-256);
  const y = (v: number) =>
    !range || range.low === range.high
      ? 42
      : 76 - 68 * ((v - range.low) / (range.high - range.low));
  return (
    <div className="vf-results">
      <div className="vf-key">
        <div>
          <span>{meaning ?? 'Custom calculation · meaning unverified'}</span>
          <strong>
            {s.value === null ? 'Unavailable' : fmt(s.value) + (unit ? ' ' + unit : '')}
          </strong>
          <small>
            Frame {s.index} · {s.ms === null ? 'no common timestamp' : s.ms + ' ms'}
          </small>
        </div>
        <div>
          <span>Received bytes · final byte is CRC</span>
          <div className="vf-octets">
            {s.hex.split(' ').map((h, i) => (
              <code key={i} data-selected={i >= rule.start && i < rule.start + rule.bytes}>
                {h}
              </code>
            ))}
          </div>
          <span>Assembled value · bit 0 on the right</span>
          <div className="vf-bits">
            {binary.split('').map((bit, i) => (
              <b key={i} data-selected={i >= focus && i < focus + rule.bits}>
                {bit}
              </b>
            ))}
          </div>
          <p>
            {s.value === null
              ? 'The secondary trim byte FF means unavailable.'
              : s.integer +
                ' × ' +
                rule.mul +
                ' ÷ ' +
                rule.div +
                ' + (' +
                rule.offset +
                ') = ' +
                fmt(s.value)}
          </p>
        </div>
      </div>
      {samples.length > 1 && (
        <>
          <label>
            Matching observation {selected + 1} of {samples.length}
            <input
              aria-label="Matching observation"
              type="range"
              min={0}
              max={samples.length - 1}
              value={selected}
              onChange={(e) => select(+e.target.value)}
            />
          </label>
          <svg
            className="vf-chart"
            viewBox="0 0 600 86"
            preserveAspectRatio="none"
            role="img"
            aria-label="Derived observations in frame order"
          >
            <path
              d="M0 8 H600 M0 42 H600 M0 76 H600"
              stroke="var(--seam-2)"
              strokeDasharray="3 3"
            />
            {values.map((v, i) => {
              const x = 4 + (592 * i) / Math.max(1, values.length - 1);
              const cy = v.value === null ? 80 : y(v.value);
              return (
                <path
                  key={v.index}
                  d={'M' + x + ' ' + (cy - 2.5) + ' v5'}
                  stroke={
                    v.value === null
                      ? 'var(--warn)'
                      : v.index === s.index
                        ? 'var(--plasma-2)'
                        : 'var(--core)'
                  }
                  strokeWidth={v.index === s.index ? 5 : 2}
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
          </svg>
          <p>
            Last {values.length} observations in frame order · {series.available} of{' '}
            {samples.length} available
            {range ? ' · full range ' + fmt(range.low) + ' to ' + fmt(range.high) : ''}. Amber marks
            unavailable values. Horizontal spacing indicates order only.
          </p>
        </>
      )}
      <div className="visit-flex">
        <button
          type="button"
          className="button"
          onClick={() =>
            downloadFile(
              'wraith-' + origin + '-derived-private.csv',
              fieldCsv(series, origin),
              'text/csv;charset=utf-8',
            )
          }
        >
          <ArrowDownToLine size={15} />
          Derived values CSV
        </button>
        <small>
          {samples.length} matching {samples.length === 1 ? 'frame' : 'frames'} · prefix{' '}
          {series.prefix} · {series.size} bytes
        </small>
      </div>
    </div>
  );
}
function Calculator({ group, origin }: { group: FieldGroup; origin: string }) {
  const choices = standardFields(group);
  const [rule, set] = useState(choices[0].rule);
  const [extra, narrow] = useState(0);
  const [ref, anchor] = useState(0);
  const [scale, edit] = useState({
    mul: String(rule.mul),
    div: String(rule.div),
    offset: String(rule.offset),
  });
  const { bytes, bits, start, lsb, little, signed } = rule;
  const selected = useMemo(() => {
    try {
      const number = (v: string) =>
        v.trim() && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())
          ? Number(v)
          : Number.NaN;
      const actual = {
        ...rule,
        mul: number(scale.mul),
        div: number(scale.div),
        offset: number(scale.offset),
      };
      return { data: fieldSeries(group, actual, extra, ref) };
    } catch (e) {
      return { error: errorText(e) };
    }
  }, [group, rule, scale, extra, ref]);
  const presets = (r: FieldRule) => {
    set(r);
    narrow(0);
    anchor(0);
    edit({ mul: String(r.mul), div: String(r.div), offset: String(r.offset) });
  };
  const resetBytes = (p: number, size: number) => {
    set({ ...rule, start: p, bytes: size, lsb: 0, bits: 8 * size, little: size > 1 && little });
    narrow(Math.min(extra, p - group.first));
  };
  return (
    <div className="vf-calc">
      <div className="visit-tools">
        <div>
          {choices.map((c) => (
            <button
              type="button"
              key={c.name}
              aria-pressed={selected.data?.meaning === c.name}
              onClick={() => presets(c.rule)}
            >
              {c.name}
            </button>
          ))}
        </div>
      </div>
      <div className="vf-controls">
        <label>
          First byte
          <select
            value={start + 1}
            onChange={(e) => {
              const n = +e.target.value - 1;
              resetBytes(n, Math.min(bytes, group.size - 1 - n));
            }}
          >
            {options(group.size - group.first - 1, group.first + 1)}
          </select>
        </label>
        <label>
          Byte count
          <select value={bytes} onChange={(e) => resetBytes(start, +e.target.value)}>
            {options(Math.min(4, group.size - start - 1), 1)}
          </select>
        </label>
        <label>
          Byte order
          <select
            value={little ? 'little' : 'big'}
            disabled={bytes === 1}
            onChange={(e) => set({ ...rule, little: e.target.value === 'little' })}
          >
            <option value="big">Big-endian</option>
            <option value="little">Little-endian</option>
          </select>
        </label>
        <label>
          Low bit
          <select
            value={lsb}
            onChange={(e) =>
              set({
                ...rule,
                lsb: +e.target.value,
                bits: Math.min(bits, bytes * 8 - Number(e.target.value)),
              })
            }
          >
            {options(bytes * 8)}
          </select>
        </label>
        <label>
          Bit count
          <select value={bits} onChange={(e) => set({ ...rule, bits: +e.target.value })}>
            {options(bytes * 8 - lsb, 1)}
          </select>
        </label>
        <label>
          Integer
          <select
            value={signed ? 'signed' : 'unsigned'}
            onChange={(e) => set({ ...rule, signed: e.target.value === 'signed' })}
          >
            <option value="unsigned">Unsigned</option>
            <option value="signed">Signed</option>
          </select>
        </label>
        {(['mul', 'div', 'offset'] as const).map((k) => (
          <label key={k}>
            {{ mul: 'Multiply by', div: 'Divide by', offset: 'Add' }[k]}
            <input
              type="text"
              maxLength={22}
              inputMode="decimal"
              value={scale[k]}
              onChange={(e) => edit({ ...scale, [k]: e.target.value })}
            />
          </label>
        ))}
        {group.rows.length > 1 && start > group.first && (
          <label>
            Match leading bytes
            <select
              value={extra + group.first}
              onChange={(e) => narrow(+e.target.value - group.first)}
            >
              {options(start - group.first + 1, group.first)}
            </select>
          </label>
        )}
      </div>
      {extra > 0 && (
        <label>
          Prefix reference · frame {group.rows[ref].index} · {group.rows[ref].hex}
          <input
            type="range"
            min={0}
            max={group.rows.length - 1}
            value={ref}
            onChange={(e) => anchor(+e.target.value)}
          />
        </label>
      )}
      {selected.data ? (
        <Samples series={selected.data} origin={origin} />
      ) : (
        <p role="alert">{selected.error}</p>
      )}
    </div>
  );
}
export function FieldInspector({ archive, origin }: { archive: Archive; origin: string }) {
  const [opened, enable] = useState(false);
  return (
    <details className="vf-view" onToggle={(e) => enable(e.currentTarget.open)}>
      <summary>Inspect a byte or bit field</summary>
      {opened && <Groups archive={archive} origin={origin} />}
    </details>
  );
}
function Groups({ archive, origin }: { archive: Archive; origin: string }) {
  const { groups, omitted } = useMemo(() => groupFields(archive), [archive]);
  const [key, choose] = useState(groups.find((g) => g.pid === 1)?.id ?? groups[0]?.id);
  const [text, search] = useState('');
  const shown = groups.filter((g) =>
    (g.name + ' ' + g.prefix).toLowerCase().includes(text.trim().toLowerCase()),
  );
  const [page, go] = useState(0);
  const list = shown.slice(page * 120, page * 120 + 120);
  const group = list.find((g) => g.id === key) ?? list[0];
  return (
    <>
      <p>
        Inspect matching byte positions in one recording. Groups share a prefix and length. A shared
        prefix alone cannot identify a module or signal. Byte positions start at 1. Select up to
        four bytes. Signed fields use two’s complement after bit selection.
      </p>
      <div className="vf-top">
        <label>
          Find a group
          <input
            type="search"
            placeholder="Name or hex prefix"
            value={text}
            onChange={(e) => {
              go(0);
              search(e.target.value);
            }}
          />
        </label>
        {group && (
          <label>
            Frame group
            <select value={group.id} onChange={(e) => choose(e.target.value)}>
              {list.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.prefix} · {g.name} · {g.size} B · ×{g.rows.length}
                </option>
              ))}
            </select>
          </label>
        )}
        {shown.length > 120 && (
          <div className="visit-tools">
            <div>
              <button disabled={!page} onClick={() => go(page - 1)}>
                Previous
              </button>
              <button disabled={(page + 1) * 120 >= shown.length} onClick={() => go(page + 1)}>
                Next
              </button>
            </div>
          </div>
        )}
      </div>
      <p>
        Groups shown · {shown.length} of {groups.length}. Frames excluded from calculations ·{' '}
        {omitted}. Requests, negative responses, damaged frames and short records stay in the frame
        list. A custom value has no assumed units.
      </p>
      {group && <Calculator key={group.id} group={group} origin={origin} />}
    </>
  );
}

export function OtherFrames() {
  const [value, set] = useState<Archive>();
  const [raw, type] = useState('');
  const [error, fail] = useState('');
  const [waiting, wait] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  async function read(file?: File) {
    if (waiting) return;
    fail('');
    set(undefined);
    wait(true);
    try {
      if (file && !/\.ndjson$/i.test(file.name))
        throw new Error('Choose a WRAITH frame export with the .ndjson extension.');
      const data = file ? await readFrameBlob(file) : manualFrames(raw);
      set(data);
      type('');
    } catch (e) {
      fail(errorText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <section className="visit-frames diag-panel" aria-label="Imported VPW frames">
      <div className="button-row">
        <button
          type="button"
          disabled={waiting}
          className="button"
          onClick={() => pick.current?.click()}
        >
          <FileInput size={15} />
          Open frame export
        </button>
        <input
          hidden
          type="file"
          aria-label="VPW frame export"
          accept=".ndjson"
          ref={pick}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) void read(file);
          }}
        />
        {(value || raw || error) && (
          <button
            disabled={waiting}
            type="button"
            className="text-button"
            onClick={() => {
              type('');
              fail('');
              set(undefined);
            }}
          >
            Clear private frames
          </button>
        )}
      </div>
      {waiting ? (
        <p role="status">Rechecking frames…</p>
      ) : value ? (
        <div className="vf-stack">
          <p>
            {value.origin.includes('example')
              ? 'Synthetic example'
              : value.origin === 'fixture'
                ? 'Detached fixture'
                : 'Unverified origin'}{' '}
            · {value.frames.length} frames · {value.origin}. Keep the original recording. Frame
            exports omit session health and adapter errors.
          </p>
          <FieldInspector archive={value} origin={value.origin} />
          <VpwExplorer {...value} />
        </div>
      ) : (
        <>
          <label className="diag-field">
            One VPW frame per line, with header and checksum
            <textarea
              maxLength={524288}
              rows={5}
              spellCheck={false}
              placeholder="Paste hex bytes from a recording"
              value={raw}
              onChange={(e) => {
                type(e.target.value);
                fail('');
              }}
            />
          </label>
          <button
            className="button"
            type="button"
            disabled={!raw.trim()}
            onClick={() => void read()}
          >
            Inspect pasted frames
          </button>
        </>
      )}
      {error && (
        <p className="diag-caution" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
