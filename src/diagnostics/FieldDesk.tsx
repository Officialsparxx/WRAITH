import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronDown, CheckCircle2, CircleX, ShieldCheck, Stethoscope } from 'lucide-react';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/exo-2/latin-600.css';
import '@fontsource/exo-2/latin-700.css';
import '../styles.css';
import './diagnostics.css';
import WraithMark from '../ui/WraithMark';
import FirstContactView from './FirstContactView';
import LinkCapture from './LinkCapture';
import CodesView from './CodesView';
import SnapshotView from './SnapshotView';
import VisitReviewPanel from './VisitReviewPanel';
import LinkPulseView, { LinkScopeView } from './LinkPulseView';
import SerialTraceReview from './SerialTraceReview';
import FrameArchiveView from './FrameArchiveView';
import WriteLab from './WriteLabView';
import { decodeScalar, inspectVpw, vpwCrc } from './vpw';
import { example } from './linkReview';
import { samplePulse } from './linkPulse';
import { parseScope, scopeExample } from './linkScope';
import { advance, trial } from './writeLab';
import './field.css';

const checks: [string, () => boolean][] = [
  ['J1850 checksum', () => vpwCrc([...new TextEncoder().encode('123456789')]) === 0x4b],
  ['PID support mask', () => example('match').fixture?.reply?.supported?.join(' ') === '5 12 17'],
  ['Echo excluded', () => example('echo').frames.length === 0],
  [
    'Corruption withheld',
    () => inspectVpw('48 6B 10 41 00 08 10 80 00 BA', 0, 'example').kind === 'damaged',
  ],
  ['Engine speed', () => decodeScalar(0x0c, [0x0f, 0xa0])?.value === 1000],
  [
    'Input window',
    () =>
      parseScope(scopeExample('reply')).frames.length === 1 &&
      parseScope(scopeExample('noise')).frames.length === 0,
  ],
  ['Clipping flagged', () => samplePulse('clipped').peakMv === null],
  ['Write blocked', () => advance(trial('program', 'identity')).phase === 'blocked'],
];

function SelfCheck() {
  const [results, set] = useState<boolean[]>([]);
  const passed = results.filter(Boolean).length;
  return (
    <section className="field-check" aria-label="Local viewer checks">
      <button
        className="button"
        onClick={() =>
          set(
            checks.map(([, check]) => {
              try {
                return check();
              } catch {
                return false;
              }
            }),
          )
        }
      >
        <Stethoscope size={16} /> Run offline checks
      </button>
      {results.length > 0 && (
        <details open={passed !== checks.length}>
          <summary>
            <span role="status">
              {passed} of {checks.length} passed · software only
            </span>
          </summary>
          <ul>
            {checks.map(([name], i) => (
              <li key={name}>
                {results[i] ? <CheckCircle2 size={14} /> : <CircleX size={14} />}
                {name} · {results[i] ? 'Pass' : 'Fail'}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function FieldDesk() {
  return (
    <main className="field">
      <div className="field-brand">
        <WraithMark size={34} />
        <strong>WRAITH</strong>
        <span>
          <ShieldCheck size={14} /> Local files only
        </span>
      </div>
      <header className="field-header">
        <div>
          <h1>Diagnostic review</h1>
          <p>1997 Buick Riviera · L67 · J1850 VPW</p>
        </div>
        <SelfCheck />
      </header>
      <details className="field-guide">
        <summary>
          <strong>First contact</strong> <span>What counts as a reply?</span>
          <ChevronDown size={16} />
        </summary>
        <ol>
          <li>
            <strong>Passive Rev C listener</strong> records input only. Open its matching files
            here. USB heartbeats cannot establish a working path to the car.
          </li>
          <li>
            <strong>Independent reply</strong> requires a complete message with a valid checksum. A
            request or its echo is insufficient. Keep each source separate. A source address alone
            cannot identify this PCM.
          </li>
          <li>
            <strong>Desktop adapter check</strong> tests the serial connection. Only a separately
            qualified VPW interface can run the one-request test. The Rev C listener, input scope
            and detached fixture do not qualify.
          </li>
          <li>
            <strong>Keep the original files.</strong> Save private serial evidence before another
            desktop operation. Use Counts only to omit raw bytes. All write exercises here use a
            fictional controller.
          </li>
        </ol>
        <p>
          Keep experimental transmit firmware off the car. This file never installs firmware, opens
          a serial port or sends a command.
        </p>
      </details>
      <FirstContactView standalone />
      <SnapshotView standalone />
      <CodesView />
      <VisitReviewPanel />
      <LinkCapture busy={false} standalone />
      <LinkScopeView />
      <LinkPulseView />
      <SerialTraceReview />
      <FrameArchiveView />
      <WriteLab />
      <footer>
        Saved data stays on this computer. Private exports can contain vehicle identifiers. This
        viewer never verifies hardware.
      </footer>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<FieldDesk />);
