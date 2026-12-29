import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  MAX_PROJECT_BYTES,
  parseProject,
  serializeProject,
  validateProject,
  type Project,
} from './domain';
import { imageOperation } from './images/binary';
import sessionPlans from './session-plans.json';

export interface SessionPlan {
  schemaVersion: 1;
  mode: 'dyno' | 'closed-course';
  provenance: 'planning-template';
  status: 'not-executed';
  requiredChannels: string[];
  steps: { title: string; description: string }[];
  limitations: string[];
}

export async function getSessionPlan(mode: SessionPlan['mode']): Promise<SessionPlan> {
  if (isDesktop) return invoke<SessionPlan>('get_session_plan', { mode });
  return structuredClone(sessionPlans[mode]) as SessionPlan;
}

export interface Adapter {
  portFingerprint: string;
  name: string;
  kind: string;
  manufacturer?: string | null;
  product?: string | null;
  serialNumber?: string | null;
  usbVid?: string | null;
  usbPid?: string | null;
}
export interface FirmwareInspection {
  name: string;
  sizeBytes: number;
  sha256: string;
  identification: 'unidentified';
  writeSupported: false;
}
export interface ValidationSummary {
  valid: true;
  mapCount: number;
  cellCount: number;
}
export const isDesktop = isTauri();

/** Only the desktop process selects an export directory and filename. */
export async function saveArtifact(
  kind: 'project' | 'log' | 'stream' | 'partial' | 'adapter' | 'discovery' | 'emissions',
  text: string,
) {
  if (!isDesktop) throw new Error('Verified saves require the desktop app.');
  return invoke<string>('save_artifact', { kind, text });
}

export async function cliLocation(): Promise<string | null> {
  return isDesktop ? invoke<string | null>('cli_location') : null;
}

export async function listAdapters(): Promise<Adapter[]> {
  if (!isDesktop)
    throw new Error(
      'Adapter discovery requires the WRAITH desktop app. Browser mode does not access USB devices.',
    );
  return invoke<Adapter[]>('list_adapters');
}
export async function inspectFirmware(
  name: string,
  buffer: ArrayBuffer,
): Promise<FirmwareInspection> {
  if (isDesktop) return imageOperation<FirmwareInspection>({ type: 'inspect', name }, buffer);
  const hash = await crypto.subtle.digest('SHA-256', buffer);
  return {
    name,
    sizeBytes: buffer.byteLength,
    sha256: Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join(''),
    identification: 'unidentified',
    writeSupported: false,
  };
}
export async function readProjectFile(file: File): Promise<Project> {
  if (file.size > MAX_PROJECT_BYTES) throw new Error('Project files must be 2 MiB or smaller.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  if (isDesktop) await invoke<ValidationSummary>('validate_project', { text });
  return parseProject(text);
}

export async function validateNativeProject(project: Project): Promise<ValidationSummary> {
  const validated = validateProject(project);
  if (isDesktop)
    return invoke<ValidationSummary>('validate_project', { text: serializeProject(validated) });
  return {
    valid: true,
    mapCount: validated.maps.length,
    cellCount: validated.maps.reduce((n, m) => n + m.values.length * m.xAxis.values.length, 0),
  };
}
