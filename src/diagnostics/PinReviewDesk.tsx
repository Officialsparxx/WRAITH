import { createRoot } from 'react-dom/client';
import { LockKeyhole } from 'lucide-react';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/exo-2/latin-600.css';
import '@fontsource/exo-2/latin-700.css';
import '../styles.css';
import './field.css';
import PinReviewPanel from './PinReviewPanel';
import WraithMark from '../ui/WraithMark';

function App() {
  return (
    <main className="field pin-desk">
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
          <h1>Review a Link recording</h1>
          <p>Rev C · J1850 VPW · Mode 01 snapshot or Mode 03 stored-code frame</p>
        </div>
      </header>
      <PinReviewPanel />
      <footer>
        This viewer reads local files only. It cannot contact the car or repeat a request. No file
        authenticates a controller or establishes electrical safety. Keep recordings and exports
        private.
      </footer>
    </main>
  );
}
for (const kind of ['dragover', 'drop']) document.addEventListener(kind, (e) => e.preventDefault());
createRoot(document.getElementById('root')!).render(<App />);
