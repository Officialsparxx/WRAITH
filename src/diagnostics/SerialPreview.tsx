import { useEffect, useState } from 'react';
import { Cable, ChevronDown } from 'lucide-react';
import type { Diagnostics } from './useDiagnostics';
import { tracePreview } from './bridge';
import { checkPreview } from './traceHistory';
import { visibleBytes } from './serialTrace';
import { hexText } from './vpw';

export default function SerialPreview({ diagnostics: d }: { diagnostics: Diagnostics }) {
  const [snapshot, setSnapshot] = useState<ReturnType<typeof checkPreview> | null>(null);
  const [issue, setIssue] = useState(false);
  const [hex, setHex] = useState(false);
  const enabled = d.showSerial;
  const running = d.hardware && d.task !== 'monitor';
  useEffect(() => {
    setSnapshot(null);
    setIssue(false);
    if (!enabled) return;
    let gone = false;
    let timer: number | undefined;
    async function update() {
      try {
        const v = await tracePreview();
        if (gone) return;
        // A display refresh may lose the race with a data write. Leave the
        // previous rows in place until a later refresh or the operation ends.
        if (v != null) setSnapshot(checkPreview(v));
        setIssue(false);
      } catch {
        if (gone) return;
        setIssue(true);
      }
      if (!gone && running) timer = window.setTimeout(update, 300);
    }
    void update();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [enabled, running, d.traceRevision]);
  const rows = snapshot?.trace.exchanges ?? [];
  return (
    <details
      className="saved-evidence link-review serial-preview"
      open={enabled}
      onToggle={(e) => {
        if (e.currentTarget.open !== enabled) d.setShowSerial(e.currentTarget.open);
      }}
    >
      <summary>
        <Cable size={15} /> Recent ELM traffic{' '}
        <span className="tag">{running && enabled ? 'Updating' : 'Private'}</span>
        <ChevronDown size={14} />
      </summary>
      {enabled && (
        <section className="diag-panel" aria-label="Recent ELM traffic">
          <p className="fine-print">
            Latest desktop operation · up to eight commands. Updates during ELM checks and data
            collection. TX records accepted serial writes. RX can include incomplete data. Use the
            private transcript for the full exchange. RX monitor recordings are separate.
          </p>
          {issue && (
            <p className="diag-caution">
              Preview unavailable. Check the saved operation after it finishes.
            </p>
          )}
          {!snapshot && !issue && (
            <p>{running ? 'Waiting for the serial recorder…' : 'No ELM recording in memory.'}</p>
          )}
          {snapshot && (
            <>
              <div className="vpw-page">
                <span>
                  #{snapshot.id} · {new Date(snapshot.trace.startedAtUnixMs).toLocaleString()} ·{' '}
                  {snapshot.commands} commands
                </span>
                <button type="button" className="button small" onClick={() => setHex((v) => !v)}>
                  {hex ? 'Preview escaped text' : 'Preview hex'}
                </button>
              </div>
              {snapshot.trace.truncated && (
                <p className="diag-caution">
                  Recording limit reached. These rows may no longer be current.
                </p>
              )}
              {!!snapshot.trace.partialTxBytes && (
                <p>Incomplete TX · {snapshot.trace.partialTxBytes} bytes</p>
              )}
              <div
                className="vpw-stream"
                tabIndex={0}
                role="region"
                aria-label="ELM command preview"
              >
                <table>
                  <thead>
                    <tr>
                      <th>TX time</th>
                      <th>Command</th>
                      <th>RX bytes</th>
                      <th>Most recent first · first 180 bytes per command</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows
                      .slice()
                      .reverse()
                      .map((row, i) => {
                        const bytes = row.response?.slice(0, 180);
                        return (
                          <tr key={snapshot.commands - i}>
                            <td>{row.elapsedMs} ms</td>
                            <td>
                              <code>{row.command}</code>
                            </td>
                            <td>{row.receivedBytes}</td>
                            <td>
                              {bytes == null ? (
                                'Setup reply omitted'
                              ) : bytes.length ? (
                                <code>
                                  {hex ? hexText(bytes) : visibleBytes(bytes)}
                                  {row.receivedBytes > bytes.length ? ' …' : ''}
                                </code>
                              ) : (
                                'No bytes captured'
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
    </details>
  );
}
