import { useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  Cable,
  Cpu,
  FileJson,
  Gauge,
  Radio,
  Search,
  ShieldCheck,
} from 'lucide-react';
import type { Project } from '../domain';
import { isDesktop } from '../native';
import { ImportLog, Rehearsal, Trouble } from '../diagnostics/Controls';
import { taskLabel, type Diagnostics } from '../diagnostics/useDiagnostics';
import {
  connectionProblem,
  hex,
  logProblem,
  MAX_LOG_PIDS,
  minimumDuration,
  protocolName,
  signals,
} from '../diagnostics/session';
import type { Connection, LogConfig } from '../diagnostics/types';
import plan from '../diagnostics/read-plan.json';
import { StatusCheck, StatusRehearsal } from '../diagnostics/StatusCheck';
import { IdRehearsal, IdResult } from '../diagnostics/CalibrationCheck';
import { downloadFile } from './download';
import SaveEvidence from '../diagnostics/SaveEvidence';
import SavedEvidence from '../diagnostics/SavedEvidence';
import WriteLab from '../diagnostics/WriteLabView';
import LinkCapture from '../diagnostics/LinkCapture';
import FirstContactView, { SupportMask } from '../diagnostics/FirstContactView';
import CodesView from '../diagnostics/CodesView';
import SnapshotView from '../diagnostics/SnapshotView';
import VisitReviewPanel from '../diagnostics/VisitReviewPanel';
import LinkPulseView, { LinkScopeView } from '../diagnostics/LinkPulseView';
import VpwDetailPanel from '../diagnostics/VpwDetailPanel';
import RxResult from '../diagnostics/RxResult';
import SerialTraceReview from '../diagnostics/SerialTraceReview';
import FrameArchiveView from '../diagnostics/FrameArchiveView';
import { lastTrace, traceHistory } from '../diagnostics/bridge';
import SerialPreview from '../diagnostics/SerialPreview';

function json(name: string, value: unknown) {
  downloadFile(name + '.json', JSON.stringify(value, null, 2) + '\n', 'application/json');
}

function NumberField({
  name,
  value,
  update,
  limits,
  disabled,
}: {
  name: string;
  value: number;
  update: (value: number) => void;
  limits: [number, number];
  disabled: boolean;
}) {
  return (
    <label className="diag-field grow">
      {name}
      <input
        type="number"
        min={limits[0]}
        max={limits[1]}
        disabled={disabled}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => update(e.target.valueAsNumber)}
      />
    </label>
  );
}

