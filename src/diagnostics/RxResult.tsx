import { useState } from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { downloadFile } from '../ui/download';
import { visibleBytes } from './serialTrace';
import { endReasons, type RxReview } from './linkRx';
import { hexText } from './vpw';
import VpwExplorer from './VpwExplorer';

export default function RxResult({
  review,
  imported = false,
  running = false,
}: {
  review: RxReview;
  imported?: boolean;
  running?: boolean;
}) {
  const [hex, setHex] = useState(false);
  const [page, setPage] = useState(0);
  const { capture, bytes, frames, elapsedMs, bufferFull, invalid, partial, omitted } = review;
  const pages = Math.ceil((capture?.chunks.length ?? 0) / 12);
  const current = Math.max(0, Math.min(page, pages - 1));
  return (
    <section className="diag-panel rx-result" aria-label="WRAITH-Link receiver stream">
      <div className="diag-meta">
        <strong>{imported ? 'Imported · unverified' : 'WRAITH-Link RX · monitor only'}</strong>
        <span>0 vehicle queries</span>
        {capture && <span>{new Date(capture.startedAtUnixMs).toLocaleString()}</span>}
      </div>
      <p>
        <strong>
          {capture
            ? endReasons[capture.reason]
            : running
              ? 'Listening for complete messages'
              : 'Incomplete live preview'}
        </strong>
        {' · ' + (elapsedMs / 1000).toFixed(3) + ' s · ' + frames.length + ' frames'}
      </p>
      {capture ? (
        <p>
          {capture.beforeStopBytes} serial bytes before stop · {bytes - capture.beforeStopBytes}{' '}
          closing bytes{capture.stopConfirmed ? ' (includes the 9-byte stop acknowledgment)' : ''}
        </p>
      ) : (
        <p>{bytes} serial bytes · elapsed time comes from the host clock</p>
      )}
      {capture && (
        <p className={capture.stopConfirmed ? 'fine-print' : 'diag-caution'}>
          {capture.stopConfirmed
            ? 'Receiver acknowledged stop.'
            : 'Stop unconfirmed. Keep this capture as incomplete.'}
        </p>
      )}
      {bufferFull && (
        <p className="diag-caution">Receiver buffer full. Some messages may be missing.</p>
      )}
      {!!(invalid || partial || omitted) && (
        <p className="diag-caution">
          {invalid} invalid records · {omitted} omitted from table
          {partial ? ' · partial last line' : ''}. Keep the private log for exact bytes.
        </p>
      )}
      {!frames.length && (
        <p className="diag-caution">
          No complete frame observed. This receiver has no heartbeat. Silence cannot verify the
          connection or rule out bus activity.
        </p>
      )}
      <p className="fine-print">
        Times mark computer receive batches. RX forwards complete messages it accepts. It may omit
        damaged or late signals. An observed reply is independent of the desktop request test.
      </p>
      {capture && (
        <>
          <button
            type="button"
            className="button small"
            onClick={() =>
              downloadFile(
                'wraith-private-' + capture.startedAtUnixMs + '.rx.json',
                JSON.stringify(capture) + '\n',
                'application/json',
              )
            }
          >
            <ArrowDownToLine size={14} /> Save private receiver log
          </button>
          {pages > 0 && (
            <details className="diag-details">
              <summary>Serial batches · includes partial lines and terminal bytes</summary>
              <div className="vpw-page">
                <button type="button" className="button small" onClick={() => setHex(!hex)}>
                  {hex ? 'Show escaped bytes' : 'Show hex bytes'}
                </button>
                <button
                  type="button"
                  className="button small"
                  disabled={!current}
                  onClick={() => setPage(current - 1)}
                >
                  Previous batches
                </button>
                <span>
                  {current + 1} / {pages}
                </span>
                <button
                  type="button"
                  className="button small"
                  disabled={current + 1 >= pages}
                  onClick={() => setPage(current + 1)}
                >
                  Next batches
                </button>
              </div>
              <div className="vpw-stream rx-stream" tabIndex={0}>
                {capture.chunks.slice(current * 12, current * 12 + 12).map((chunk, i) => (
                  <p key={i}>
                    <strong>{chunk.elapsedMs} ms</strong> ·{' '}
                    <code>
                      {chunk.bytes.length
                        ? hex
                          ? hexText(chunk.bytes)
                          : visibleBytes(chunk.bytes)
                        : 'Host timer · no bytes'}
                    </code>
                  </p>
                ))}
              </div>
            </details>
          )}
        </>
      )}
      <VpwExplorer frames={frames} origin="monitor" />
    </section>
  );
}
