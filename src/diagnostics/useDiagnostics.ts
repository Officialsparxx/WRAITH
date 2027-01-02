import { useRef, useState } from 'react';
import { listAdapters, type Adapter } from '../native';
import { verifyDetail, type DetailRequest, type DetailResult } from './vpwDetail';
import type { RxReview } from './linkRx';
import { verifyCheck } from './serialTrace';
import * as bridge from './bridge';
import {
  connectionProblem,
  defaultConfig,
  defaultConnection,
  initialPids,
  issueFrom,
  logProblem,
  needsExport,
  reserveHistory,
  setupReport,
  sameDiscovery,
} from './session';
import type {
  AdapterCheck,
  Capture,
  Connection,
  Discovery,
  Issue,
  LogConfig,
  Scenario,
  VpwCheck,
} from './types';

import type { CalibrationInfo, EmissionStatus } from './types';
type Task =
  | 'scan'
  | 'adapter'
  | 'monitor'
  | 'detail'
  | 'once'
  | 'probe'
  | 'status'
  | 'calibration'
  | 'read'
  | 'log'
  | 'replay'
  | 'import';
export const taskLabel: Record<Task, string> = {
  scan: 'Listing ports',
  adapter: 'Checking adapter',
  monitor: 'Monitoring Link RX',
  detail: 'Reading VPW data',
  once: 'Checking VPW once',
  probe: 'Discovering ECU',
  calibration: 'Checking IDs',
  status: 'Checking emissions',
  read: 'Reading once',
  log: 'Logging',
  replay: 'Running rehearsal',
  import: 'Checking file',
};
export type Diagnostics = ReturnType<typeof useDiagnostics>;

/** Lives at app level. Navigating between panels leaves the worker, the
 * selected configuration and any partial results intact. */
