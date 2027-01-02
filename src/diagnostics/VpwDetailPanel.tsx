import { useState } from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { downloadFile } from '../ui/download';
import type { Diagnostics } from './useDiagnostics';
import { saveDetail } from './vpwDetail';
import { fieldName, octet } from './vpw';

function FieldPicker({
  pids,
  label,
  button,
  busy,
  onRead,
}: {
  pids: number[];
  label: string;
  button: string;
  busy: boolean;
  onRead: (pid: number) => void;
}) {
  const [selected, setSelected] = useState<number>();
  const pid = selected != null && pids.includes(selected) ? selected : pids[0];
  if (!pids.length) return null;
  return (
    <div className="diag-row">
      <label className="diag-field grow">
        {label}
        <select value={pid} disabled={busy} onChange={(e) => setSelected(Number(e.target.value))}>
          {pids.map((id) => (
            <option value={id} key={id}>
              {octet(id)} · {fieldName(id)}
            </option>
          ))}
        </select>
      </label>
      <button className="button small" disabled={busy} type="button" onClick={() => onRead(pid)}>
        {button}
      </button>
    </div>
  );
}

export default function VpwDetailPanel({ diagnostics: d }: { diagnostics: Diagnostics }) {
  const discovery = d.discovery;
  if (
    !discovery ||
    discovery.protocol !== 'j1850-vpw' ||
    d.connection.protocol !== 'j1850-vpw' ||
    !discovery.rawSupportPayloads?.length
  )
    return null;
  const latest = d.detail;
  const busy = !!d.task;
  return (
    <details className="diag-details">
      <summary>Additional VPW data · source 0x{discovery.ecuSource}</summary>
      <p className="fine-print">
        Each action opens a new session and repeats discovery. Read one advertised field, including
        status bits and paired sensor values. These actions never clear codes.
      </p>
      <FieldPicker
        label="Advertised current field"
        button="Read field"
        busy={busy}
        pids={discovery.supportedPids.filter((id) => fieldName(id))}
        onRead={(pid) => void d.readDetail({ kind: 'current', pid })}
      />
      <div className="button-row">
        <button
          className="button small"
          type="button"
          disabled={busy}
          onClick={() => void d.readDetail({ kind: 'pending' })}
        >
          Check pending codes
        </button>
        <button
          className="button small"
          type="button"
          disabled={busy}
          onClick={() => void d.readDetail({ kind: 'freeze-index' })}
        >
          Check freeze frame
        </button>
      </div>
      <p className="fine-print">
        The pending check requests Mode 07. A silent module gives no determination. The freeze check
        requests the frame 00 support map and its trigger code when available.
      </p>
      {latest && (
        <div className="diag-evidence" role="region" aria-label="VPW data result">
          <strong>
            Source 0x{latest.source} · {latest.frames.length}{' '}
            {latest.frames.length === 1 ? 'frame' : 'frames'}
          </strong>
          {latest.frames.map((frame, i) => (
            <div key={i}>
              <p>{frame.detail}</p>
              <code>{frame.hex}</code>
            </div>
          ))}
          {latest.kind === 'pending' && (
            <p className="fine-print">
              Pending codes are separate from confirmed codes. These frames contain no independent
              total.
            </p>
          )}
          {latest.freeze &&
            (latest.freeze.trigger ? (
              <FieldPicker
                label="Stored freeze field"
                button="Read freeze value"
                pids={latest.freeze.pids}
                busy={busy}
                onRead={(pid) =>
                  void d.readDetail({ kind: 'freeze-value', pid, trigger: latest.freeze!.trigger })
                }
              />
            ) : (
              <p>No stored trigger for frame 00. Values are unavailable.</p>
            ))}
          <p className="fine-print">
            Save the response before another request. The ELM transcript includes other modules and
            serial errors.
          </p>
          <button
            className="button small"
            type="button"
            onClick={() =>
              downloadFile(
                'wraith-private-vpw-' + latest.kind + '.json',
                JSON.stringify(saveDetail(latest), null, 2) + '\n',
                'application/json',
              )
            }
          >
            <ArrowDownToLine size={14} /> Save VPW data
          </button>
        </div>
      )}
    </details>
  );
}
