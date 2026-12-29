import { useState } from 'react';
import { ArrowDownToLine } from 'lucide-react';
import { isDesktop, saveArtifact } from '../native';
import { downloadFile, errorText } from '../ui/download';

interface Props {
  kind: 'adapter' | 'discovery' | 'emissions';
  report: object;
  label: string;
  disabled?: boolean;
  exampleName?: string;
}

// Bind success and failure messages to the precise snapshot that was saved.
// Adding a new check must not make an earlier discovery file look current.
export default function SaveEvidence({ kind, report, label, disabled, exampleName }: Props) {
  const text = JSON.stringify(report, null, 2) + '\n';
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; path?: string; issue?: string }>();
  const current = feedback?.text === text ? feedback : undefined;
  async function save() {
    if (saving || disabled) return;
    if (!isDesktop) {
      if (exampleName) downloadFile(exampleName + '.json', text, 'application/json');
      return;
    }
    setSaving(true);
    setFeedback(undefined);
    try {
      setFeedback({ text, path: await saveArtifact(kind, text) });
    } catch (error) {
      setFeedback({ text, issue: errorText(error) });
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="text-button"
        onClick={() => void save()}
        disabled={disabled || saving}
      >
        <ArrowDownToLine size={14} />
        {saving ? 'Saving…' : label}
      </button>
      {current?.path && (
        <p className="diag-save-path" role="status">
          Saved to {current.path}
        </p>
      )}
      {current?.issue && (
        <p className="diag-caution" role="alert">
          {current.issue}
        </p>
      )}
      {feedback && !current && !saving && <p>Report changed. Save again to keep this version.</p>}
    </>
  );
}
