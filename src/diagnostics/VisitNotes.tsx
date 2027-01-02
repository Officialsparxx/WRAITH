import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronDown, Clock3, Plus } from 'lucide-react';
import { downloadFile } from '../ui/download';
import type { LinkCaptureSummary } from './linkCaptureLog';

const events = [
  'Recording started',
  'Plug connected',
  'Key off',
  'Key on',
  'Engine off',
  'Recording stopped',
  'Plug removed',
  'Observation',
];
interface Marker {
  hostUnixMs: number;
  elapsedMs: number;
  event: string;
  note: string;
  latestFileSnapshot: {
    startedAt: string;
    lastTick: number | null;
    edges: number;
    frames: number;
  } | null;
}

export default function VisitNotes({
  summary,
  standalone,
}: {
  summary?: LinkCaptureSummary;
  standalone: boolean;
}) {
  const [marks, setMarks] = useState<Marker[]>([]);
  const [event, setEvent] = useState(events[0]);
  const [note, setNote] = useState('');
  const [saved, setSaved] = useState(0);
  const first = useRef(0);
  const pending = saved < marks.length;
  useEffect(() => {
    if (!standalone || (!pending && !note)) return;
    const confirm = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', confirm);
    return () => window.removeEventListener('beforeunload', confirm);
  }, [standalone, pending, note]);
  function add() {
    if (marks.length >= 300) return;
    const at = performance.now();
    if (!marks.length) first.current = at;
    const latestFileSnapshot = summary
      ? {
          startedAt: summary.startedAt,
          lastTick: summary.lastTick,
          edges: summary.edges,
          frames: summary.frames,
        }
      : null;
    setMarks([
      ...marks,
      {
        hostUnixMs: Date.now(),
        elapsedMs: Math.round(at - first.current),
        event,
        note: note.trim(),
        latestFileSnapshot,
      },
    ]);
    setNote('');
  }
  function save() {
    const data = {
      schemaVersion: 1,
      artifactType: 'wraith-visit-notes',
      provenance: 'operator-notes',
      hardwareVerified: false,
      marks,
    };
    downloadFile(
      'wraith-private-notes-' + marks[0].hostUnixMs + '.json',
      JSON.stringify(data, null, 2) + '\n',
      'application/json',
    );
    setSaved(marks.length);
  }
  return (
    <details className="diag-details visit-notes">
      <summary>
        <Clock3 size={14} /> Visit notes{' '}
        {marks.length ? '· ' + marks.length + (pending ? ' · Unsaved' : ' · Export requested') : ''}{' '}
        <ChevronDown size={14} />
      </summary>
      <p className="fine-print">
        Mark what you observe using this computer’s clock. While following files, the latest visible
        counters may lag the board. These notes cannot verify plug state. Export before closing or
        switching views.
      </p>
      <form
        className="diag-row"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label className="diag-field">
          Event
          <select value={event} onChange={(e) => setEvent(e.target.value)}>
            {events.map((e) => (
              <option key={e}>{e}</option>
            ))}
          </select>
        </label>
        <label className="diag-field grow">
          Optional note
          <input
            type="text"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What did you see?"
          />
        </label>
        <button type="submit" className="button small" disabled={marks.length >= 300}>
          <Plus size={14} /> Mark event
        </button>
        <button type="button" className="button small" disabled={!marks.length} onClick={save}>
          <ArrowDownToLine size={14} /> Save private notes
        </button>
      </form>
      {marks.length > 0 && (
        <ol className="visit-list">
          {marks.map((m, i) => (
            <li key={i}>
              <time dateTime={new Date(m.hostUnixMs).toISOString()}>
                {new Date(m.hostUnixMs).toLocaleTimeString()}
              </time>
              <strong>{m.event}</strong> {m.note}
              {m.latestFileSnapshot && (
                <span>
                  {' '}
                  · Last visible tick {m.latestFileSnapshot.lastTick ?? 'unknown'} ·{' '}
                  {m.latestFileSnapshot.frames} frames
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {marks.length >= 300 && (
        <p className="diag-caution">
          300 entries reached. Export this journal before starting a fresh view.
        </p>
      )}
    </details>
  );
}