function LinkPanel({ diagnostics: d }: { diagnostics: Diagnostics }) {
  const c = d.connection;
  const set = (patch: Partial<Connection>) => d.changeConnection({ ...c, ...patch });
  const adapter = d.adapters?.find((a) => a.name === c.port);
  const [confirmedElm, setConfirmedElm] = useState<typeof adapter>();
  const [confirmedReceiver, setConfirmedReceiver] = useState<typeof adapter>();
  const rxMode = !!adapter && confirmedReceiver === adapter;
  const reserved =
    !!d.check &&
    [d.check.adapterIdentity, d.check.resetBanner].some((name) => /WRAITH-Link/i.test(name));
  const linkBridge =
    adapter?.usbVid?.toUpperCase() === '1A86' && adapter.usbPid?.toUpperCase() === '55D3';
  const unconfirmed = linkBridge && confirmedElm !== adapter;
  const issue = connectionProblem(c);
  const busy = !!d.task;
  const needsSource = d.responders.length > 1 && !c.ecuSource;
  return (
    <section className="panel diag-panel">
      <div className="panel-head">
        <h2>
          <Cable size={17} /> ELM327 connection
        </h2>
        <span className="tag">{d.hardware && d.task ? taskLabel[d.task] : 'Port idle'}</span>
      </div>
      <p className="panel-intro">
        Scan lists ports without opening them. Use the ELM controls only with a known adapter. The
        Rev C passive listener uses files above.
      </p>
      <div className="diag-row">
        <label className="diag-field grow">
          Serial port
          <select
            disabled={busy || !d.adapters?.length}
            value={c.port}
            onChange={(e) => set({ port: e.target.value })}
          >
            <option value="">
              {d.adapters === null
                ? 'Scan to list ports'
                : d.adapters.length
                  ? 'Choose a port'
                  : 'No ports found'}
            </option>
            {d.adapters?.map((a) => (
              <option key={a.name} value={a.name}>
                {a.name} · {a.product || a.manufacturer || a.kind}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void d.perform('scan')}
        >
          <Search size={14} />
          {d.task === 'scan' ? 'Scanning…' : 'Scan for adapters'}
        </button>
      </div>
      {d.adapters?.length === 0 && (
        <div className="diag-evidence" role="status">
          <strong>No serial ports detected</strong>
          <p>Check adapter power, reconnect directly to another USB port and scan again.</p>
          <p>
            On Windows, check Device Manager. Code 10 means the device failed to start even if it
            has a COM number. For a missing driver, check the adapter maker’s instructions.
          </p>
          <p>
            For a read-only Windows check, run <code>.\scripts\check-obd.ps1</code> in PowerShell
            from the WRAITH folder.
          </p>
        </div>
      )}
      {adapter && (
        <p className="fine-print">
          {[
            adapter.manufacturer,
            adapter.product,
            adapter.usbVid && adapter.usbPid && 'USB ' + adapter.usbVid + ' / ' + adapter.usbPid,
          ]
            .filter(Boolean)
            .join(' · ') || adapter.kind}
        </p>
      )}
      {linkBridge && !rxMode && (
        <div className="diag-evidence">
          <p className="diag-caution">
            This USB bridge matches the Rev C board. Its listener cannot accept ELM commands.
            Opening that port may reset the board. Use the file viewer for LISTEN recordings.
          </p>
          <label>
            <input
              type="checkbox"
              checked={!unconfirmed}
              disabled={busy}
              onChange={(event) => {
                setConfirmedElm(event.target.checked ? adapter : undefined);
                if (!event.target.checked) d.forgetAdapter();
              }}
            />{' '}
            I verified this is a separate ELM327 interface
          </label>
        </div>
      )}
      {adapter && (
        <div className="diag-evidence">
          <label className="rx-choose">
            <input
              type="checkbox"
              checked={rxMode}
              disabled={busy}
              onChange={(e) => {
                setConfirmedReceiver(e.target.checked ? adapter : undefined);
                setConfirmedElm(undefined);
                d.forgetAdapter();
                if (e.target.checked)
                  d.changeConnection({
                    ...c,
                    baudRate: 38400,
                    protocol: 'j1850-vpw',
                    ecuSource: undefined,
                  });
              }}
            />{' '}
            I verified WRAITH-Link RX receiver firmware is running on this port
          </label>
          {rxMode && (
            <>
              <p>
                Receiver only · 38,400 baud · J1850 VPW. WRAITH verifies both identity replies and
                starts one monitor on the same serial connection. No OBD requests.
              </p>
              <p className="diag-caution">
                Opening the port can reset a RAM-loaded image. This mode cannot load firmware. Leave
                LISTEN, SCOPE and detached experiments on their own tools.
              </p>
              <div className="diag-row">
                <label className="diag-field">
                  Monitor duration
                  <select
                    value={d.monitorSeconds}
                    disabled={busy}
                    onChange={(e) => d.setMonitorSeconds(Number(e.target.value))}
                  >
                    {[10, 30, 60].map((n) => (
                      <option value={n} key={n}>
                        {n} seconds
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="button primary"
                  type="button"
                  disabled={busy || !!issue || !!d.receiver}
                  onClick={() => void d.perform('monitor')}
                >
                  <Radio size={14} /> Start RX monitor
                </button>
                {d.task === 'monitor' && (
                  <button
                    className="button"
                    type="button"
                    disabled={d.cancelling}
                    onClick={() => void d.cancel()}
                  >
                    Stop RX monitor
                  </button>
                )}
              </div>
              {d.receiver && !busy && (
                <p>Save and dismiss the previous receiver log below before starting another.</p>
              )}
            </>
          )}
        </div>
      )}
      {!rxMode && (
        <>
          <div className="diag-row">
            <NumberField
              name="Baud rate"
              limits={[1200, 2000000]}
              value={c.baudRate}
              update={(baudRate) => set({ baudRate })}
              disabled={busy}
            />
            <NumberField
              name="Timeout (ms)"
              limits={[100, 10000]}
              value={c.commandTimeoutMs}
              update={(commandTimeoutMs) => set({ commandTimeoutMs })}
              disabled={busy}
            />
            <label className="diag-field grow">
              Protocol
              <select
                disabled={busy}
                value={c.protocol}
                onChange={(e) => set({ protocol: e.target.value as Connection['protocol'] })}
              >
                <option value="j1850-vpw">J1850 VPW</option>
                <option value="auto">ELM auto search</option>
              </select>
            </label>
          </div>
          {c.protocol === 'auto' && (
            <p className="fine-print">
              Automatic search can take 15 seconds. Supported replies are VPW and single-frame CAN.
            </p>
          )}
          {d.responders.length > 1 && (
            <label className="diag-field">
              Responding ECU
              <select
                value={c.ecuSource ?? ''}
                disabled={busy}
                onChange={(e) => set({ ecuSource: e.target.value || undefined })}
              >
                <option value="">Select ECU</option>
                {d.responders.map((ecu) => (
                  <option value={ecu} key={ecu}>
                    0x{ecu}
                  </option>
                ))}
              </select>
            </label>
          )}
          {c.port && issue && <p className="diag-caution">{issue}</p>}
          <div className="button-row">
            <button
              type="button"
              className="button"
              disabled={busy || !!issue || !adapter || unconfirmed}
              onClick={() => void d.perform('adapter')}
            >
              <Cable size={15} /> Check adapter
            </button>
            {c.protocol === 'j1850-vpw' && (
              <button
                type="button"
                className="button primary"
                disabled={
                  busy ||
                  !!issue ||
                  !adapter ||
                  reserved ||
                  !d.check ||
                  !!c.ecuSource ||
                  !!d.vpwCheck
                }
                onClick={() => void d.perform('once')}
              >
                <Radio size={15} /> Send 01 00 once
              </button>
            )}
            <button
              type="button"
              className={
                c.protocol === 'j1850-vpw' && !d.vpwCheck && !c.ecuSource
                  ? 'button'
                  : 'button primary'
              }
              disabled={busy || !!issue || !adapter || reserved || !d.check || needsSource}
              onClick={() => void d.perform('probe')}
            >
              <Radio size={15} />
              Discover ECU
            </button>
          </div>
          <p className="fine-print">
            Check adapter sends ATZ and ATI. On a qualified VPW adapter, start with{' '}
            <strong>Send 01 00 once</strong> for one support request. No automatic retry or
            additional PID pages. Save the result and private transcript. Discover ECU makes a new
            request and can follow more pages.
          </p>
        </>
      )}
      {d.check && (
        <div className="diag-evidence">
          <strong>Adapter reported {d.check.adapterIdentity}</strong>
          <p>
            Reset banner · {d.check.resetBanner} · {d.check.vehicleQueriesSent} vehicle queries
          </p>
          {d.check.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
          <SaveEvidence
            kind="adapter"
            label="Save adapter check"
            report={d.check}
            disabled={busy}
          />
        </div>
      )}
      {d.vpwCheck && (
        <div className="diag-evidence" role="region" aria-label="One VPW request">
          <strong>
            01 00 · {d.vpwCheck.replies.length} validated{' '}
            {d.vpwCheck.replies.length === 1 ? 'reply' : 'replies'} · {d.vpwCheck.latencyMs} ms
          </strong>
          {d.vpwCheck.replies.map((reply) => (
            <SupportMask
              key={reply.source}
              frame={reply.frame}
              supported={reply.supportedPids}
              source={reply.source}
            />
          ))}
          <p>
            No module selected. Save the replies before continuing. Use Discover ECU for the full
            check.
          </p>
          <button
            className="button small"
            type="button"
            onClick={() =>
              json('wraith-vpw-check', {
                schemaVersion: 1,
                artifactType: 'wraith-vpw-check',
                hardwareVerified: false,
                replies: d.vpwCheck!.replies,
                latencyMs: d.vpwCheck!.latencyMs,
              })
            }
          >
            <ArrowDownToLine size={14} /> Save VPW check
          </button>
        </div>
      )}
      {d.discovery && (
        <div className="diag-evidence">
          <strong>
            Last discovery · {protocolName[d.discovery.protocol]} · ECU 0x{d.discovery.ecuSource}
          </strong>
          <p>
            {d.discovery.adapterIdentity} · {d.discovery.port} · {d.discovery.baudRate} baud
          </p>
          <details className="diag-details">
            <summary>All advertised PIDs · {d.discovery.supportedPids.length}</summary>
            <p>Responders · {d.discovery.responders.map((id) => '0x' + id).join(', ')}</p>
            <p>
              Selected source ·{' '}
              <code>{d.discovery.supportedPids.map(hex).join(' ') || 'None'}</code>
            </p>
            {d.discovery.rawSupportPayloads?.map((page) => (
              <p key={page[1]}>
                Mode 01 payload · <code>{page.map(hex).join(' ')}</code>
              </p>
            ))}
            <p className="fine-print">Includes bitmaps, status and PIDs without a graph decoder.</p>
          </details>
          <SaveEvidence
            kind="discovery"
            label="Save discovery"
            disabled={busy}
            report={{
              schemaVersion: 2,
              artifactType: 'wraith-discovery',
              adapter: d.check,
              discovery: d.discovery,
              calibration: d.calibration,
              emissions: d.emissions,
            }}
          />
        </div>
      )}
      {d.discovery && <StatusCheck diagnostics={d} />}
      <VpwDetailPanel diagnostics={d} />
      {d.discovery?.protocol === 'j1850-vpw' && c.protocol === 'j1850-vpw' && (
        <details className="diag-details">
          <summary>Optional calibration ID check</summary>
          <p className="fine-print">
            This sends a separate Mode 09 support query. Only a controller advertising both required
            fields gets the count and ID queries. Older vehicles may give no reply.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="button small"
              disabled={busy}
              onClick={() => void d.perform('calibration')}
            >
              Check calibration IDs
            </button>
            <button
              type="button"
              className="button small"
              disabled={busy}
              onClick={() =>
                json('wraith-id-request', {
                  protocolVersion: 1,
                  id: 'calibration',
                  command: 'obd.calibration_ids',
                  args: { connection: c, expectedDiscovery: d.discovery },
                })
              }
            >
              ID request JSON
            </button>
          </div>
          {d.calibration && <IdResult data={d.calibration} />}
        </details>
      )}
    </section>
  );
}

function MeasurementPanel({ diagnostics: d }: { diagnostics: Diagnostics }) {
  const { config, discovery } = d;
  const [search, setSearch] = useState('');
  const busy = !!d.task;
  const set = (patch: Partial<LogConfig>) => d.setConfig({ ...config, ...patch });
  const available = signals.filter((s) => discovery?.supportedPids.includes(s.pid));
  const query = search.trim().toLowerCase();
  const visible = [...available, ...signals.filter((s) => !available.includes(s))].filter((s) =>
    (hex(s.pid) + ' ' + s.name + ' ' + s.unit).toLowerCase().includes(query),
  );
  const issue = discovery ? logProblem(config, discovery) : null;
  const noRead = !discovery || !config.pids.length || config.pids.length > MAX_LOG_PIDS || busy;
  const lower = minimumDuration(config);
  return (
    <section className="panel diag-panel">
      <div className="panel-head">
        <h2>
          <Gauge size={17} /> Diagnostic channels
        </h2>
        <span className="tag">
          {discovery ? available.length + ' supported' : 'Awaiting discovery'}
        </span>
      </div>
      <p className="panel-intro">
        {discovery
          ? config.pids.length + ' of 12 selected · Supported channels appear first.'
          : 'Discovery enables the channels reported by your selected ECU.'}
      </p>
      <label className="diag-field">
        Find a channel
        <input
          type="search"
          placeholder="Name, unit or hex PID"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      {discovery && (
        <p className="fine-print">Selected · {config.pids.map(hex).join(' · ') || 'None'}</p>
      )}
      <div className="diag-pids" role="group" aria-label="Measurement catalog">
        {!visible.length && <p className="fine-print">No matching channels.</p>}
        {visible.map((s) => {
          const enabled = available.includes(s);
          const atLimit = config.pids.length >= MAX_LOG_PIDS && !config.pids.includes(s.pid);
          return (
            <label key={s.pid} className={enabled ? '' : 'unavailable'}>
              <input
                type="checkbox"
                checked={enabled && config.pids.includes(s.pid)}
                disabled={busy || !enabled || atLimit}
                onChange={(e) =>
                  set({
                    pids: e.target.checked
                      ? [...config.pids, s.pid]
                      : config.pids.filter((pid) => pid !== s.pid),
                  })
                }
              />
              <code>{hex(s.pid)}</code>
              <span>{s.name}</span>
            </label>
          );
        })}
      </div>
      <div className="diag-row">
        <NumberField
          name="Cycles"
          value={config.cycles}
          update={(cycles) => set({ cycles })}
          limits={[1, 600]}
          disabled={busy || !discovery}
        />
        <NumberField
          name="Interval (ms)"
          value={config.intervalMs}
          update={(intervalMs) => set({ intervalMs })}
          limits={[100, 60000]}
          disabled={busy || !discovery}
        />
        <NumberField
          name="Time limit (ms)"
          value={config.maxDurationMs}
          update={(maxDurationMs) => set({ maxDurationMs })}
          limits={[100, 3600000]}
          disabled={busy || !discovery}
        />
      </div>
      {issue && <p className="diag-caution">{issue}</p>}
      {discovery && !issue && (
        <p className={lower >= config.maxDurationMs ? 'diag-caution' : 'fine-print'}>
          {config.cycles * config.pids.length} requested readings · at least{' '}
          {(lower / 1000).toFixed(2)} s before reply delays.
          {lower >= config.maxDurationMs && ' The time limit will cut this log short.'}
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          className="button"
          disabled={noRead}
          onClick={() => void d.perform('read')}
        >
          Read once
        </button>
        <button
          type="button"
          className="button primary"
          disabled={noRead || !!issue}
          onClick={() => void d.perform('log')}
        >
          <Activity size={15} />
          Start log
        </button>
        <button
          type="button"
          className="button ghost"
          disabled={noRead || !!issue}
          title="Download a CLI request with this port and channel selection. This button does not run it."
          onClick={() =>
            json('wraith-log-request', {
              protocolVersion: 1,
              id: 'diagnostics',
              command: 'obd.log',
              args: { connection: d.connection, config, expectedDiscovery: discovery },
            })
          }
        >
          <FileJson size={15} /> CLI request
        </button>
      </div>
      <p className="fine-print">
        Start with a short stationary check. Each read rechecks the adapter banner, protocol,
        responding modules and supported channels. Matching results cannot identify a unique car.
        Stop is checked between serial reads. Allow any pending write to finish.
      </p>
    </section>
  );
}

function ResearchPanel({ project }: { project: Project }) {
  const v = project.vehicle;
  const riviera = v.year === 1997 && v.make === 'Buick' && v.model === 'Riviera';
  return (
    <section className="panel diag-panel">
      <div className="panel-head">
        <h2>
          <Cpu size={17} /> {v.year} {v.make} {v.model}
        </h2>
        <span className="tag tag-warn">Unverified</span>
      </div>
      <p className="panel-intro">{v.engine} · Project metadata</p>
      {riviera && (
        <>
          <p>
            The supercharged model’s service information identifies a GM Class 2 link to the PCM.
            Start with J1850 VPW and confirm it with a valid reply.
          </p>
          <p className="fine-print">
            The CmeRto USB listing advertises a CAN switch and PIC18F25K80. A VPW interface on pin 2
            still needs verification. The 38,400 baud setting is a starting point for USB.
          </p>
          <details className="diag-details">
            <summary>First stationary session</summary>
            <ol>
              <li>
                Compare the port list with and without the cable. Select only its port. Follow the
                manufacturer’s connection procedure.
              </li>
              <li>
                Keep the car parked with the engine off. Confirm adapter power and use Check
                adapter. Record both identity banners.
              </li>
              <li>
                With the ignition on, use Discover ECU. If several sources respond, confirm the
                intended module before proceeding.
              </li>
              <li>
                Save discovery. Read once with supported RPM and coolant temperature, then record a
                short log. Export Log JSON and reopen it.
              </li>
              <li>
                If monitor status is supported, read it once and save the report. No codes are
                cleared.
              </li>
              <li>
                Only after a successful VPW check, optionally check calibration IDs. Save discovery
                again to include the result. The original tune still needs a separate backup.
              </li>
            </ol>
          </details>
          <details className="diag-details">
            <summary>Stock backup evidence</summary>
            <p>
              Some catalogs list 16227797 or replacement 19109047. Treat them as leads until the
              installed PCM label and software are verified.
            </p>
            <ul>
              {plan.requiredEvidence.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
            <button
              type="button"
              className="button small"
              onClick={() => json('riviera-read-plan', plan)}
            >
              <ArrowDownToLine size={14} /> Download research plan
            </button>
          </details>
        </>
      )}
      <div className="callout">
        <ShieldCheck size={17} />
        <p>
          Experimental read-only diagnostics. PCM identification, stock tune acquisition and
          flashing are unavailable. File tools process supplied images offline.
        </p>
      </div>
    </section>
  );
}

export default function VehicleView({
  project,
  diagnostics: d,
  onViewCapture,
}: {
  project: Project;
  diagnostics: Diagnostics;
  onViewCapture: () => void;
}) {
  return (
    <div className="view-scroll">
      <div className="view-inner">
        <header className="view-head">
          <div>
            <h1>Vehicle &amp; adapters</h1>
            <p>
              {isDesktop
                ? 'Check the adapter, discover a controller and record its supported channels.'
                : 'Review WRAITH-Link captures offline. Use the desktop app for USB access.'}
            </p>
          </div>
          <div className="view-actions">
            <ImportLog diagnostics={d} />
            {d.capture && (
              <button type="button" className="button" onClick={onViewCapture}>
                <Activity size={15} />
                View session
              </button>
            )}
          </div>
        </header>
        <Trouble diagnostics={d} />
        {isDesktop && <SerialPreview diagnostics={d} />}
        {isDesktop && (
          <div className="two-up">
            <LinkPanel diagnostics={d} />
            <MeasurementPanel diagnostics={d} />
          </div>
        )}
        {(d.receiver || d.task === 'monitor') && (
          <section className="panel">
            <div className="panel-head">
              <h2>
                <Radio size={16} /> Link RX
              </h2>
              {d.task === 'monitor' ? (
                <span className="tag">Receiving</span>
              ) : (
                <button
                  type="button"
                  className="button small"
                  disabled={!!d.task}
                  onClick={() => d.dismissReceiver()}
                >
                  Dismiss receiver log
                </button>
              )}
            </div>
            {d.receiver ? (
              <RxResult review={d.receiver} running={d.task === 'monitor'} />
            ) : (
              <p role="status" className="panel-intro">
                Waiting for receiver identification and the first batch…
              </p>
            )}
          </section>
        )}
        <FirstContactView busy={!!d.task} />
        <SnapshotView busy={!!d.task} />
        <CodesView busy={!!d.task} />
        <VisitReviewPanel busy={!!d.task} />
        <LinkCapture busy={!!d.task} />
        <LinkScopeView busy={!!d.task} />
        <LinkPulseView busy={!!d.task} />
        <SerialTraceReview
          busy={!!d.task}
          latest={isDesktop ? lastTrace : undefined}
          history={isDesktop ? traceHistory : undefined}
          onClear={d.forgetTraces}
          revision={d.traceRevision}
        />
        <FrameArchiveView busy={!!d.task} />
        <WriteLab busy={!!d.task} />
        {isDesktop && <SavedEvidence busy={!!d.task} />}
        <div className="two-up">
          <div className="rehearsal-column">
            <Rehearsal diagnostics={d} />
            <StatusRehearsal busy={!!d.task} />
            <IdRehearsal busy={!!d.task} />
          </div>
          <ResearchPanel project={project} />
        </div>
      </div>
    </div>
  );
}
