import { useRef, useState } from 'react';
import { ChevronDown, FileInput, Play, Radio } from 'lucide-react';
import { errorText } from '../ui/download';
import { type FirstContact, cases, contactExample, readFirstContact } from './firstContact';
import { type VpwFrame, fieldName, octet, pid00Request } from './vpw';
import DigitalTraceView from './DigitalTraceView';
import { readDigital, type DigitalReview } from './digitalTrace';
import './firstContact.css';

export function SupportMask({
  frame,
  source,
  supported,
}: {
  frame: string;
  source: string;
  supported: number[];
}) {
  const bytes = frame.toUpperCase().split(' ');
  const mask = bytes.slice(5, 9);
  return (
    <div className="pid00-source">
      <div className="pid00-meta">
        <strong>Source 0x{source}</strong>
        <span>
          Support mask <code>{mask.join(' ')}</code>
        </span>
        <span>
          CRC <code>{bytes[9]}</code> · valid
        </span>
      </div>
      <p className="pid00-hex">
        <code>{bytes.join(' ')}</code>
      </p>
      <p>
        Advertised PIDs · <code>{supported.map(octet).join(' ') || 'None'}</code>
      </p>
      <div className="pid00-map" aria-label={'PID support for source ' + source}>
        {mask.map((value, i) => (
          <div key={i}>
            <span>
              {octet(i * 8 + 1)}–{octet(i * 8 + 8)}
            </span>
            <code>{parseInt(value, 16).toString(2).padStart(8, '0')}</code>
          </div>
        ))}
      </div>
      {supported.length > 0 && (
        <ul className="pid00-pids">
          {supported.map((pid) => (
            <li key={pid}>
              <code>{octet(pid)}</code>{' '}
              {pid === 32 ? 'Next support page' : (fieldName(pid) ?? 'Encoded field')}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ContactCard({
  value,
  disabled,
  onFiles,
  trace,
  traceIssue,
  clear,
}: {
  value: FirstContact;
  disabled: boolean;
  onFiles: (files: File[]) => void;
  trace?: DigitalReview;
  traceIssue: string;
  clear: () => void;
}) {
  const f = value.fixture;
  const conflict = trace?.disputed;
  return (
    <div
      className="pid00-result"
      data-result={value.frames.length && !conflict ? 'reply' : 'other'}
      role="region"
      aria-label="PID 00 outcome"
    >
      <div className="pid00-meta">
        <span className="tag">
          {value.kind === 'probe'
            ? 'PROBE v1 · One-request attempt · unverified origin'
            : value.kind === 'fixture'
              ? 'Isolated FIXTURE v1'
              : value.kind === 'serial'
                ? 'ELM transcript'
                : 'Saved VPW check'}
        </span>
        <span>
          {value.example ? 'Synthetic example · no hardware' : 'Imported file · unverified origin'}
        </span>
      </div>
      <h3>{conflict ? 'Result disputed by the digital trace' : value.heading}</h3>
      <p>
        {conflict
          ? 'The two-line result and digital observations could not be reconciled. Keep both originals. Any PID list is withheld during this comparison.'
          : value.explanation}
      </p>
      {value.kind === 'probe' && (
        <p>
          Planned request <code>{pid00Request}</code> · single attempt
        </p>
      )}
      {value.kind === 'fixture' && (
        <p>
          Planned request <code>{pid00Request}</code> · detached test only
        </p>
      )}
      {f && !value.example && (value.kind === 'fixture' || value.kind === 'probe') && (
        <DigitalTraceView
          profile={value.kind === 'probe' ? 'PROBE' : 'FIXTURE'}
          disabled={disabled}
          onFiles={onFiles}
          review={trace}
          issue={traceIssue}
          clear={clear}
        />
      )}
      {f && (
        <dl className="pid00-measures">
          <div>
            <dt>Result</dt>
            <dd>
              {f.code} · {f.outcome}
            </dd>
          </div>
          <div>
            <dt>Detached boot GPIO10</dt>
            <dd>{f.startupMv} mV</dd>
          </div>
          <div>
            <dt>Timer starts</dt>
            <dd>{f.pulses} / 25</dd>
          </div>
          <div>
            <dt>Echo edges</dt>
            <dd>{f.echoEdges} / 50</dd>
          </div>
          <div>
            <dt>Last echo edge</dt>
            <dd>{f.lastEchoUs ? f.lastEchoUs + ' µs' : '—'}</dd>
          </div>
          <div>
            <dt>Later edges</dt>
            <dd>{f.rxEdges}</dd>
          </div>
          <div>
            <dt>Candidate start</dt>
            <dd>{f.startUs ? f.startUs + ' µs' : '—'}</dd>
          </div>
          <div>
            <dt>After release</dt>
            <dd>{f.reply ? f.startUs - f.lastEchoUs + ' µs' : '—'}</dd>
          </div>
          <div>
            <dt>Max poll gap</dt>
            <dd>{f.maxGapUs ? f.maxGapUs + ' µs' : '—'}</dd>
          </div>
          <div>
            <dt>Discarded / bad CRC</dt>
            <dd>
              {f.discarded} / {f.badCrc}
            </dd>
          </div>
        </dl>
      )}
      {value.timing && <p className="pid00-meta">{value.timing}</p>}
      {!conflict &&
        value.frames.map((frame: VpwFrame) => (
          <SupportMask
            key={frame.source}
            source={frame.source!}
            frame={frame.hex}
            supported={frame.supported!}
          />
        ))}
      <p className="fine-print">
        Raw{' '}
        {value.kind === 'probe'
          ? 'PROBE record'
          : value.kind === 'fixture'
            ? 'fixture record'
            : value.kind === 'serial'
              ? 'serial outcome · escaped bytes'
              : 'reply frames'}
      </p>
      <pre tabIndex={0} aria-label="Raw PID 00 outcome">
        {value.raw}
      </pre>
      <p className="diag-caution">
        A valid frame alone cannot identify the installed PCM or qualify transmission. Keep the
        original private file.
      </p>
    </div>
  );
}

export default function FirstContactView({
  busy = false,
  standalone = false,
  initial,
  initialIssue,
}: {
  busy?: boolean;
  standalone?: boolean;
  initial?: FirstContact;
  initialIssue?: string;
}) {
  const chooser = useRef<HTMLInputElement>(null);
  const [scenario, select] = useState<keyof typeof cases>('probe');
  const [result, set] = useState<FirstContact | undefined>(initial);
  const [issue, fail] = useState(initialIssue ?? '');
  const [loading, wait] = useState(false);
  const [trace, compare] = useState<DigitalReview>();
  const [recordId, nextRecord] = useState(0);
  const [traceIssue, traceFail] = useState('');
  function clearTrace() {
    compare(undefined);
    traceFail('');
  }
  const disabled = busy || loading;
  async function open(files: File[], traceOnly = false) {
    if (!files.length || disabled) return;
    const logs = files.filter((f) => f.name.toLowerCase().endsWith('.log'));
    const records = files.filter((f) => !logs.includes(f));
    clearTrace();
    nextRecord((id) => id + 1);
    if (traceOnly && records.length) {
      traceFail('Select a matching .log file to compare digital edges.');
      return;
    }
    if (records.length) set(undefined);
    fail('');
    wait(true);
    try {
      if (records.length > 1 || logs.length > 1)
        throw new Error('Choose one saved result and at most one matching edge log.');
      const current = records.length ? await readFirstContact(records[0]) : result;
      set(current);
      if (logs.length) {
        if (
          !current?.fixture ||
          current.example ||
          (current.kind !== 'fixture' && current.kind !== 'probe')
        )
          throw new Error(
            'Open a valid .fixture.txt or .probe.txt result with its matching edge log.',
          );
        try {
          compare(
            await readDigital(current.kind === 'probe' ? 'PROBE' : 'FIXTURE', current.raw, logs[0]),
          );
        } catch (e) {
          traceFail(errorText(e));
        }
      }
    } catch (e) {
      fail(errorText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className="saved-evidence link-review pid00-box"
      id="pid00"
      open={standalone || undefined}
    >
      <summary>
        <Radio size={15} /> One request · 01 00 <span className="tag">Offline</span>
        <ChevronDown size={14} />
      </summary>
      <section
        className="diag-panel"
        aria-label="One-request file review"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void open(Array.from(e.dataTransfer.files));
        }}
      >
        <p className="fine-print">
          Drop a .probe.txt or .fixture.txt file, saved VPW check or single-query ELM transcript
          here. You can include the matching digital .log file. No port access or repeat request.
        </p>
        <div className="diag-row">
          <button
            type="button"
            className="button primary"
            disabled={disabled}
            onClick={() => chooser.current?.click()}
          >
            <FileInput size={15} />
            Open one result
          </button>
          <input
            type="file"
            ref={chooser}
            hidden
            disabled={disabled}
            multiple
            accept=".txt,.json,.log"
            aria-label="PID 00 result file"
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              void open(files);
            }}
          />
          <label className="diag-field grow">
            One-request example
            <select
              value={scenario}
              disabled={disabled}
              onChange={(e) => select(e.target.value as keyof typeof cases)}
            >
              {Object.entries(cases).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="button"
            disabled={disabled}
            onClick={() => {
              fail('');
              clearTrace();
              set(contactExample(scenario));
            }}
          >
            <Play size={14} />
            Show one result
          </button>
          {(result || issue) && (
            <button
              type="button"
              className="text-button"
              disabled={loading}
              onClick={() => {
                clearTrace();
                set(undefined);
                fail('');
              }}
            >
              Dismiss result
            </button>
          )}
        </div>
        {loading && <p role="status">Checking result…</p>}
        {issue && (
          <p role="alert" className="diag-caution">
            {issue}
          </p>
        )}
        {result && (
          <ContactCard
            key={recordId}
            value={result}
            disabled={disabled}
            onFiles={(files) => open(files, true)}
            trace={trace}
            traceIssue={traceIssue}
            clear={clearTrace}
          />
        )}
      </section>
    </details>
  );
}
