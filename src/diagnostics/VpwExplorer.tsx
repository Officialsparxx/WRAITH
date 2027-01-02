import { useMemo, useState } from 'react';
import { ArrowDownToLine, ChevronLeft, ChevronRight, Filter } from 'lucide-react';
import { downloadFile } from '../ui/download';
import { fieldName, octet, vpwSummary, type FrameKind, type VpwFrame } from './vpw';
import ByteChangesView from './ByteChangesView';
import { frameBlob, type Origin } from './frameArchive';
import './vpw.css';

const kinds: Record<FrameKind, string> = {
  request: 'Request',
  reply: 'Reply',
  negative: 'Negative',
  unknown: 'Raw',
  damaged: 'Withheld',
};
const pageSize = 20;
const stamp = (frame: VpwFrame) => (frame.ms == null ? '—' : (frame.ms / 1000).toFixed(3) + ' s');

function Support({ frames }: { frames: VpwFrame[] }) {
  const pages = new Map<string, VpwFrame>();
  for (const row of frames) {
    if (row.supported && row.source != null && row.pid != null)
      pages.set(row.source + '/' + octet(row.pid), row);
  }
  if (!pages.size) return null;
  return (
    <details className="diag-details">
      <summary>Advertised PIDs · latest page per source</summary>
      {[...pages].map(([key, row]) => (
        <div key={key}>
          <p>
            Source 0x{row.source} · Page {octet(row.pid!)} · {stamp(row)}
          </p>
          <div className="saved-channels">
            {row.supported!.map((pid) => (
              <span key={pid}>
                <code>{octet(pid)}</code>
                {fieldName(pid) ?? (pid % 32 === 0 ? 'Next support page' : 'Raw only')}
              </span>
            ))}
            {!row.supported!.length && <span>No support bits set</span>}
          </div>
        </div>
      ))}
    </details>
  );
}

export default function VpwExplorer({ frames, origin }: { frames: VpwFrame[]; origin: Origin }) {
  const [source, setSource] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [recent, setRecent] = useState(true);
  const { counts, sources, latest, discovery } = useMemo(() => vpwSummary(frames), [frames]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const bytes = query.replace(/\s+/g, '');
    const hex = /^[a-f0-9]+$/.test(bytes);
    return frames.filter(
      (f) =>
        (!kind || kind === f.kind) &&
        (!source || source === f.source) &&
        (!query ||
          f.detail.toLowerCase().includes(query) ||
          (hex && f.hex.replaceAll(' ', '').toLowerCase().includes(bytes))),
    );
  }, [frames, kind, source, search]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(pages - 1, page);
  const offset = current * pageSize;
  const rows = recent
    ? filtered
        .slice(Math.max(0, filtered.length - offset - pageSize), filtered.length - offset)
        .reverse()
    : filtered.slice(offset, offset + pageSize);
  function save() {
    downloadFile(
      'wraith-vpw-' + origin + '-private.ndjson',
      frameBlob({ origin, frames }),
      'application/x-ndjson',
    );
  }
  if (!frames.length) return null;
  return (
    <section className="vpw" aria-label="VPW frame review">
      <div className="vpw-counts">
        {(Object.keys(kinds) as FrameKind[]).map((id) => (
          <button
            type="button"
            key={id}
            data-kind={id}
            aria-pressed={kind === id}
            onClick={() => {
              setKind(kind === id ? '' : id);
              setPage(0);
            }}
          >
            {kinds[id]} <strong>{counts[id]}</strong>
          </button>
        ))}
      </div>
      <p className="vpw-discovery">
        {discovery.length
          ? 'PID 00 reply · ' + discovery.map((id) => 'source 0x' + id).join(', ')
          : 'No validated PID 00 reply in these frames.'}{' '}
        A source byte alone cannot identify the installed PCM.
      </p>
      {latest.length > 0 && (
        <div className="vpw-last" aria-label="Last valid measurements">
          {latest
            .filter((f) => !source || source === f.source)
            .map((f) => (
              <div key={f.source + '/' + f.pid}>
                <small>
                  0x{f.source} · PID {octet(f.pid!)} · {stamp(f)}
                </small>
                <span>{f.reading!.name}</span>
                <b>
                  {Number(f.reading!.value.toFixed(4))} <small>{f.reading!.unit}</small>
                </b>
              </div>
            ))}
        </div>
      )}
      {latest.length > 0 && (
        <p className="fine-print">
          Last valid readings by source and PID. The timestamps show when each value was observed.
        </p>
      )}
      <Support frames={frames} />
      <div className="diag-row">
        <label className="diag-field grow">
          Search frames
          <input
            type="search"
            placeholder="Hex bytes, PID or signal"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />
        </label>
        <label className="diag-field">
          Frame source
          <select
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setPage(0);
            }}
          >
            <option value="">All sources</option>
            {sources.map((id) => (
              <option key={id} value={id}>
                0x{id}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button"
          type="button"
          onClick={() => {
            setRecent(!recent);
            setPage(0);
          }}
        >
          {recent ? 'Newest first' : 'Oldest first'}
        </button>
        {(kind || search || source) && (
          <button
            className="text-button"
            type="button"
            onClick={() => {
              setKind('');
              setSource('');
              setSearch('');
              setPage(0);
            }}
          >
            <Filter size={14} /> Clear filters
          </button>
        )}
      </div>
      <ByteChangesView frames={filtered} origin={origin} />
      <div className="vpw-page">
        <span>
          {filtered.length} of {frames.length} frames {kind && '· ' + kinds[kind as FrameKind]}
        </span>
        <button
          type="button"
          className="button small"
          disabled={!current}
          aria-label="Previous frames"
          onClick={() => setPage(current - 1)}
        >
          <ChevronLeft size={15} />
        </button>
        <span>
          {current + 1} / {pages}
        </span>
        <button
          type="button"
          className="button small"
          disabled={current + 1 >= pages}
          aria-label="Next frames"
          onClick={() => setPage(current + 1)}
        >
          <ChevronRight size={15} />
        </button>
      </div>
      <div className="vpw-stream" tabIndex={0} role="region" aria-label="Recorded bytes">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Source</th>
              <th>Type</th>
              <th>Frame including CRC</th>
              <th>Interpretation</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} data-kind={row.kind}>
                <td>{stamp(row)}</td>
                <td>{row.source ? '0x' + row.source : '—'}</td>
                <td>
                  <b>{kinds[row.kind]}</b>
                  <small>{row.reported}</small>
                </td>
                <td>
                  <code>{row.hex}</code>
                </td>
                <td>{row.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p>No frames match these filters.</p>}
      </div>
      <div className="diag-row">
        <button type="button" className="button small" onClick={save}>
          <ArrowDownToLine size={15} /> All frames · NDJSON
        </button>
        <p className="fine-print">
          Private export includes every frame in recording order, even when filtered. Keep the
          originals. Bytes may contain identifiers.
        </p>
      </div>
    </section>
  );
}
