import { ShieldCheck } from 'lucide-react';
import WraithMark from '../ui/WraithMark';
import { parseSnapshot } from './linkSnapshot';
import { snapshotReport, type SnapshotReport } from './snapshotReport';
import CodesView from './CodesView';
import { parseCodes, type CodesReport } from './linkCodes';
import SnapshotView from './SnapshotView';
import './field.css';

export default function SnapshotWindow({ startup }: { startup: unknown }) {
  const input = startup as { kind?: unknown; text?: unknown; synthetic?: unknown };
  const codes = input.kind === 'codes' || input.kind === 'invalidCodes';
  const fragment: { report?: CodesReport; issue?: string } = {};
  const initial: { report?: SnapshotReport; issue?: string } = {};
  try {
    if (codes) {
      if (
        input.kind !== 'codes' ||
        typeof input.text !== 'string' ||
        typeof input.synthetic !== 'boolean'
      )
        throw new Error(
          'Choose one local .codes.tsv file of up to 512 bytes. Use an absolute path.',
        );
      fragment.report = parseCodes(input.text, input.synthetic);
    } else {
      if (
        input.kind !== 'snapshot' ||
        typeof input.text !== 'string' ||
        typeof input.synthetic !== 'boolean'
      )
        throw new Error(
          'Choose one local .snapshot.tsv file of up to 4 KiB. Use an absolute path.',
        );
      initial.report = snapshotReport(parseSnapshot(input.text, input.synthetic));
    }
  } catch (e) {
    (codes ? fragment : initial).issue = e instanceof Error ? e.message : 'Cannot read this file.';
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
          <h1>{codes ? 'Stored code fragment' : 'Riviera readings'}</h1>
          <p>J1850 VPW · no serial access or vehicle commands</p>
        </div>
      </header>
      {codes ? (
        <CodesView standalone startup={fragment} />
      ) : (
        <SnapshotView standalone startup={initial} />
      )}
      <footer>
        Keep the original TSV and the separate engineering log together. This window only reads the
        file selected for review.
      </footer>
    </main>
  );
}
