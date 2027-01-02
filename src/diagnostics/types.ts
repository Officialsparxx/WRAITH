import type { AdapterAlert } from './alerts';

export type Protocol =
  'j1850-vpw' | 'can11-bit500k' | 'can29-bit500k' | 'can11-bit250k' | 'can29-bit250k';
export type Scenario =
  | 'vpw'
  | 'vpw-key-on'
  | 'vpw-missing'
  | 'vpw-corrupt'
  | 'vpw-multiple'
  | 'can'
  | 'adapter-silent'
  | 'vpw-rejected'
  | 'vpw-bus-busy'
  | 'vpw-reset'
  | 'vpw-no-ecu';
export interface Connection {
  port: string;
  expectedPortFingerprint?: string;
  baudRate: number;
  protocol: 'j1850-vpw' | 'auto';
  ecuSource?: string;
  commandTimeoutMs: number;
}
export interface AdapterCheck {
  port: string;
  baudRate: number;
  adapterIdentity: string;
  resetBanner: string;
  vehicleQueriesSent: 0;
  hardwareVerified: false;
  notes: string[];
}
export interface VpwCheck {
  port: string;
  baudRate: number;
  adapterIdentity: string;
  latencyMs: number;
  hardwareVerified: false;
  replies: { source: string; frame: string; supportedPids: number[] }[];
}
export interface Discovery {
  port: string;
  baudRate: number;
  adapterIdentity: string;
  protocol: Protocol;
  ecuSource: string;
  responders: string[];
  supportedPids: number[];
  rawSupportPayloads?: number[][];
  hardwareVerified: false;
}
export type IdDemo = 'vpw-id' | 'vpw-unadvertised' | 'vpw-silent' | 'vpw-truncated';
export interface CalibrationInfo {
  schemaVersion: 1;
  provenance: 'vehicle-diagnostic' | 'scripted-replay';
  connection: Discovery;
  status: 'reported' | 'not-advertised' | 'no-reply';
  requests: string[];
  supportedInfoTypes: number[] | null;
  messageCount: number | null;
  calibrationIds: string[];
  rawResponses: number[][][];
  controllerIdentified: false;
  firmwareReadSupported: false;
  notes: string[];
}
export type StatusDemo = 'vpw-codes' | 'vpw-missing' | 'vpw-zero' | 'can';
export interface EmissionStatus {
  schemaVersion: 1;
  artifactType: 'wraith-emission-status';
  provenance: 'scripted-replay' | 'vehicle-diagnostic';
  startedAtUnixMs: number;
  connection: Discovery;
  requests: string[];
  rawStatusPayload: number[];
  rawCodePayloads: number[][];
  milCommandedOn: boolean;
  confirmedCount: number;
  codeStatus: 'zero-reported' | 'count-only' | 'complete' | 'no-reply' | 'count-mismatch';
  confirmedCodes: string[] | null;
  monitorLayout: 'spark' | 'compression';
  supportedMonitors: { name: string; complete: boolean }[];
  notes: string[];
  codesCleared: false;
  identityVerified: false;
}

export interface DiscoveryReview {
  selectedSource: string;
  responders: string[];
  calibrationIds: string[];
  emissions: EmissionStatus | null;
  summary: {
    schemaVersion: 1;
    provenance: 'vehicle-diagnostic' | 'scripted-replay';
    protocol: Protocol;
    adapterCheckIncluded: boolean;
    responderCount: number;
    supportPayloadsChecked: boolean;
    supportedPids: number[];
    availableMeasurementPids: number[];
    emissionStatusSupported: boolean;
    emissionsIncluded: boolean;
    calibrationCheck: CalibrationInfo['status'] | 'not-included' | 'legacy-unchecked';
    calibrationIdCount: number;
    identityVerified: false;
    firmwareReadSupported: false;
    tuningValidated: false;
    liveConnection: false;
  };
}
export interface LogConfig {
  pids: number[];
  cycles: number;
  intervalMs: number;
  maxDurationMs: number;
}
export interface Header {
  schemaVersion: 1;
  provenance: 'vehicle-diagnostic' | 'scripted-replay';
  startedAtUnixMs: number;
  connection: Discovery;
  config: LogConfig;
  activePids: number[];
  unsupportedPids: number[];
  notes: string[];
}
export interface Issue {
  code: string;
  message: string;
  details?: { responders?: string[]; adapterCommand?: string; adapterAlert?: AdapterAlert };
  /** The log issue is already part of a session, outside the CLI error envelope. */
  adapterAlert?: AdapterAlert;
}
export interface Observation {
  seq: number;
  cycle: number;
  pid: number;
  source: string;
  name: string;
  unit: string;
  value: number | null;
  status: 'ok' | 'no_data';
  requestedAtUnixMs: number;
  receivedAtUnixMs: number;
  elapsedMs: number;
  pollDurationMs: number;
  responseLatencyMs: number | null;
  rawPayload: number[] | null;
  issue: Issue | null;
}
export interface Summary {
  status: 'completed' | 'cancelled' | 'duration_limit' | 'failed';
  complete: boolean;
  completedCycles: number;
  observations: number;
  missingObservations: number;
  elapsedMs: number;
  endedAtUnixMs: number;
  issue: Issue | null;
}
export interface SessionLog {
  header: Header;
  observations: Observation[];
  summary: Summary;
}
export type Event =
  | { type: 'session_start'; data: Header }
  | { type: 'observation'; data: Observation }
  | { type: 'session_end'; data: Summary };
export interface ChannelReport {
  pid: number;
  name: string;
  unit: string;
  valid: number;
  missing: number;
  minimum: number | null;
  maximum: number | null;
  mean: number | null;
  longestGapMs: number | null;
  meanIntervalMs: number | null;
}
export interface Coverage {
  rpmLowerBounds: number[];
  mapKpaLowerBounds: number[];
  pairs: number;
  cyclesMissingPair: number;
  partialCycleExcluded: boolean;
  minSeparationMs: number | null;
  maxSeparationMs: number | null;
  occupied: Array<{
    rpmLower: number;
    mapKpaLower: number;
    count: number;
    firstCycle: number;
    lastCycle: number;
    maxSeparationMs: number;
  }>;
  basis: string;
}
export interface Report {
  adapterAlert?: AdapterAlert;
  schemaVersion: 1;
  provenance: Header['provenance'];
  status: Summary['status'];
  complete: boolean;
  validObservations: number;
  missingObservations: number;
  unsupportedPids: number[];
  channels: ChannelReport[];
  coverage: Coverage | null;
  warnings: string[];
  identityVerified: false;
  tuningValidated: false;
}
export interface Capture {
  header: Header;
  observations: Observation[];
  summary?: Summary;
  report?: Report;
  origin: 'replay' | 'import' | 'adapter';
  interruption?: string;
  // UI state only. Never include this path in an exported log or report.
  savedPath?: string;
}
