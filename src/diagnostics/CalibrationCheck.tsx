import { useState } from 'react';
import { Fingerprint, Play } from 'lucide-react';
import { replayIds } from './bridge';
import { errorText } from '../ui/download';
import type { CalibrationInfo, IdDemo } from './types';

export function IdResult({ data }: { data: CalibrationInfo }) {
  const offline = data.provenance === 'scripted-replay';
  return (
    <div className="diag-evidence" role="status">
      <strong>
        {data.status === 'reported'
          ? 'Reported calibration IDs'
          : data.status === 'no-reply'
            ? 'No reply · inconclusive'
            : 'Required fields not advertised'}
      </strong>
      {data.calibrationIds.map((id, index) => (
        <p key={index}>
          <code>{id}</code>
        </p>
      ))}
      <p>Information requests · {data.requests.join(' · ')}</p>
      {data.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      {!offline && <p>Use Save discovery to include this result.</p>}
    </div>
  );
}

/** Kept outside the discovery state so generated IDs can never appear in a
 * vehicle's discovery export or be used as a connection guard. */
export function IdRehearsal({ busy }: { busy: boolean }) {
  const [scenario, setScenario] = useState<IdDemo>('vpw-id');
  const [data, setData] = useState<CalibrationInfo>();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  async function rehearse() {
    setRunning(true);
    setError('');
    setData(undefined);
    try {
      const sample = await replayIds(scenario);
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
    <section className="panel diag-panel" aria-label="Calibration ID rehearsal">
      <div className="panel-head">
        <h2>
          <Fingerprint size={17} /> Calibration ID rehearsal
        </h2>
        <span className="tag tag-sim">Offline</span>
      </div>
      <p className="panel-intro">
        Practice an optional Mode 09 check. Older controllers may omit this service. An ID alone
        cannot tell you which memory regions to back up.
      </p>
      <div className="diag-row">
        <label className="diag-field grow">
          Calibration example
          <select
            value={scenario}
            disabled={running || busy}
            onChange={(e) => {
              setScenario(e.target.value as IdDemo);
              setData(undefined);
              setError('');
            }}
          >
            <option value="vpw-id">VPW · four valid fragments</option>
            <option value="vpw-unadvertised">VPW · IDs unavailable</option>
            <option value="vpw-silent">VPW · no reply</option>
            <option value="vpw-truncated">VPW · missing fragment</option>
          </select>
        </label>
        <button
          type="button"
          className="button"
          disabled={running || busy}
          onClick={() => void rehearse()}
        >
          <Play size={14} /> Try ID check
        </button>
      </div>
      {error && (
        <p className="diag-caution" role="alert">
          {error}
        </p>
      )}
      {data && <IdResult data={data} />}
    </section>
  );
}
