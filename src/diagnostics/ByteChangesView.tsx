import { useMemo, useState } from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { downloadFile } from '../ui/download';
import { byteChanges, groupBytes, groupCsv, series, type Group } from './byteChanges';
import { octet, type VpwFrame } from './vpw';

function ByteChart({ group, origin }: { group: Group; origin: string }) {
  const changes = useMemo(() => byteChanges(group), [group]);
  const [selected, setSelected] = useState<number>();
  const active = changes[selected ?? -1] ?? changes.find((row) => row.changes) ?? changes.at(-1)!;
  const values = series(group, active.index);
  const x = (i: number) => 46 + (values.length === 1 ? 378 : (i * 760) / (values.length - 1));
  const y = (n: number) => 140 - (n * 122) / 255;
  return (
    <>
      <div className="vpw-page">
        <span>
          Byte {active.index + 1} · range {active.min}–{active.max} · {active.changes} changes
        </span>
        <button
          className="button small"
          type="button"
          onClick={() =>
            downloadFile(
              'wraith-private-byte-' + (active.index + 1) + '.csv',
              groupCsv(group, active.index, origin),
              'text/csv',
            )
          }
        >
          <ArrowDownToLine size={14} /> Save private byte CSV
        </button>
      </div>
      <div className="pulse-graph">
        <svg
          viewBox="0 0 840 160"
          role="img"
          aria-label={
            'Byte ' + (active.index + 1) + ' over the last ' + values.length + ' matching frames'
          }
        >
          <rect x="46" y="18" width="760" height="122" rx="4" fill="var(--hull-0)" />
          {[0, 64, 128, 192, 255].map((n) => (
            <g key={n}>
              <text className="pulse-axis" x="38" y={y(n) + 4} textAnchor="end">
                {n}
              </text>
              <line x1={46} x2={806} y1={y(n)} y2={y(n)} stroke="var(--seam-2)" />
            </g>
          ))}
          {values.map((v, i) => (
            <circle
              key={i}
              cx={x(i)}
              cy={y(v)}
              r={values.length > 120 ? 1.6 : 3.1}
              fill="var(--core)"
            >
              <title>
                Observation {group.rows.length - values.length + i + 1} · {v} · 0x{octet(v)}
              </title>
            </circle>
          ))}
        </svg>
      </div>
      <p className="fine-print">
        Last {values.length} occurrences in recording order. Each dot is one raw byte from 0 to 255.
        Horizontal spacing shows order only. The CSV includes all {group.rows.length} matching
        frames.
      </p>
      <div
        className="vpw-stream byte-table"
        tabIndex={0}
        role="region"
        aria-label="Byte differences"
      >
        <table>
          <thead>
            <tr>
              <th>Position</th>
              <th>First</th>
              <th>Latest</th>
              <th>Changed bits</th>
              <th>Changes</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((row) => (
              <tr key={row.index}>
                <td>
                  <button
                    type="button"
                    className="button small"
                    aria-pressed={row.index === active.index}
                    onClick={() => setSelected(row.index)}
                  >
                    Byte {row.index + 1}
                  </button>
                </td>
                <td>
                  <code>{octet(row.first)}</code>
                </td>
                <td>
                  <code>{octet(row.last)}</code>
                </td>
                <td>
                  <code>
                    {Array.from(row.mask.toString(2).padStart(8, '0'), (b, i) =>
                      b === '1' ? <b key={i}>1</b> : <span key={i}>0</span>,
                    )}
                  </code>
                </td>
                <td>{row.changes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fine-print">
        Choose a position to plot it. The mask marks each bit that changed at least once, most
        significant bit first. The last byte is the checksum and is excluded from the comparison.
      </p>
    </>
  );
}

function Groups({ frames, origin }: { frames: VpwFrame[]; origin: string }) {
  const [prefix, setPrefix] = useState(3);
  const [key, setKey] = useState('');
  const { groups, omitted } = useMemo(() => groupBytes(frames, prefix), [frames, prefix]);
  const chosen = groups.find((g) => g.key === key) ?? groups[0];
  return (
    <>
      <p className="fine-print">
        Only complete checksum-matching frames in the current filter are compared. A common prefix
        does not prove the source or meaning of a field.
      </p>
      <div className="diag-row">
        <label className="diag-field">
          Match leading bytes
          <select
            value={prefix}
            onChange={(e) => {
              setPrefix(Number(e.target.value));
              setKey('');
            }}
          >
            {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>
                {n ? n + ' bytes' : 'Length only'}
              </option>
            ))}
          </select>
        </label>
        <label className="diag-field grow">
          Matching group
          <select
            disabled={!chosen}
            value={chosen?.key ?? ''}
            onChange={(e) => setKey(e.target.value)}
          >
            {groups.map((g) => (
              <option key={g.key} value={g.key}>
                {g.prefix || 'Any prefix'} · {g.length} bytes · {g.rows.length} frames
              </option>
            ))}
          </select>
        </label>
      </div>
      {!!omitted && (
        <p className="diag-caution">
          512 groups visible. Filter the frame list to include {omitted} additional records.
        </p>
      )}
      {!chosen ? (
        <p>No comparable data in this filter.</p>
      ) : (
        <ByteChart group={chosen} origin={origin} key={chosen.key} />
      )}
    </>
  );
}

export default function ByteChangesView({
  frames,
  origin,
}: {
  frames: VpwFrame[];
  origin: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className="diag-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Compare byte changes</summary>
      {open && <Groups frames={frames} origin={origin} />}
    </details>
  );
}
