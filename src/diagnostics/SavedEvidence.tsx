import { useRef, useState } from 'react';
import { ChevronDown, FileInput, FileSearch, X } from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import { reviewDiscovery, reviewStatus } from './bridge';
import { EmissionResult } from './StatusCheck';
import { hex, protocolName, signal } from './session';
import type { DiscoveryReview, EmissionStatus } from './types';

const outcomes: Record<DiscoveryReview['summary']['calibrationCheck'], string> = {
  reported: 'Reported IDs · checked against the saved replies',
  'not-included': 'No ID check included',
  'legacy-unchecked': 'Earlier format · IDs withheld because response bytes are unavailable',
  'not-advertised': 'Required ID fields were not advertised',
  'no-reply': 'No reply within the ID query window',
};

function DiscoveryResult({ data }: { data: DiscoveryReview }) {
  const { summary, calibrationIds, selectedSource, responders } = data;
  const channels = summary.availableMeasurementPids;
  return (
    <div className="diag-evidence" role="region" aria-label="Discovery review">
      <div className="diag-meta">
        <span className="tag">
          {summary.provenance === 'scripted-replay'
            ? 'Scripted example'
            : 'Imported · unverified source'}
        </span>
        <span>
          {protocolName[summary.protocol]} · ECU 0x{selectedSource}
        </span>
      </div>
      <strong>{channels.length} measurement channels advertised</strong>
      <p>
        Responders · {responders.map((source) => '0x' + source).join(', ')} ·{' '}
        {summary.adapterCheckIncluded ? 'Adapter check included' : 'No adapter check included'}
      </p>
      <p className={summary.supportPayloadsChecked ? '' : 'warn-text'}>
        {summary.supportPayloadsChecked
          ? 'PID list matches the saved support bitmaps.'
          : 'Earlier format · PID list only. The original bitmaps are unavailable.'}
      </p>
      <div className="saved-channels">
        {channels.map((pid) => (
          <span key={pid}>
            <code>{hex(pid)}</code> {signal(pid)?.name}
          </span>
        ))}
      </div>
      <strong>{outcomes[summary.calibrationCheck]}</strong>
      {calibrationIds.map((id, i) => (
        <p key={i}>
          <code>{id}</code>
        </p>
      ))}
      <p>
        {summary.emissionsIncluded
          ? 'Emissions evidence is shown below.'
          : summary.emissionStatusSupported
            ? 'Status was advertised. No emissions report was included.'
            : 'The status PID was not advertised.'}{' '}
        This file cannot establish PCM identity, stock software or backup support.
      </p>
      <button
        type="button"
        className="text-button"
        title="Omits calibration IDs, source addresses, codes, raw bytes, port and adapter details."
        onClick={() =>
          downloadFile(
            'wraith-discovery-summary.json',
            JSON.stringify(summary, null, 2) + '\n',
            'application/json',
          )
        }
      >
        Save discovery summary
      </button>
    </div>
  );
}

// This viewer deliberately has no callback to populate the connection,
// responder selection or active diagnostic results from an imported file.
export default function SavedEvidence({ busy }: { busy: boolean }) {
  const picker = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'discovery' | 'status'>('discovery');
  const [loading, setLoading] = useState(false);
  const [issue, setIssue] = useState('');
  const [discovery, setDiscovery] = useState<DiscoveryReview | null>(null);
  const [status, setStatus] = useState<EmissionStatus | null>(null);
  function clear() {
    setDiscovery(null);
    setStatus(null);
    setIssue('');
  }
  async function open(file: File) {
    if (loading || busy) return;
    clear();
    setLoading(true);
    try {
      const limit = mode === 'discovery' ? 128 : 64;
      if (!file.size || file.size > limit * 1024)
        throw new Error('Choose a nonempty JSON report up to ' + limit + ' KiB.');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (mode === 'discovery') {
        const review = await reviewDiscovery(text);
        setDiscovery(review);
        setStatus(review.emissions);
      } else setStatus(await reviewStatus(text));
    } catch (error) {
      setIssue(errorText(error));
    } finally {
      setLoading(false);
    }
  }
  return (
    <details className="saved-evidence">
      <summary>
        <FileSearch size={15} /> Review saved reports
        <span className="tag">Offline</span>
        <ChevronDown size={14} />
      </summary>
      <section className="diag-panel" aria-label="Saved diagnostic reports">
        <div className="diag-row">
          <label className="diag-field">
            Report type
            <select
              value={mode}
              disabled={loading || busy}
              onChange={(e) => {
                clear();
                setMode(e.target.value as typeof mode);
              }}
            >
              <option value="discovery">Discovery and optional checks</option>
              <option value="status">Emissions status</option>
            </select>
          </label>
          <button
            type="button"
            className="button"
            onClick={() => picker.current?.click()}
            disabled={busy || loading}
          >
            <FileInput size={14} /> {loading ? 'Checking…' : 'Open report'}
          </button>
          <input
            hidden
            type="file"
            accept=".json,application/json"
            aria-label="Saved diagnostic report"
            ref={picker}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void open(file);
            }}
          />
          {(discovery || status || issue) && (
            <button className="text-button" type="button" onClick={clear}>
              <X size={14} /> Dismiss report
            </button>
          )}
          <p className="fine-print">
            Opens a saved JSON file. Your port settings and live results stay separate.
          </p>
        </div>
        {issue && (
          <p className="diag-caution" role="alert">
            {issue}
          </p>
        )}
        {discovery && <DiscoveryResult data={discovery} />}
        {status && <EmissionResult result={status} imported />}
      </section>
    </details>
  );
}
