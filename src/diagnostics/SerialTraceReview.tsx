import { useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Cable, ChevronDown, FileInput } from 'lucide-react';
import { downloadFile, errorText } from '../ui/download';
import {
  checkTrace,
  inspectTrace,
  serialExamples,
  serialOutcomes,
  traceExample,
  visibleBytes,
  SERIAL_FILE_LIMIT,
  type Transcript,
} from './serialTrace';
import { savedVpw } from './vpwDetail';
import { hexText, type VpwFrame } from './vpw';
import RxResult from './RxResult';
import { reviewReceiver, rxFileLimit, type RxReview } from './linkRx';
import VpwExplorer from './VpwExplorer';
import { checkList, type TraceHistory } from './traceHistory';

function Trace({ trace, fromFile }: { trace: Transcript; fromFile: boolean }) {
  const [page, setPage] = useState(0);
  const [hex, setHex] = useState(false);
  const { frames, labels, summary, omitted, setupOnly } = useMemo(
    () => inspectTrace(trace),
    [trace],
  );
  const count = trace.exchanges.length;
  const offset = page * 20;
  return (
    <div className="diag-evidence">
      <div className="diag-meta">
        <strong>
          {trace.provenance === 'synthetic'
            ? 'Synthetic transcript · no hardware'
            : (fromFile ? 'Imported snapshot · ' : 'Desktop snapshot · ') +
              new Date(trace.startedAtUnixMs).toLocaleString()}
        </strong>
        <span>
          {trace.preference === 'auto' ? 'Auto search' : 'J1850 VPW selected'} · {trace.baudRate}{' '}
          baud
        </span>
        <span>{trace.exchanges.filter((r) => r.response).length} diagnostic commands</span>
      </div>
      {(trace.truncated || trace.partialTxBytes > 0) && (
        <p className="diag-caution">
          {trace.truncated && 'Storage limit reached. The remaining data was not captured. '}
          {trace.partialTxBytes > 0 &&
            'Incomplete host command · ' + trace.partialTxBytes + ' bytes.'}
        </p>
      )}
      <p>
        Times are measured from serial open. TX means the driver accepted a command. RX shows the
        bytes returned through that serial port. Adapter setup replies are counted only.
      </p>
      {setupOnly && (
        <p className="diag-caution">
          No complete diagnostic command recorded. The transcript cannot show whether a vehicle
          would have replied.
        </p>
      )}
      {omitted > 0 && (
        <p className="diag-caution">
          {omitted} frames omitted from the decoded table. Use the private transcript to retain the
          entire captured serial stream.
        </p>
      )}
      <div className="saved-channels" aria-label="Transaction evidence">
        {Object.entries(summary.counts).map(([kind, n]) => (
          <span key={kind}>
            {serialOutcomes[kind as keyof typeof serialOutcomes]} · <b>{n}</b>
          </span>
        ))}
      </div>
      <div className="vpw-page">
        <button type="button" className="button small" onClick={() => setHex(!hex)}>
          {hex ? 'Show escaped text' : 'Show serial hex'}
        </button>
        <button
          type="button"
          className="button small"
          disabled={!page}
          onClick={() => setPage(page - 1)}
        >
          Previous
        </button>
        <span>
          {count ? offset + 1 : 0}–{Math.min(count, offset + 20)} of {count}
        </span>
        <button
          type="button"
          className="button small"
          disabled={offset + 20 >= count}
          onClick={() => setPage(page + 1)}
        >
          Next
        </button>
        <button
          type="button"
          className="button small"
          onClick={() =>
            downloadFile(
              'wraith-serial-counts.json',
              JSON.stringify(summary, null, 2) + '\n',
              'application/json',
            )
          }
        >
          <ArrowDownToLine size={14} /> Save serial counts
        </button>
        <button
          type="button"
          className="button small"
          onClick={() =>
            downloadFile(
              'wraith-private-' + trace.startedAtUnixMs + '.elm.json',
              JSON.stringify(trace) + '\n',
              'application/json',
            )
          }
        >
          <ArrowDownToLine size={14} /> Save private transcript
        </button>
      </div>
      <div className="vpw-stream" tabIndex={0} role="region" aria-label="ELM serial bytes">
        <table>
          <thead>
            <tr>
              <th>Host TX</th>
              <th>Command</th>
              <th>Last RX</th>
              <th>Count</th>
              <th>Received data</th>
            </tr>
          </thead>
          <tbody>
            {trace.exchanges.slice(offset, offset + 20).map((row, index) => (
              <tr key={offset + index}>
                <td>{row.elapsedMs} ms</td>
                <td>
                  <code>{row.command}</code>
                </td>
                <td>{row.lastByteMs == null ? '—' : row.lastByteMs + ' ms'}</td>
                <td>{row.receivedBytes} B</td>
                <td>
                  <strong>{serialOutcomes[labels[offset + index]]}</strong>
                  <br />
                  {row.response == null ? (
                    'Adapter setup · omitted'
                  ) : row.response.length ? (
                    <code>{hex ? hexText(row.response) : visibleBytes(row.response)}</code>
                  ) : (
                    'No bytes captured'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {frames.length > 0 && (
        <>
          <p className="diag-caution">
            Individual VPW lines below are for inspection. A matching line cannot establish the
            result of the overall operation. Times mark the end of each serial response.
          </p>
          <VpwExplorer
            frames={frames}
            origin={trace.provenance === 'synthetic' ? 'elm-example' : 'elm-serial'}
          />
        </>
      )}
    </div>
  );
}

// These optional callbacks access only the in-memory desktop recorder.
export default function SerialTraceReview({
  busy = false,
  latest,
  history,
  onClear,
  revision,
}: {
  busy?: boolean;
  latest?: (id?: number) => Promise<unknown>;
  history?: TraceHistory;
  onClear?: () => void;
  revision?: number;
}) {
  const [scenario, setScenario] = useState<keyof typeof serialExamples>('matching');
  const [saved, setSaved] = useState<VpwFrame[] | null>(null);
  const [receiver, setReceiver] = useState<RxReview | null>(null);
  const [state, setState] = useState<{ trace: Transcript; fromFile: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  async function read(file?: File, id?: number) {
    if (busy || loading) return;
    setState(null);
    setReceiver(null);
    setSaved(null);
    setLoading(true);
    setError('');
    try {
      if (file && (!file.size || file.size > SERIAL_FILE_LIMIT))
        throw new Error('Choose an ELM transcript up to 12 MiB.');
      const parsed: unknown = file
        ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
        : await latest?.(id);
      const wrapper = parsed as { protocolVersion?: number; ok?: boolean; result?: unknown };
      const value =
        file && wrapper?.protocolVersion === 1 && wrapper.ok === true ? wrapper.result : parsed;
      if (!value)
        throw new Error(
          id !== undefined
            ? 'This operation has expired. Refresh the history.'
            : 'No current ELM snapshot. Look in recent operations for an earlier recording.',
        );
      const savedFrames = file ? savedVpw(value) : null;
      if (savedFrames) {
        setSaved(savedFrames);
      } else if (file && (value as { artifactType?: string }).artifactType === 'wraith-link-rx') {
        if (file.size > rxFileLimit) throw new Error('Choose a receiver log up to 3 MiB.');
        setReceiver(reviewReceiver(value));
      } else setState({ trace: checkTrace(value), fromFile: !!file });
    } catch (e) {
      setError(e instanceof SyntaxError ? 'Expected a JSON transcript.' : errorText(e));
    } finally {
      setLoading(false);
    }
  }
  return (
    <details className="saved-evidence link-review">
      <summary>
        <Cable size={15} /> ELM serial transcript or RX log <span className="tag">Private</span>
        <ChevronDown size={14} />
      </summary>
      <section className="diag-panel" aria-label="ELM transcript review">
        <div className="diag-row">
          {latest && (
            <button
              type="button"
              className="button"
              disabled={busy || loading}
              onClick={() => void read()}
            >
              Load last ELM operation
            </button>
          )}
          <button
            type="button"
            className="button"
            disabled={busy || loading}
            onClick={() => picker.current?.click()}
          >
            <FileInput size={14} /> Open transcript
          </button>
          <input
            hidden
            ref={picker}
            type="file"
            aria-label="ELM transcript file"
            accept=".json"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (file) void read(file);
            }}
          />
          {(state || receiver || saved) && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setState(null);
                setReceiver(null);
                setSaved(null);
              }}
            >
              Dismiss transcript
            </button>
          )}
        </div>
        {history && (
          <History
            key={revision}
            history={history}
            busy={busy || loading}
            onRead={(id) => void read(undefined, id)}
            onClear={() => {
              if (state && !state.fromFile && !state.trace.provenance) setState(null);
              setError('');
              onClear?.();
            }}
          />
        )}
        <p className="fine-print">
          Open a .elm.json transcript, .rx.json log or saved VPW result without opening a port. The
          desktop holds up to eight ELM operations in memory. Older recordings expire as capacity
          fills or when the app closes. Save important transcripts promptly. Raw responses may
          identify the car. RX monitor files stay separate.
        </p>
        <div className="diag-row">
          <label className="diag-field grow">
            Serial example
            <select
              value={scenario}
              disabled={busy || loading}
              onChange={(e) => setScenario(e.target.value as keyof typeof serialExamples)}
            >
              {Object.entries(serialExamples).map(([key, label]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={busy || loading}
            onClick={() => {
              setError('');
              setReceiver(null);
              setSaved(null);
              setState({ trace: traceExample(scenario), fromFile: false });
            }}
          >
            Review serial example
          </button>
        </div>
        {error && (
          <p role="alert" className="diag-caution">
            {error}
          </p>
        )}
        {saved && (
          <div className="diag-evidence">
            <strong>Imported VPW data · unverified origin</strong>
            <p>
              Validated frame contents only. This file cannot establish the original session,
              controller or response timing.
            </p>
            <VpwExplorer frames={saved} origin="vpw-file" />
          </div>
        )}
        {receiver && <RxResult review={receiver} imported />}
        {state && (
          <Trace
            key={state.trace.provenance === 'synthetic' ? scenario : state.trace.startedAtUnixMs}
            {...state}
          />
        )}
      </section>
    </details>
  );
}

function History({
  history,
  busy,
  onRead,
  onClear,
}: {
  history: TraceHistory;
  busy: boolean;
  onRead: (id: number) => void;
  onClear: () => void;
}) {
  const [items, set] = useState<ReturnType<typeof checkList>>();
  const [selected, select] = useState(0);
  const [loading, wait] = useState(false);
  const [error, fail] = useState('');
  const [confirm, ask] = useState(false);
  const disabled = busy || loading;
  async function refresh() {
    wait(true);
    ask(false);
    fail('');
    set(undefined);
    try {
      const records = checkList(await history.list());
      select(records[0]?.id ?? 0);
      set(records);
    } catch (e) {
      fail(errorText(e));
    } finally {
      wait(false);
    }
  }
  async function clear() {
    wait(true);
    fail('');
    try {
      await history.clear();
      set([]);
      select(0);
      onClear();
    } catch (e) {
      fail(errorText(e));
    } finally {
      wait(false);
      ask(false);
    }
  }
  const entry = items?.find((x) => x.id === selected);
  return (
    <div className="diag-evidence">
      <div className="diag-row">
        <button
          className="button small"
          type="button"
          disabled={disabled}
          onClick={() => void refresh()}
        >
          Review recent operations
        </button>
        {items?.length === 0 && <span role="status">No ELM history in memory.</span>}
        {entry && items && (
          <>
            <label className="diag-field grow">
              Recorded ELM operation
              <select
                disabled={disabled}
                value={selected}
                onChange={(e) => {
                  select(Number(e.target.value));
                  ask(false);
                }}
              >
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    #{item.id} · {new Date(item.startedAtUnixMs).toLocaleTimeString()} ·{' '}
                    {item.diagnosticCommands} queries{item.truncated ? ' · cut off' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="button small"
              type="button"
              disabled={disabled}
              onClick={() => {
                ask(false);
                onRead(selected);
              }}
            >
              Load selected operation
            </button>
          </>
        )}
      </div>
      {entry && (
        <div className="vpw-page">
          <span>
            {new Date(entry.startedAtUnixMs).toLocaleString()} · {entry.commands} commands ·{' '}
            {entry.responseBytes} diagnostic RX bytes
          </span>
          {!confirm ? (
            <button
              type="button"
              disabled={disabled}
              className="text-button"
              onClick={() => ask(true)}
            >
              Clear ELM history
            </button>
          ) : (
            <>
              <span className="diag-caution">
                Discard all in-memory ELM recordings? Saved files are unchanged.
              </span>
              <button
                className="button small"
                type="button"
                disabled={disabled}
                onClick={() => ask(false)}
              >
                Keep history
              </button>
              <button
                className="button small"
                type="button"
                disabled={disabled}
                onClick={() => void clear()}
              >
                Discard ELM recordings
              </button>
            </>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="diag-caution">
          {error}
        </p>
      )}
    </div>
  );
}
