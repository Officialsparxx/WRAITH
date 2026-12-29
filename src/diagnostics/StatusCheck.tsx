import { useState } from 'react';
import { ClipboardList, Play } from 'lucide-react';
import SaveEvidence from './SaveEvidence';
import { replayStatus } from './bridge';
import { protocolName } from './session';
import type { EmissionStatus, StatusDemo } from './types';
import type { Diagnostics } from './useDiagnostics';
import { downloadFile, errorText } from '../ui/download';

function save(name: string, value: unknown) {
  downloadFile(name + '.json', JSON.stringify(value, null, 2) + '\n', 'application/json');
}

const codes: Record<EmissionStatus['codeStatus'], string> = {
  'zero-reported': 'Zero confirmed emissions codes reported',
  'count-only': 'Count only · code list unavailable on CAN',
  'no-reply': 'Count only · no reply to the code request',
  'count-mismatch': 'List withheld · received count differs',
  complete: 'Confirmed emissions codes',
};

export function EmissionResult({
  result: r,
  imported = false,
}: {
  result: EmissionStatus;
  imported?: boolean;
}) {
  const demo = r.provenance === 'scripted-replay';
  const complete = r.supportedMonitors.filter((m) => m.complete).length;
  const id = 'wraith-' + r.provenance + '-status-' + r.startedAtUnixMs;
  return (
    <div className="diag-evidence monitor-result" aria-label="Emissions result" role="region">
      <div className="diag-meta">
        <span className="tag">
          {demo ? 'Scripted example' : imported ? 'Imported · unverified source' : 'Vehicle query'}
        </span>
        <span>
          {protocolName[r.connection.protocol]} · ECU 0x{r.connection.ecuSource}
        </span>
      </div>
      <div className="monitor-stats" role="status">
        <div>
          Check engine · ECU command
          <strong className={r.milCommandedOn ? 'warn-text' : ''}>
            {r.milCommandedOn ? 'On' : 'Off'}
          </strong>
        </div>
        <div>
          Confirmed count<strong>{r.confirmedCount}</strong>
        </div>
        <div>
          Monitors complete
          <strong>
            {r.supportedMonitors.length ? complete + ' / ' + r.supportedMonitors.length : 'Unknown'}
          </strong>
        </div>
      </div>
      <p className={r.confirmedCodes === null ? 'warn-text' : ''}>{codes[r.codeStatus]}</p>
      {r.confirmedCodes && r.confirmedCodes.length > 0 && (
        <div className="monitor-codes">
          {r.confirmedCodes.map((code) => (
            <code key={code}>{code}</code>
          ))}
        </div>
      )}
      {r.supportedMonitors.length > 0 && (
        <details open className="diag-details">
          <summary>Supported monitors · {r.monitorLayout} layout</summary>
          <dl className="monitor-list">
            {r.supportedMonitors.map((m) => (
              <div key={m.name}>
                <dt>{m.name}</dt>
                <dd className={m.complete ? '' : 'warn-text'}>
                  {m.complete ? 'Complete' : 'Incomplete'}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      <p>Requests · {r.requests.join(' · ')}</p>
      {r.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      {!imported && (
        <SaveEvidence
          kind="emissions"
          report={r}
          label={demo ? 'Save example status' : 'Save emissions status'}
          exampleName={demo ? id : undefined}
        />
      )}
    </div>
  );
}

export function StatusCheck({ diagnostics: d }: { diagnostics: Diagnostics }) {
  const discovery = d.discovery;
  if (!discovery) return null;
  const supported = discovery.supportedPids.includes(1);
  const request = {
    protocolVersion: 1,
    id: 'emissions',
    command: 'obd.status',
    args: { connection: d.connection, expectedDiscovery: discovery },
  };
  return (
    <details className="diag-details">
      <summary>Check engine light &amp; readiness</summary>
      {supported ? (
        <>
          <p className="fine-print">
            Reads the lamp command, stored emissions-code count and monitor status for ECU 0x
            {discovery.ecuSource}.{' '}
            {discovery.protocol === 'j1850-vpw'
              ? 'If the count is positive, a separate Mode 03 query requests the codes.'
              : 'CAN reports the count only.'}{' '}
            No codes are cleared.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="button small"
              disabled={!!d.task}
              onClick={() => void d.perform('status')}
            >
              Read emissions status
            </button>
            <button
              type="button"
              className="button small"
              disabled={!!d.task}
              onClick={() => save('wraith-status-request', request)}
            >
              Status request JSON
            </button>
          </div>
        </>
      ) : (
        <p className="fine-print">
          This ECU did not advertise the Mode 01 status PID. No status request is available.
        </p>
      )}
      {d.emissions && <EmissionResult result={d.emissions} />}
    </details>
  );
}

export function StatusRehearsal({ busy }: { busy: boolean }) {
  const [scenario, setScenario] = useState<StatusDemo>('vpw-codes');
  const [data, setData] = useState<EmissionStatus>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  async function rehearse() {
    setRunning(true);
    setError('');
    setData(undefined);
    try {
      const sample = await replayStatus(scenario);
      if (sample.provenance !== 'scripted-replay' || sample.connection.port !== 'offline-replay')
        throw new Error('Unexpected rehearsal identity.');
      setData(sample);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(false);
    }
  }
  return (
    <section className="panel diag-panel" aria-label="Emissions rehearsal">
      <div className="panel-head">
        <h2>
          <ClipboardList size={17} /> Emissions rehearsal
        </h2>
        <span className="tag tag-sim">Offline</span>
      </div>
      <p className="panel-intro">
        Explore the check engine light, confirmed emissions codes and readiness monitors using a
        scripted adapter.
      </p>
      <div className="diag-row">
        <label className="diag-field grow">
          Status example
          <select
            value={scenario}
            disabled={running || busy}
            onChange={(e) => {
              setScenario(e.target.value as StatusDemo);
              setData(undefined);
              setError('');
            }}
          >
            <option value="vpw-codes">VPW · two stored codes</option>
            <option value="vpw-zero">VPW · zero reported</option>
            <option value="vpw-missing">VPW · missing code list</option>
            <option value="can">CAN · count only</option>
          </select>
        </label>
        <button
          type="button"
          className="button"
          disabled={running || busy}
          onClick={() => void rehearse()}
        >
          <Play size={14} /> Try status check
        </button>
      </div>
      {error && (
        <p className="diag-caution" role="alert">
          {error}
        </p>
      )}
      {data && <EmissionResult result={data} />}
    </section>
  );
}
