import { ShieldCheck } from 'lucide-react';
import WraithMark from '../ui/WraithMark';
import FirstContactView from './FirstContactView';
import { type FirstContact, singleFixture } from './firstContact';
import './field.css';

export default function Pid00Window({ startup }: { startup: unknown }) {
  const input = startup as { kind?: unknown; text?: unknown };
  let result: FirstContact | undefined;
  let issue: string | undefined;
  try {
    if ((input.kind !== 'probe' && input.kind !== 'fixture') || typeof input.text !== 'string')
      throw new Error(
        'Choose one local .probe.txt or .fixture.txt file of up to 512 bytes. The launch option requires an absolute path.',
      );
    result = singleFixture(input.text, input.kind === 'probe' ? 'PROBE' : 'FIXTURE');
  } catch (e) {
    issue = e instanceof Error ? e.message : 'The original record could not be read.';
  }
  return (
    <main className="field">
      <div className="field-brand">
        <WraithMark size={34} />
        <strong>WRAITH</strong>
        <span>
          <ShieldCheck size={14} />
          File review only
        </span>
      </div>
      <header className="field-header">
        <div>
          <h1>PID 00 result</h1>
          <p>J1850 VPW · no serial access or vehicle commands</p>
        </div>
      </header>
      <FirstContactView standalone initial={result} initialIssue={issue} />
      <footer>
        Check the original file and test conditions before interpreting a result. Opening a file
        does not verify a vehicle connection.
      </footer>
    </main>
  );
}
