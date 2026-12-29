import { useEffect, useEffectEvent, useRef } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isDesktop } from '../native';
import type { Diagnostics } from '../diagnostics/useDiagnostics';
import { errorText } from './download';

type Props = {
  dirty: boolean;
  diagnostics: Diagnostics;
  onLogs: () => void;
  notify: (text: string, kind?: 'info' | 'error') => void;
};

/** Watch the active webview once, even while a stream updates its samples.
 * A native close request during logging is a stop, never a discard. */
export default function CloseGuard({ dirty, diagnostics: d, onLogs, notify }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const atRisk = dirty || d.pendingExports > 0;
  const requestClose = useEffectEvent((event: { preventDefault(): void }) => {
    if (d.hardware || d.task === 'replay') {
      event.preventDefault();
      void d.cancel();
      notify('Stop requested. Check the result and save any readings before closing.');
    } else if (atRisk) {
      event.preventDefault();
      if (!dialog.current?.open) dialog.current?.showModal();
    }
  });
  const warn = useEffectEvent((e: unknown) =>
    notify('Close protection is unavailable. Keep a copy of your work. ' + errorText(e), 'error'),
  );
  useEffect(() => {
    if (!isDesktop) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    getCurrentWindow()
      .onCloseRequested((event) => {
        if (disposed) event.preventDefault();
        else requestClose(event);
      })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch((error) => {
        if (!disposed) warn(error);
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, []);

  useEffect(() => {
    if (!atRisk && !d.hardware) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [atRisk, d.hardware]);
  if (!isDesktop) return null;

  return (
    <dialog className="close-guard" ref={dialog} aria-labelledby="close-guard-title">
      <h2 id="close-guard-title">Keep your work before closing</h2>
      {dirty && <p>The open project has changes. Use Export to keep a copy.</p>}
      {d.pendingExports > 0 && (
        <p>
          {d.pendingExports} vehicle {d.pendingExports === 1 ? 'session has' : 'sessions have'} no
          saved log. Save JSON or NDJSON from Live data.
        </p>
      )}
      <p>Closing clears the workspace and its history. Check that downloads have finished.</p>
      <div className="button-row">
        <button className="button primary" onClick={() => dialog.current?.close()}>
          Keep working
        </button>
        {d.pendingExports > 0 && (
          <button
            className="button"
            onClick={() => {
              dialog.current?.close();
              onLogs();
            }}
          >
            View logs
          </button>
        )}
        <button
          className="button ghost warn-text"
          disabled={!!d.task}
          onClick={() =>
            void getCurrentWindow()
              .destroy()
              .catch((error) => {
                dialog.current?.close();
                notify(errorText(error), 'error');
              })
          }
        >
          Discard and close
        </button>
      </div>
    </dialog>
  );
}