export function useDiagnostics(showCapture: () => void, stopSimulation: () => void) {
  const [adapters, setAdapters] = useState<Adapter[] | null>(null);
  const [connection, setConnection] = useState<Connection>(defaultConnection);
  const [check, setCheck] = useState<AdapterCheck | null>(null);
  const [detail, setDetail] = useState<DetailResult | null>(null);
  const [receiver, setReceiver] = useState<RxReview | null>(null);
  const [monitorSeconds, setMonitorSeconds] = useState(30);
  const [showSerial, setShowSerial] = useState(false);
  const [traceRevision, setTraceRevision] = useState(0);
  const [vpwCheck, setVpwCheck] = useState<VpwCheck | null>(null);
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [emissions, setEmissions] = useState<EmissionStatus | null>(null);
  const [calibration, setCalibration] = useState<CalibrationInfo | null>(null);
  const [responders, setResponders] = useState<string[]>([]);
  const [config, setConfig] = useState<LogConfig>(defaultConfig);
  const [scenario, setScenario] = useState<Scenario>('vpw');
  const [replaySource, setReplaySource] = useState<string>();
  const [replayResponders, setReplayResponders] = useState<string[]>([]);
  const [capture, setCapture] = useState<Capture | null>(null);
  const [captureId, setCaptureId] = useState(0);
  const [prior, setPrior] = useState<Capture[]>([]);
  const [trouble, setTrouble] = useState<
    (Issue & { task: Task; report: ReturnType<typeof setupReport> }) | null
  >(null);
  const [task, setTask] = useState<Task | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const busy = useRef(false);

  function changeConnection(next: Connection) {
    if (busy.current) return;
    setVpwCheck(null);
    if (next.port !== connection.port) {
      next = {
        ...next,
        expectedPortFingerprint: adapters?.find((a) => a.name === next.port)?.portFingerprint,
      };
    }
    if (
      connection.port !== next.port ||
      connection.baudRate !== next.baudRate ||
      connection.commandTimeoutMs !== next.commandTimeoutMs ||
      connection.protocol !== next.protocol
    ) {
      next = { ...next, ecuSource: undefined };
      setResponders([]);
      setCheck(null);
    }
    setDiscovery(null);
    setDetail(null);
    setEmissions(null);
    setCalibration(null);
    setTrouble(null);
    setConnection(next);
  }

  function changeScenario(next: Scenario) {
    if (busy.current) return;
    setScenario(next);
    setReplayResponders([]);
    setReplaySource(undefined);
    if (trouble?.task === 'replay') setTrouble(null);
  }

  function selectCapture(index: number) {
    if (busy.current || !capture || !prior[index]) return;
    const next = prior.slice();
    next.splice(index, 1);
    setCapture(prior[index]);
    setCaptureId((id) => id + 1);
    setPrior([capture, ...next]);
    setTrouble(null);
  }

  function recordIssue(error: unknown, kind: Task) {
    const issue = { ...issueFrom(error), task: kind };
    setTrouble({ ...issue, report: setupReport(issue, connection, scenario) });
  }

  function forgetAdapter() {
    setVpwCheck(null);
    setCheck(null);
    setDiscovery(null);
    setDetail(null);
    setEmissions(null);
    setCalibration(null);
    setResponders([]);
    setConnection({ ...connection, ecuSource: undefined });
  }

  function markSaved(item: Capture, savedPath: string) {
    // The user may have switched sessions while Rust synced the file.
    const update = (current: Capture) => (current === item ? { ...current, savedPath } : current);
    setCapture((current) => current && update(current));
    setPrior((items) => items.map(update));
  }

  const pendingExports = [capture, ...prior].filter(needsExport).length;

  async function perform(kind: Task, file?: File, request?: DetailRequest) {
    if (busy.current) return;
    const { keep, eviction } = reserveHistory(capture, prior);
    if (['read', 'log', 'replay', 'import'].includes(kind) && eviction && needsExport(eviction)) {
      const when = new Date(eviction.header.startedAtUnixMs).toLocaleString();
      if (
        !window.confirm(
          'All five diagnostic sessions are still in memory without a saved log. Continuing will replace the least recently viewed one (' +
            when +
            ', ECU 0x' +
            eviction.header.connection.ecuSource +
            '). Continue and discard it?',
        )
      )
        return;
    }
    busy.current = true;
    setTask(kind);
    setCancelling(false);
    setTrouble(null);
    let partial: Capture | null = null;
    const publish = (next: Capture) => {
      if (!partial && capture) setPrior(keep);
      if (!partial) {
        setCaptureId((id) => id + 1);
        showCapture();
      }
      partial = next;
      setCapture(next);
    };
    try {
      if (kind === 'scan') {
        setVpwCheck(null);
        setCalibration(null);
        setAdapters(null);
        setCheck(null);
        setDiscovery(null);
        setDetail(null);
        setEmissions(null);
        setResponders([]);
        setConnection({
          ...connection,
          port: '',
          ecuSource: undefined,
          expectedPortFingerprint: undefined,
        });
        setAdapters(await listAdapters());
        return;
      }
      stopSimulation();
      if (kind === 'import') {
        if (file) publish(await bridge.importLog(file));
        return;
      }
      if (kind === 'replay') {
        publish(await bridge.replay(scenario, replaySource));
        return;
      }
      if (!connection.expectedPortFingerprint)
        throw new Error('Scan and select the adapter again.');
      const issue = connectionProblem(connection);
      if (issue || !adapters?.some((a) => a.name === connection.port))
        throw new Error(issue ?? 'Select a port from the latest scan.');
      if (kind === 'monitor') {
        if (receiver) throw new Error('Save or dismiss the previous receiver capture first.');
        if (
          connection.baudRate !== 38400 ||
          connection.protocol !== 'j1850-vpw' ||
          connection.ecuSource
        )
          throw new Error('Use the WRAITH-Link RX profile at 38,400 baud without a selected ECU.');
        forgetAdapter();
        setReceiver(await bridge.monitorLink(connection, monitorSeconds, setReceiver));
        return;
      }
      if (kind === 'adapter') {
        forgetAdapter();
        setCheck(await bridge.checkAdapter(connection));
        return;
      }
      if (kind === 'once' || kind === 'probe') {
        setVpwCheck(null);
        setCalibration(null);
        setDiscovery(null);
        setDetail(null);
        setEmissions(null);
        if (!check || check.port !== connection.port || check.baudRate !== connection.baudRate)
          throw new Error('Check the selected adapter before discovery.');
        if ([check.adapterIdentity, check.resetBanner].some((name) => /WRAITH-Link/i.test(name)))
          throw new Error(
            'Use the receiver monitor for WRAITH-Link RX. Vehicle queries are unavailable.',
          );
        if (kind === 'once') {
          if (connection.protocol !== 'j1850-vpw' || connection.ecuSource)
            throw new Error('Select J1850 VPW and check the adapter again before the first query.');
          const result = await bridge.checkVpw(connection, check.adapterIdentity);
          verifyCheck(result, check);
          setVpwCheck(result);
          return;
        }
        const info = await bridge.probe(connection, check.adapterIdentity);
        if (
          info.adapterIdentity !== check.adapterIdentity ||
          info.port !== check.port ||
          info.baudRate !== check.baudRate
        ) {
          forgetAdapter();
          throw new Error(
            'The adapter changed since the identity check. Confirm the port and check the adapter again.',
          );
        }
        setDiscovery(info);
        setResponders(info.responders);
        setConnection({ ...connection, ecuSource: info.ecuSource });
        setConfig({ ...defaultConfig, pids: initialPids(info) });
        return;
      }
      if (!discovery) throw new Error('Discover the ECU before requesting measurements.');
      if (kind === 'detail') {
        if (
          !request ||
          connection.protocol !== 'j1850-vpw' ||
          discovery.protocol !== 'j1850-vpw' ||
          connection.ecuSource !== discovery.ecuSource ||
          !discovery.rawSupportPayloads?.length
        )
          throw new Error('Discover the selected VPW source before requesting details.');
        if (request.kind === 'current' && !discovery.supportedPids.includes(request.pid))
          throw new Error('This field was not advertised.');
        if (
          request.kind === 'freeze-value' &&
          (!detail?.freeze ||
            detail.freeze.trigger !== request.trigger ||
            !detail.freeze.pids.includes(request.pid))
        )
          throw new Error('Check the freeze-frame index first.');
        setDetail(null);
        setDetail(
          verifyDetail(await bridge.vpwDetail(connection, discovery, request), request, discovery),
        );
        return;
      }
      if (kind === 'status') {
        setEmissions(null);
        if (!discovery.supportedPids.includes(1))
          throw new Error('This ECU did not advertise monitor status.');
        const result = await bridge.emissionStatus(connection, discovery);
        if (
          result.provenance !== 'vehicle-diagnostic' ||
          !sameDiscovery(result.connection, discovery)
        )
          throw new Error('Emissions result did not match this discovery. Discover the ECU again.');
        setEmissions(result);
        return;
      }
      if (kind === 'calibration') {
        setCalibration(null);
        if (
          connection.protocol !== 'j1850-vpw' ||
          discovery.protocol !== 'j1850-vpw' ||
          connection.ecuSource !== discovery.ecuSource
        )
          throw new Error('Use a specific VPW source from discovery for this check.');
        const ids = await bridge.calibrationIds(connection, discovery);
        if (ids.provenance !== 'vehicle-diagnostic' || !sameDiscovery(ids.connection, discovery))
          throw new Error('Adapter or source changed. Discover the ECU again.');
        setCalibration(ids);
        return;
      }
      const invalid = logProblem(
        kind === 'read' ? { ...defaultConfig, pids: config.pids } : config,
        discovery,
      );
      if (invalid) throw new Error(invalid);
      const log =
        kind === 'read'
          ? await bridge.read(connection, config.pids, discovery)
          : await bridge.stream(connection, config, discovery, publish);
      if (
        log.header.provenance !== 'vehicle-diagnostic' ||
        !sameDiscovery(log.header.connection, discovery)
      )
        throw new Error(
          'Connection changed since discovery. Review the source and discover again.',
        );
      publish(await bridge.checkLog(log, 'adapter'));
      if (log.summary.status === 'failed') {
        if (log.summary.issue?.adapterAlert) {
          forgetAdapter();
          return;
        }
        setDiscovery(null);
        setDetail(null);
        setEmissions(null);
        setCalibration(null);
        if (['discovery_changed', 'ecu_not_found'].includes(log.summary.issue?.code ?? '')) {
          setResponders([]);
          setConnection({ ...connection, ecuSource: undefined });
        }
      }
    } catch (error) {
      const issue = issueFrom(error);
      if (partial) {
        const captured = partial as Capture;
        setCapture({ ...captured, interruption: issue.message, summary: undefined });
      }
      if (
        kind === 'detail' ||
        kind === 'read' ||
        kind === 'log' ||
        kind === 'calibration' ||
        kind === 'status'
      ) {
        setDiscovery(null);
        setDetail(null);
        setEmissions(null);
        setCalibration(null);
      }
      if (
        kind === 'once' ||
        kind === 'monitor' ||
        issue.code === 'adapter_changed' ||
        issue.code === 'passive_listener' ||
        (issue.details?.adapterAlert && kind !== 'replay' && kind !== 'import')
      ) {
        forgetAdapter();
      }
      if (issue.code === 'port_changed') {
        setAdapters(null);
        setCheck(null);
        setDiscovery(null);
        setDetail(null);
        setEmissions(null);
        setCalibration(null);
        setResponders([]);
        setConnection({
          ...connection,
          port: '',
          ecuSource: undefined,
          expectedPortFingerprint: undefined,
        });
      }
      if (['ecu_not_found', 'discovery_changed'].includes(issue.code)) {
        setResponders([]);
        setConnection({ ...connection, ecuSource: undefined });
      }
      if (issue.code === 'ambiguous_ecu') {
        const sources = issue.details?.responders ?? [];
        if (kind === 'replay') setReplayResponders(sources);
        else {
          setResponders(sources);
          setConnection({ ...connection, ecuSource: undefined });
        }
      }
      recordIssue(issue, kind);
    } finally {
      if (!['scan', 'replay', 'import', 'monitor'].includes(kind)) setTraceRevision((n) => n + 1);
      busy.current = false;
      setTask(null);
      setCancelling(false);
    }
  }

  async function cancel() {
    if (!task || cancelling) return;
    setCancelling(true);
    try {
      const accepted = await bridge.cancel();
      if (!accepted) setCancelling(false);
    } catch (error) {
      setCancelling(false);
      recordIssue(error, task);
    }
  }
  const hardware =
    task === 'adapter' ||
    task === 'monitor' ||
    task === 'detail' ||
    task === 'once' ||
    task === 'probe' ||
    task === 'calibration' ||
    task === 'status' ||
    task === 'read' ||
    task === 'log';
  return {
    adapters,
    detail,
    readDetail: (request: DetailRequest) => perform('detail', undefined, request),
    receiver,
    dismissReceiver: () => {
      if (!busy.current) setReceiver(null);
    },
    monitorSeconds,
    setMonitorSeconds,
    showSerial,
    setShowSerial,
    traceRevision,
    forgetTraces: () => {
      setShowSerial(false);
      setTraceRevision((n) => n + 1);
    },
    forgetAdapter,
    connection,
    changeConnection,
    check,
    vpwCheck,
    discovery,
    calibration,
    emissions,
    responders,
    config,
    setConfig,
    task,
    hardware,
    cancelling,
    cancel,
    trouble,
    perform,
    scenario,
    changeScenario,
    replaySource,
    setReplaySource,
    replayResponders,
    capture,
    captureId,
    prior,
    selectCapture,
    markSaved,
    pendingExports,
  };
}
