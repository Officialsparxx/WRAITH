import type { Discovery } from './types';
import { inspectVpw, fieldName, type VpwFrame } from './vpw';

export type DetailRequest =
  | { kind: 'current'; pid: number }
  | { kind: 'pending' }
  | { kind: 'freeze-index' }
  | { kind: 'freeze-value'; pid: number; trigger: number };
export interface DetailResult {
  kind: DetailRequest['kind'];
  request: DetailRequest;
  source: string;
  frames: VpwFrame[];
  freeze?: { trigger: number; pids: number[] };
}
interface NativeDetail {
  request: DetailRequest;
  source: string;
  frames: string[];
  hardwareVerified: false;
}

function bad(): never {
  throw new Error('VPW data did not match the selected source and request. Repeat discovery.');
}
function validatePending(frames: VpwFrame[]) {
  const seen = new Set<string>();
  let padded = false;
  for (const f of frames) {
    if (padded) bad();
    const data = f.hex.split(' ').slice(3, -1);
    if (data.length !== 7 || data[0] !== '47') bad();
    for (let i = 1; i < 7; i += 2) {
      const word = data[i] + data[i + 1];
      if (word === '0000') padded = true;
      else if (padded || seen.has(word) || seen.size >= 127) bad();
      else seen.add(word);
    }
  }
}

// Independently validate the returned bytes against the foreground action.
// Keep the freeze support mask separate from the current-data map.
export function verifyDetail(
  value: unknown,
  expected: DetailRequest,
  info?: Discovery,
): DetailResult {
  const v = value as NativeDetail;
  if (
    !v ||
    !v.request ||
    v.request.kind !== expected.kind ||
    v.hardwareVerified !== false ||
    (info && (v.source !== info.ecuSource || info.protocol !== 'j1850-vpw')) ||
    !Array.isArray(v.frames) ||
    !v.frames.length ||
    v.frames.length > 43
  )
    bad();
  const request = v.request;
  if (
    !['current', 'pending', 'freeze-index', 'freeze-value'].includes(request.kind) ||
    ((request.kind === 'current' || request.kind === 'freeze-value') &&
      (!Number.isInteger(request.pid) || !fieldName(request.pid)))
  )
    bad();
  if (
    'pid' in expected &&
    (!('pid' in request) || expected.pid !== request.pid || !fieldName(expected.pid))
  )
    bad();
  const frames = v.frames.map((s) => inspectVpw(s, null, 'adapter'));
  if (frames.some((f) => f.kind !== 'reply' || f.source !== v.source)) bad();
  const result: DetailResult = { kind: expected.kind, request: expected, source: v.source, frames };
  if (expected.kind === 'pending') {
    validatePending(frames);
    return result;
  }
  if (expected.kind === 'current') {
    if (
      frames.length !== 1 ||
      frames[0].pid !== expected.pid ||
      frames[0].hex.split(' ')[3] !== '41' ||
      (info && !info.supportedPids.includes(expected.pid))
    )
      bad();
    return result;
  }
  if (
    frames.some((f) => f.freezeNumber !== 0) ||
    frames[0].pid !== 0 ||
    !frames[0].freezePage?.includes(2) ||
    frames[1]?.pid !== 2 ||
    frames[1].freezeTrigger == null
  )
    bad();
  const trigger = frames[1].freezeTrigger;
  let pos = 2;
  const pids = frames[0].freezePage.slice();
  if (trigger) {
    for (const page of [0x20, 0x40]) {
      if (!pids.includes(page)) break;
      const f = frames[pos++];
      if (!f || !f.freezePage || f.pid !== page) bad();
      pids.push(...f.freezePage);
    }
  }
  if (expected.kind === 'freeze-value') {
    if (
      !trigger ||
      request.kind !== 'freeze-value' ||
      request.trigger !== trigger ||
      expected.trigger !== trigger ||
      expected.pid === 2 ||
      !pids.includes(expected.pid) ||
      frames[pos++]?.pid !== expected.pid
    )
      bad();
  }
  if (frames.length !== pos) bad();
  result.freeze = {
    trigger,
    pids: pids.filter((pid) => trigger > 0 && pid !== 2 && fieldName(pid)),
  };
  return result;
}
export function saveDetail(result: DetailResult) {
  return {
    schemaVersion: 1,
    artifactType: 'wraith-vpw-detail',
    hardwareVerified: false,
    source: result.source,
    request: result.request,
    frames: result.frames.map((f) => f.hex),
  };
}

export function savedVpw(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const v = value as {
    artifactType?: unknown;
    schemaVersion?: unknown;
    hardwareVerified?: unknown;
    replies?: unknown;
    request?: DetailRequest;
  };
  if (v.hardwareVerified !== false) return null;
  if (
    v.artifactType !== undefined &&
    (v.schemaVersion !== 1 ||
      !['wraith-vpw-detail', 'wraith-vpw-check'].includes(String(v.artifactType)))
  )
    return null;
  if (v.request && typeof v.request === 'object' && v.artifactType !== 'wraith-vpw-check') {
    return verifyDetail(v, v.request).frames;
  }
  if (
    v.artifactType === 'wraith-vpw-detail' ||
    !Array.isArray(v.replies) ||
    !v.replies.length ||
    v.replies.length > 64
  )
    return null;
  const seen = new Set<string>();
  return v.replies.map((item) => {
    if (!item || typeof item.frame !== 'string') bad();
    const f = inspectVpw(item.frame, null, 'adapter');
    if (
      f.pid !== 0 ||
      !f.source ||
      f.source !== item.source ||
      !f.supported ||
      seen.has(f.source) ||
      JSON.stringify(f.supported) !== JSON.stringify(item.supportedPids)
    )
      bad();
    seen.add(f.source);
    return f;
  });
}
