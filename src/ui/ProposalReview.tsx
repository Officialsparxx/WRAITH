import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FileUp, GitCompareArrows, ListChecks } from 'lucide-react';
import type { Project } from '../domain';
import { errorText } from './download';

const MAX_BYTES = 1024 * 1024;
export type Proposal = {
  mapId: string;
  originalProjectSha256: string;
  projectSha256: string;
  changes: { row: number; col: number; previous: number; value: number }[];
};
export type ApplyProposal = (base: Project, checked: Proposal) => void;

export default function ProposalReview({
  project,
  onApply,
}: {
  project: Project;
  onApply: ApplyProposal;
}) {
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const [text, setText] = useState('');
  const [review, setReview] = useState<{ base: Project; diff: Proposal } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const diff = review?.base === project ? review.diff : null;
  const map = project.maps.find((m) => m.id === diff?.mapId);
  const changed = diff?.changes.filter((c) => c.previous !== c.value).length ?? 0;
  useEffect(() => {
    setReview(null);
    setBusy(false);
    setError('');
    return () => {
      generation.current++;
    };
  }, [project]);

  function update(next: string) {
    generation.current++;
    setBusy(false);
    setText(next);
    setReview(null);
    setError('');
  }
  async function load(file?: File) {
    if (!file) return;
    update('');
    const ticket = generation.current;
    try {
      if (file.size > MAX_BYTES) throw new Error('Proposals must be 1 MiB or smaller.');
      const next = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (ticket === generation.current) update(next);
    } catch (e) {
      if (ticket === generation.current) setError(errorText(e));
    }
  }
  async function check() {
    const ticket = ++generation.current;
    setError('');
    setReview(null);
    setBusy(true);
    try {
      if (new TextEncoder().encode(text).length > MAX_BYTES)
        throw new Error('Proposals must be 1 MiB or smaller.');
      // Pass the original JSON to Rust. Parsing it here first could hide duplicate fields.
      const checked = await invoke<Proposal>('review_proposal', { project, text });
      if (ticket === generation.current) setReview({ base: project, diff: checked });
    } catch (e) {
      if (ticket === generation.current) setError(errorText(e));
    } finally {
      if (ticket === generation.current) setBusy(false);
    }
  }
  return (
    <section className="panel agent-interface proposal-review" aria-label="Review a proposal">
      <div className="panel-head">
        <div className="agent-title">
          <GitCompareArrows size={20} />
          <div>
            <h2>Review a proposal</h2>
            <p>
              Check the project revision and inspect every change before applying it to the open
              demo.
            </p>
          </div>
        </div>
        <span className="tag tag-sim">SYNTHETIC ONLY</span>
      </div>
      <div className="agent-request">
        {diff && map ? (
          <>
            <div className="request-toolbar">
              <h3>
                {map.name} · {map.unit}
              </h3>
              <strong role="status">
                {changed} of {diff.changes.length} cells would change
              </strong>
            </div>
            <div className="diag-table">
              <table aria-label="Proposed cell changes">
                <thead>
                  <tr>
                    <th>Row, col · from 0</th>
                    <th>
                      {map.xAxis.name} · {map.xAxis.unit}
                    </th>
                    <th>
                      {map.yAxis.name} · {map.yAxis.unit}
                    </th>
                    <th>Current</th>
                    <th>Proposed</th>
                    <th>Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {diff.changes.map(({ row, col, previous, value }) => (
                    <tr key={row + ',' + col}>
                      <td>
                        {row}, {col}
                      </td>
                      <td>{map.xAxis.values[col]}</td>
                      <td>{map.yAxis.values[row]}</td>
                      <td>{previous}</td>
                      <td>
                        <strong>{value}</strong>
                      </td>
                      <td>
                        {value > previous ? '+' : ''}
                        {Number((value - previous).toPrecision(10))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <details>
              <summary>Project fingerprints · SHA-256</summary>
              <div>
                Before <code>{diff.originalProjectSha256}</code>
              </div>
              <div>
                After <code>{diff.projectSha256}</code>
              </div>
            </details>
            <p className="request-note">
              These fingerprints check consistency. You still decide whether the values make sense.
              Applying a proposal makes one undoable edit to the synthetic project. No vehicle or
              file is written.
            </p>
            <div className="request-actions">
              <button
                className="button primary"
                disabled={!changed}
                onClick={() => onApply(project, diff)}
              >
                Apply to demo
              </button>
              <button className="button" onClick={() => update('')}>
                Discard proposal
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="request-toolbar">
              <label htmlFor="proposal-json">Proposal JSON</label>
              <button className="text-button" onClick={() => input.current?.click()}>
                <FileUp size={14} />
                Open proposal
              </button>
            </div>
            <input
              ref={input}
              type="file"
              accept=".json,application/json"
              aria-label="Proposal file"
              className="visually-hidden"
              tabIndex={-1}
              onChange={(e) => {
                void load(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <textarea
              id="proposal-json"
              className="request-json"
              spellCheck={false}
              autoComplete="off"
              value={text}
              onChange={(e) => update(e.target.value)}
              placeholder="Paste the complete wraith-map-proposal object here."
            />
            {error && (
              <p role="alert" className="assistant-warning">
                {error}
              </p>
            )}
            <div className="request-actions">
              <button className="button" disabled={busy || !text.trim()} onClick={check}>
                <ListChecks size={16} />
                {busy ? 'Checking…' : 'Review proposal'}
              </button>
              {text && (
                <button className="text-button" onClick={() => update('')}>
                  Clear
                </button>
              )}
            </div>
            <p className="request-note">
              Ask for the JSON returned by <code>wraith_preview_patch</code> or use{' '}
              <code>result.proposal</code> from the CLI. Only the proposal object is accepted, up to
              1 MiB. Review does not change the project.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
