import { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowRight,
  Check,
  Clipboard,
  Code2,
  Flag,
  Gauge,
  ListChecks,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { Project } from './domain';
import type { Capture } from './diagnostics/types';
import { toLog } from './diagnostics/session';
import { downloadFile } from './ui/download';
import tableExample from './diagnostics/table.json';
import { getSessionPlan, isDesktop, type SessionPlan } from './native';
import AssistantSetup from './ui/AssistantSetup';
import ProposalReview, { type ApplyProposal } from './ui/ProposalReview';

type SessionMode = 'dyno' | 'closed-course';
type RequestExample =
  | 'capabilities'
  | 'session.plan'
  | 'project.validate'
  | 'maps.list'
  | 'map.edit'
  | 'obd.catalog'
  | 'obd.replay'
  | 'obd.review'
  | 'firmware.read_plan'
  | 'firmware.decode'
  | 'firmware.compare'
  | 'obd.replay_status'
  | 'obd.replay_ids'
  | 'adapters.list';
type Props = {
  project: Project;
  onApplyProposal: ApplyProposal;
  capture: Capture | null;
  notify: (text: string, kind?: 'success' | 'error' | 'info') => void;
};

const MODE_PREFERENCE = 'wraith.session-planner.mode';
const commands = [
  ['capabilities / schema', 'Discover available operations and the versioned contract.'],
  ['project.create_demo', 'Create an original synthetic demonstration project.'],
  ['project.validate', 'Validate structure, dimensions, axes, and bounds.'],
  ['maps.list / map.get', 'Inspect maps and their full numeric values.'],
  ['map.edit / map.patch', 'Return a proposed project change with before/after fingerprints.'],
  ['map.review_proposal', 'Recheck a proposed diff against the starting project.'],
  ['firmware.inspect', 'Fingerprint a local file without identifying it as compatible.'],
  ['firmware.compare', 'Compare file bytes, offsets and length differences.'],
  ['firmware.decode', 'Preview one table defined for a specific image.'],
  ['firmware.read_plan', 'Inspect open questions about the first Riviera backup.'],
  ['backup.manifest / verify / assemble', 'Check declared file coverage and repeated captures.'],
  [
    'obd.catalog / replay / review',
    'Explore available channels, run rehearsals and check saved logs.',
  ],
  [
    'obd.adapter / probe / read / log',
    'Explicit desktop hardware requests. View and export a configured log request in Vehicle.',
  ],
  [
    'obd.status / replay_status / review_status',
    'Inspect emissions status live, rehearse it offline or verify an exported status report.',
  ],
  [
    'obd.calibration_ids / replay_ids',
    'Check for optional identifiers on a selected VPW source or rehearse offline.',
  ],
  ['obd.review_discovery', 'Check a saved discovery and see which measurements were advertised.'],
  ['adapters.list', 'Enumerate serial ports without opening a vehicle connection.'],
  ['telemetry.simulate', 'Generate explicitly synthetic diagnostic samples.'],
  ['session.plan', 'Prepare a dyno or closed-course planning template.'],
];

function initialMode(): SessionMode {
  try {
    return localStorage.getItem(MODE_PREFERENCE) === 'closed-course' ? 'closed-course' : 'dyno';
  } catch {
    return 'dyno';
  }
}

function saveJson(filename: string, value: unknown) {
  downloadFile(filename, JSON.stringify(value, null, 2) + '\n', 'application/json');
}

export default function SessionPlanner({ project, capture, notify, onApplyProposal }: Props) {
  const [mode, setMode] = useState<SessionMode>(initialMode);
  const [loadedPlan, setPlan] = useState<SessionPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [example, setExample] = useState<RequestExample>('session.plan');
  const [copied, setCopied] = useState(false);
  const plan = loadedPlan?.mode === mode ? loadedPlan : null;

  useEffect(() => {
    try {
      localStorage.setItem(MODE_PREFERENCE, mode);
    } catch {
      /* Preferences are optional in restricted browsers. */
    }
    let active = true;
    setPlan(null);
    setPlanError(null);
    getSessionPlan(mode)
      .then((result) => {
        if (active) setPlan(result);
      })
      .catch((error) => {
        if (active) setPlanError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      active = false;
    };
  }, [mode]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const firstMap = project.maps[0];
  const reviewable = capture?.report && capture.summary && !capture.interruption;
  const chosen = example === 'obd.review' && !reviewable ? 'obd.replay' : example;
  function exampleArgs() {
    switch (chosen) {
      case 'session.plan':
        return { mode };
      case 'map.edit':
        return { project, mapId: firstMap.id, row: 0, col: 0, value: firstMap.values[0][0] };
      case 'project.validate':
      case 'maps.list':
        return { project };
      case 'obd.replay':
        return { scenario: 'vpw-missing' };
      case 'firmware.compare':
        return { baselineHex: '00010203FF', candidateHex: '00020203' };
      case 'obd.replay_status':
        return { scenario: 'vpw-codes' };
      case 'obd.replay_ids':
        return { scenario: 'vpw-id' };
      case 'firmware.decode':
        return tableExample.args;
      case 'firmware.read_plan':
        return { target: 'buick-riviera-1997-l67' };
      case 'obd.review':
        return { text: JSON.stringify(toLog(capture!)) };
      default:
        return {};
    }
  }
  const request = {
    protocolVersion: 1,
    id: `workspace-${chosen.replaceAll('.', '-')}`,
    command: chosen,
    args: exampleArgs(),
  };
  const requestJson = JSON.stringify(request, null, 2);

  async function copyRequest() {
    try {
      await navigator.clipboard.writeText(requestJson);
      setCopied(true);
      notify('JSON request copied. No command has been executed.', 'success');
    } catch {
      notify(
        'Clipboard access is unavailable. Select the JSON below to copy, or download request.json.',
        'info',
      );
    }
  }

  return (
    <div className="section-stack session-planner">
      <div className="section-title">
        <div>
          <h2>
            Choose the evidence you can collect <span className="tag tag-sim">PLANNING ONLY</span>
          </h2>
          <p>
            Both environments can inform calibration work. They provide different kinds of evidence.
          </p>
        </div>
        <button
          className="button primary"
          disabled={!plan}
          onClick={() => {
            if (plan) {
              saveJson(`wraith-${mode}-session-plan.json`, plan);
              notify('Planning template exported. No test has been executed.', 'success');
            }
          }}
        >
          <ArrowDownToLine size={16} />
          Export session plan
        </button>
      </div>

      <div className="session-modes" role="group" aria-label="Test session environment">
        <button
          className={mode === 'dyno' ? 'session-mode selected' : 'session-mode'}
          onClick={() => setMode('dyno')}
          aria-pressed={mode === 'dyno'}
        >
          <span className="session-mode-icon">
            <Gauge size={25} strokeWidth={1.5} />
          </span>
          <span className="session-mode-content">
            <strong>Dyno session</strong>
            <span>Controlled measurements · confirm dyno capabilities</span>
          </span>
          <span className="mode-radio">{mode === 'dyno' && <Check size={13} />}</span>
        </button>
        <button
          className={mode === 'closed-course' ? 'session-mode selected' : 'session-mode'}
          onClick={() => setMode('closed-course')}
          aria-pressed={mode === 'closed-course'}
        >
          <span className="session-mode-icon">
            <Flag size={24} strokeWidth={1.5} />
          </span>
          <span className="session-mode-content">
            <strong>Closed course</strong>
            <span>Time and distance validation · permitted test venue</span>
          </span>
          <span className="mode-radio">{mode === 'closed-course' && <Check size={13} />}</span>
        </button>
      </div>

      <div className="session-context">
        <span className="tag">
          {mode === 'dyno' ? 'DYNO CAPABILITY CHECK' : 'CLOSED COURSE ONLY'}
        </span>
        <p>
          {mode === 'dyno'
            ? 'A load-bearing dyno can hold operating points when supported. An inertia dyno provides different control. Verify the equipment before planning steady-state work; power results must come from the dyno measurement.'
            : 'Use a permitted closed course or test strip, with a separate person monitoring data. Compare repeatable time, distance, and logged signals. This plan does not infer wheel horsepower from road acceleration.'}
        </p>
      </div>

      {planError ? (
        <div className="notice-banner" role="alert">
          <ShieldCheck size={20} />
          <div>
            <strong>The session plan could not be loaded.</strong>
            <p>{planError}</p>
          </div>
        </div>
      ) : !plan ? (
        <div className="panel session-loading" role="status">
          Loading the session planning template…
        </div>
      ) : (
        <div className="session-plan-grid">
          <section className="panel session-evidence">
            <div className="panel-head">
              <h2>
                <ListChecks size={18} />
                Evidence checklist
              </h2>
              <span className="tag">NOT VERIFIED</span>
            </div>
            <p className="panel-intro">
              Plan how each channel will be measured and synchronized. These are requirements, not
              detected sensors.
            </p>
            <ul className="evidence-list">
              {plan.requiredChannels.map((channel) => (
                <li key={channel}>
                  <span className="evidence-marker" />
                  <span>{channel}</span>
                </li>
              ))}
            </ul>
            <div className="callout">
              <ShieldCheck size={17} />
              <p>
                A missing knock signal means unknown, not zero knock. An unmeasured operating region
                remains unvalidated.
              </p>
            </div>
          </section>
          <section className="panel session-steps">
            <div className="panel-head">
              <h2>Session workflow</h2>
              <span className="tag">NOT EXECUTED</span>
            </div>
            <ol className="session-step-list">
              {plan.steps.map((step, index) => (
                <li key={`${index}-${step.title}`}>
                  <span className="session-step-index">{String(index + 1).padStart(2, '0')}</span>
                  <div>
                    <h3>{step.title}</h3>
                    <p>{step.description}</p>
                  </div>
                </li>
              ))}
            </ol>
            <details className="session-limitations">
              <summary>
                Limitations of this plan <span>{plan.limitations.length}</span>
              </summary>
              <ul>
                {plan.limitations.map((limitation) => (
                  <li key={limitation}>{limitation}</li>
                ))}
              </ul>
            </details>
          </section>
        </div>
      )}

      <AssistantSetup notify={notify} />
      {isDesktop && <ProposalReview project={project} onApply={onApplyProposal} />}
      <section className="panel agent-interface">
        <div className="panel-head">
          <div className="agent-title">
            <Terminal size={20} />
            <div>
              <h2>An interface your tools can use</h2>
              <p>Versioned JSON requests and responses. Local execution. Inspectable changes.</p>
            </div>
          </div>
          <span className="tag tag-sim">CLI PROTOCOL v1</span>
        </div>
        <div className="agent-interface-grid">
          <div className="agent-contract">
            <div className="agent-discovery">
              <Code2 size={17} />
              <div>
                <strong>Start with capability discovery</strong>
                <code>wraith capabilities</code>
                <span>
                  Windows portable folder <code>.\wraith.exe capabilities</code>
                </span>
              </div>
            </div>
            <ul className="command-list">
              {commands.map(([command, description]) => (
                <li key={command}>
                  <code>{command}</code>
                  <span>{description}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="agent-request">
            <div className="request-toolbar">
              <label htmlFor="request-example">Request example</label>
              <select
                id="request-example"
                value={chosen}
                onChange={(event) => {
                  setExample(event.target.value as RequestExample);
                  setCopied(false);
                }}
              >
                <option value="session.plan">Plan this session</option>
                <option value="capabilities">Discover capabilities</option>
                <option value="obd.replay">Rehearse missing VPW replies</option>
                <option value="obd.replay_status">Rehearse an emissions check</option>
                <option value="obd.replay_ids">Rehearse a calibration ID check</option>
                <option value="obd.review" disabled={!reviewable}>
                  Review viewed log
                </option>
                <option value="obd.catalog">List diagnostic channels</option>
                <option value="firmware.read_plan">Riviera backup requirements</option>
                <option value="firmware.compare">Compare example images</option>
                <option value="firmware.decode">Decode example table</option>
                <option value="adapters.list">List local ports</option>
                <option value="project.validate">Validate current project</option>
                <option value="maps.list">List project maps</option>
                <option value="map.edit">Propose a map edit</option>
              </select>
            </div>
            <textarea
              className="request-json"
              aria-label="CLI JSON request"
              value={requestJson}
              readOnly
              spellCheck={false}
            />
            <div className="request-actions">
              <button className="button" onClick={copyRequest}>
                {copied ? <Check size={15} /> : <Clipboard size={15} />}
                {copied ? 'Copied' : 'Copy JSON'}
              </button>
              <button
                className="text-button"
                onClick={() => {
                  saveJson('request.json', request);
                  notify('Request exported. No command has been executed.', 'success');
                }}
              >
                Download request.json
                <ArrowDownToLine size={14} />
              </button>
            </div>
            <div className="request-invocation">
              <span>Save request.json beside the CLI and run from that folder.</span>
              <code>cmd /d /c ".\wraith.exe request &lt; request.json"</code>
            </div>
            <p className="request-note">
              {chosen === 'obd.review'
                ? 'This request includes a full local log with port and adapter information. Share Review JSON instead if only summary statistics are needed.'
                : chosen === 'map.edit'
                  ? 'The example targets the first cell of the current synthetic project and retains its value. Change the request value to propose an edit. The CLI returns a new project and fingerprints for offline review.'
                  : 'Copying or downloading prepares a request. It does not execute a command, connect a model, or start a test session.'}
            </p>
          </div>
        </div>
      </section>

      <div className="notice-banner agent-review-note">
        <Sparkles size={20} />
        <div>
          <strong>AI-assisted analysis, with review at the center.</strong>
          <p>
            The MCP tools can inspect snapshots and preview changes to synthetic maps. An assistant
            with separate shell access could also run regular CLI commands, including diagnostics.
            Keep device access under your control. WRAITH has no ECU programming commands.
          </p>
        </div>
        <span className="review-flow">
          Inspect
          <ArrowRight size={13} />
          Propose
          <ArrowRight size={13} />
          Review
        </span>
      </div>
    </div>
  );
}
