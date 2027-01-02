import { useRef, useState } from 'react';
import { ChevronDown, FileInput, ScanLine } from 'lucide-react';
import { errorText } from '../ui/download';
import { type Archive, type Origin, manualFrames, readFrameBlob } from './frameArchive';
import VpwExplorer from './VpwExplorer';

const labels: Record<Origin, string> = {
  listener: 'Passive listener',
  fixture: 'Detached fixture',
  monitor: 'RX monitor',
  example: 'Synthetic example',
  'scope-example': 'Synthetic scope',
  scope: 'Scope candidates',
  'vpw-file': 'Saved VPW result',
  'elm-serial': 'ELM transcript',
  'elm-example': 'Synthetic ELM example',
  'raw-input': 'Manually supplied bytes',
};

export default function FrameArchiveView({ busy = false }: { busy?: boolean }) {
  const picker = useRef<HTMLInputElement>(null);
  const [loading, setLoading] = useState(false);
  const [archive, setArchive] = useState<Archive | null>(null);
  const [issue, setIssue] = useState('');
  const [raw, setRaw] = useState('');
  const generation = useRef(0);
  const disabled = loading || busy;
  function clear() {
    generation.current++;
    setArchive(null);
    setIssue('');
    setRaw('');
    setLoading(false);
  }
  async function open(file?: File) {
    if (disabled) return;
    const input = raw;
    clear();
    const op = generation.current;
    setLoading(true);
    try {
      const value = file ? await readFrameBlob(file) : manualFrames(input);
      if (op === generation.current) setArchive(value);
    } catch (e) {
      if (op === generation.current) {
        setIssue(errorText(e));
        if (!file) setRaw(input);
      }
    } finally {
      if (op === generation.current) setLoading(false);
    }
  }
  return (
    <details className="saved-evidence link-review">
      <summary>
        <ScanLine size={15} /> VPW frame file or pasted bytes <span className="tag">Offline</span>
        <ChevronDown size={14} />
      </summary>
      <section className="diag-panel" aria-label="Imported VPW frames">
        <div className="button-row">
          <button
            className="button"
            type="button"
            disabled={disabled}
            onClick={() => picker.current?.click()}
          >
            <FileInput size={14} />
            Open frame export
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            accept=".ndjson"
            aria-label="VPW frame export"
            disabled={disabled}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void open(file);
            }}
          />
          {(loading || issue || archive || raw) && (
            <button className="text-button" type="button" onClick={clear}>
              {loading ? 'Cancel review' : 'Clear private frames'}
            </button>
          )}
        </div>
        <p className="fine-print">
          Reopen an <b>All frames</b> NDJSON export, or paste VPW hex from a recording below. The
          bytes stay here. No commands are sent.
        </p>
        {!archive && !loading && (
          <>
            <label className="diag-field">
              One VPW frame per line, with header and checksum
              <textarea
                className="vpw-paste"
                rows={4}
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                disabled={disabled}
                placeholder="48 6B 10 41 00 08 10 80 00 BB"
                value={raw}
                onChange={(e) => {
                  setRaw(e.target.value);
                  setIssue('');
                }}
              />
            </label>
            <button
              className="button small"
              type="button"
              disabled={disabled || !raw.trim()}
              onClick={() => void open()}
            >
              Inspect pasted frames
            </button>
          </>
        )}
        {loading && <p role="status">Rechecking recorded fields against the frame bytes…</p>}
        {issue && (
          <p className="diag-caution" role="alert">
            {issue}
          </p>
        )}
        {archive && (
          <>
            <strong>
              {labels[archive.origin]} · {archive.frames.length.toLocaleString()} frames
            </strong>
            <p className="diag-caution">
              Unverified origin. A checksum cannot prove where a frame came from. A frame export
              omits serial errors, local commands and the recording's health data. Preserve the
              originals.
            </p>
            <VpwExplorer key={generation.current} frames={archive.frames} origin={archive.origin} />
          </>
        )}
      </section>
    </details>
  );
}
