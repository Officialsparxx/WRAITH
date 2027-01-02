import { createRoot } from 'react-dom/client';
import { LockKeyhole } from 'lucide-react';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/exo-2/latin-600.css';
import '@fontsource/exo-2/latin-700.css';
import '../styles.css';
import './field.css';
import WraithMark from '../ui/WraithMark';
import SnapshotComparison from './SnapshotComparison';
import { selectSnapshot } from './snapshotDiff';

declare const __REFERENCE__: { text: string; sha256: string; name: string } | null;
const first = __REFERENCE__
  ? selectSnapshot(__REFERENCE__.text, __REFERENCE__.sha256, __REFERENCE__.name)
  : undefined;
// A misplaced drop must not navigate away from the selected records.
for (const kind of ['dragover', 'drop']) document.addEventListener(kind, (e) => e.preventDefault());
createRoot(document.getElementById('root')!).render(
  <main className="field">
    <div className="field-brand">
      <WraithMark size={34} />
      <strong>WRAITH</strong>
      <span>
        <LockKeyhole size={14} />
        Offline review
      </span>
    </div>
    <header className="field-header">
      <div>
        <h1>Compare two snapshots</h1>
        <p>Riviera · J1850 VPW · Mode 01 · 17 channels</p>
      </div>
    </header>
    <SnapshotComparison initial={first} />
    <footer>
      Each row is one sequential request and reply. Choose a row to review the original bytes. The
      viewer cannot transmit a request. Keep exports private.
    </footer>
  </main>,
);
