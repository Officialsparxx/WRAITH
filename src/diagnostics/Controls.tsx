import { Activity, CircleAlert, FileInput, FlaskConical, Play, Square } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { isDesktop } from '../native';
import type { Diagnostics } from './useDiagnostics';
import { taskLabel } from './useDiagnostics';
import { downloadFile } from '../ui/download';
import type { Scenario } from './types';

export function Trouble({ diagnostics: d }: { diagnostics: Diagnostics }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (d.trouble) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [d.trouble]);
  if (!d.trouble) return null;
  const { code, message, task } = d.trouble;
  const report = d.trouble.report;
  return (
    <div ref={ref} role="alert" className="callout diag-trouble">
      <CircleAlert size={17} />
      <div>
        <strong>
          {taskLabel[task]} · {code.replaceAll('_', ' ')}
        </strong>
        <p>{message}</p>
        {report.suggestion && <p>{report.suggestion}</p>}
        <button
          type="button"
          className="text-button"
          title="Includes the failing step and settings. Omits serial numbers, ports and raw messages."
          onClick={() =>
            downloadFile(
              'wraith-diagnostic-issue.json',
              JSON.stringify(report, null, 2) + '\n',
              'application/json',
            )
          }
        >
          Save issue report
        </button>
      </div>
    </div>
  );
}

export function Stop({ diagnostics: d }: { diagnostics: Diagnostics }) {
  if (!d.hardware || !d.task) return null;
  return (
    <button type="button" className="button diag-stop" onClick={d.cancel} disabled={d.cancelling}>
      <Square size={13} fill="currentColor" />
      {d.cancelling ? 'Stopping…' : 'Stop ' + taskLabel[d.task].toLowerCase()}
    </button>
  );
}

export function ImportLog({ diagnostics: d }: { diagnostics: Diagnostics }) {
  const picker = useRef<HTMLInputElement>(null);
  if (!isDesktop) return null;
  return (
    <>
      <button
        type="button"
        className="button"
        disabled={!!d.task}
        onClick={() => picker.current?.click()}
      >
        <FileInput size={15} /> Open log
      </button>
      <input
        type="file"
        ref={picker}
        hidden
        accept=".json,.jsonl,.ndjson,application/json,application/x-ndjson"
        aria-label="Open diagnostic log"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void d.perform('import', file);
          event.target.value = '';
        }}
      />
    </>
  );
}

const scenarios: Record<Scenario, string> = {
  vpw: 'VPW · normal session',
  'vpw-key-on': 'VPW · key on, engine off',
  'vpw-missing': 'VPW · missing replies',
  'vpw-corrupt': 'VPW · corrupt frame',
  'vpw-multiple': 'VPW · multiple ECUs',
  'adapter-silent': 'USB · silent adapter',
  'vpw-rejected': 'VPW · setup rejected',
  'vpw-bus-busy': 'VPW · bus busy',
  'vpw-reset': 'VPW · low-voltage reset',
  'vpw-no-ecu': 'VPW · no ECU reply',
  can: 'CAN · single responder',
};

export function Rehearsal({ diagnostics: d }: { diagnostics: Diagnostics }) {
  return (
    <section className="panel rehearsal">
      <div className="panel-head">
        <h2>
          <FlaskConical size={17} /> Offline rehearsal
        </h2>
        <span className="tag tag-sim">Scripted</span>
      </div>
      <p className="panel-intro">
        Try a short diagnostic session without a cable. The readings and timing are generated.
      </p>
      <div className="diag-row">
        <label className="diag-field grow">
          Scenario
          <select
            value={d.scenario}
            disabled={!!d.task}
            onChange={(e) => d.changeScenario(e.target.value as Scenario)}
          >
            {Object.entries(scenarios).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {d.replayResponders.length > 0 && (
          <label className="diag-field">
            Replay ECU
            <select
              disabled={!!d.task}
              value={d.replaySource ?? ''}
              onChange={(e) => d.setReplaySource(e.target.value || undefined)}
            >
              <option value="">Select ECU</option>
              {d.replayResponders.map((source) => (
                <option value={source} key={source}>
                  0x{source}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="button"
          disabled={!!d.task || (d.replayResponders.length > 0 && !d.replaySource)}
          onClick={() => void d.perform('replay')}
        >
          <Play size={14} />
          Run rehearsal
        </button>
      </div>
      {d.scenario === 'vpw-key-on' && (
        <p className="fine-print">
          Engine speed is zero. Missing fuel trim replies stay blank. The readings are examples, not
          expected values for your car.
        </p>
      )}
      {d.scenario === 'vpw-multiple' && (
        <p className="fine-print">
          The first run asks you to choose a responding module. Each module advertises its own
          channels.
        </p>
      )}
      {d.scenario === 'vpw-corrupt' && (
        <p className="fine-print">
          The fourth reply has a bad checksum. Look for three retained readings and a failed
          session.
        </p>
      )}
      {d.scenario === 'vpw-reset' && (
        <p className="fine-print">
          On the fifth request the adapter reports a reset. Look for four retained readings and a
          failed session.
        </p>
      )}
      {['adapter-silent', 'vpw-rejected', 'vpw-no-ecu', 'vpw-bus-busy'].includes(d.scenario) && (
        <p className="fine-print">
          This rehearsal stops before logging. Check the reported command and suggested next step.
        </p>
      )}
    </section>
  );
}

export function DiagnosticSwitch({
  mode,
  onChange,
  disabled,
}: {
  mode: 'simulation' | 'diagnostics';
  onChange: (mode: 'simulation' | 'diagnostics') => void;
  disabled: boolean;
}) {
  return (
    <div className="diag-switch" role="group" aria-label="Data source">
      <button
        type="button"
        aria-pressed={mode === 'diagnostics'}
        onClick={() => onChange('diagnostics')}
      >
        <Activity size={14} />
        Diagnostics
      </button>
      <button
        type="button"
        aria-pressed={mode === 'simulation'}
        disabled={disabled}
        onClick={() => onChange('simulation')}
      >
        <FlaskConical size={14} />
        Map simulation
      </button>
    </div>
  );
}
