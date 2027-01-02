import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/exo-2/latin-500.css';
import '@fontsource/exo-2/latin-600.css';
import '@fontsource/exo-2/latin-700.css';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { applyTheme, storedTheme } from './ui/theme';
import './styles.css';
import './diagnostics/diagnostics.css';

// Apply the saved theme before the first render so nothing paints in the wrong colors.
applyTheme(storedTheme());

async function start() {
  const startup = isTauri()
    ? await invoke<unknown>('pid00_startup').catch(() => ({ kind: 'invalid' }))
    : null;
  const root = ReactDOM.createRoot(document.getElementById('root')!);
  if (startup !== null) {
    const kind = (startup as { kind?: unknown })?.kind;
    const { default: ReviewWindow } =
      kind === 'snapshot' ||
      kind === 'invalidSnapshot' ||
      kind === 'codes' ||
      kind === 'invalidCodes'
        ? await import('./diagnostics/SnapshotWindow')
        : await import('./diagnostics/Pid00Window');
    root.render(
      <React.StrictMode>
        <ReviewWindow startup={startup} />
      </React.StrictMode>,
    );
    return;
  }
  const { default: App } = await import('./App');
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
void start();
