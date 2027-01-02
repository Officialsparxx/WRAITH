// Decode evidence only. No request builder, vehicle selection or transport.
// SAE J1979 page order and J1850 examples are listed in docs/obd-references.md.
import scalars from '../../crates/wraith-obd/src/mode01.json' with { type: 'json' };
import extraFields from '../../crates/wraith-obd/src/vpw-fields.json' with { type: 'json' };
import type { LinkFrame } from './linkCaptureLog';

export const octet = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
export const hexText = (bytes: number[]) => bytes.map(octet).join(' ');
export const channelByPid = new Map(scalars.map((entry) => [entry.pid, entry]));
const extraByPid = new Map(extraFields.map((field) => [field.pid, field]));
export const fieldName = (pid: number) => channelByPid.get(pid)?.name ?? extraByPid.get(pid)?.name;
export const pid00Request = '68 6A F1 01 00 17';

// CRC-8/SAE-J1850, MSB first. Never accept the capture's verdict alone.
export function vpwCrc(bytes: number[]) {
  let r = 0xff;
  for (const byte of bytes) {
    r ^= byte;
    for (let i = 0; i < 8; i++) r = ((r << 1) ^ (r & 0x80 ? 0x1d : 0)) & 255;
  }
  return r ^ 0xff;
}

export type FrameKind = 'request' | 'reply' | 'negative' | 'unknown' | 'damaged';
export interface VpwFrame {
  ms: number | null;
  hex: string;
  reported:
    | LinkFrame['result']
    | 'fixture'
    | 'probe'
    | 'adapter'
    | 'example'
    | 'scope'
    | 'monitor'
    | 'manual';
  kind: FrameKind;
  expectedCrc: string | null;
  source?: string;
  detail: string;
  pid?: number;
  supported?: number[];
  freezePage?: number[];
  freezeNumber?: number;
  freezeTrigger?: number;
  reading?: { name: string; value: number; unit: string };
}

const width: Record<string, number> = { u8: 1, u16: 2, i16: 2, 'u8-pair': 2, 'u16-pair': 4 };
const pair = (a: number, b: number) => (a << 8) | b;
const rounded = (value: number) => String(Number(value.toFixed(4)));

export function decodeScalar(pid: number, data: number[]) {
  const entry = channelByPid.get(pid);
  if (!entry || data.length !== width[entry.raw]) return;
  const [a, b] = data;
  let raw = entry.raw.startsWith('u8') ? a : pair(a, b);
  if (entry.raw === 'i16' && raw >= 0x8000) raw -= 0x10000;
  const value = (raw * entry.mul) / entry.div + entry.offset;
  return { name: entry.name, value, unit: entry.unit };
}

function secondary(pid: number, data: number[]) {
  if (pid >= 0x14 && pid <= 0x1b) {
    return data[1] === 255
      ? ' · trim unavailable'
      : ' · trim ' + rounded((data[1] * 100) / 128 - 100) + '%';
  }
  const cd = pair(data[2], data[3]);
  if (pid >= 0x24 && pid <= 0x2b) return ' · ' + rounded(cd / 8192) + ' V';
  if (pid >= 0x34 && pid <= 0x3b) return ' · ' + rounded(cd / 256 - 128) + ' mA';
  return '';
}

function bitmap(base: number, data: number[]) {
  const ids: number[] = [];
  for (let i = 0; i < 32; i++) {
    if (data[i >> 3] & (0x80 >> (i % 8))) ids.push(base + i + 1);
  }
  return ids;
}

export function dtc(hi: number, lo: number) {
  return 'PCBU'[hi >> 6] + ((hi >> 4) & 3) + (hi & 15).toString(16).toUpperCase() + octet(lo);
}

function status(bytes: number[]) {
  const [a, b, c, d] = bytes;
  // Completion flags are meaningful only for advertised monitors.
  const enabled = (b & 7) | (c << 3);
  const incomplete = ((b >> 4) & 7) | (d << 3);
  const bits = (n: number) => n.toString(2).replace(/0/g, '').length;
  const readiness = b & 8 ? 'compression layout' : 'spark layout';
  return (
    'MIL commanded ' +
    (a & 128 ? 'on' : 'off') +
    ' · confirmed count ' +
    (a & 127) +
    ' · ' +
    readiness +
    ' · incomplete bits ' +
    bits(enabled & incomplete) +
    '/' +
    bits(enabled)
  );
}

export function fuelState(byte: number) {
  const names: Record<number, string> = {
    0: 'no status',
    1: 'open loop, warm-up',
    2: 'closed loop',
    4: 'open loop, load or decel',
    8: 'open loop, fault',
    16: 'closed loop, feedback fault',
  };
  return names[byte] ?? '0x' + octet(byte);
}

function decodePid(
  pid: number,
  data: number[],
): Pick<VpwFrame, 'detail' | 'reading' | 'supported'> | null {
  const entry = channelByPid.get(pid);
  if (entry) {
    const reading = decodeScalar(pid, data);
    if (!reading) return null;
    return {
      reading,
      detail:
        reading.name + ' · ' + rounded(reading.value) + ' ' + reading.unit + secondary(pid, data),
    };
  }
  if (pid % 32 === 0 && pid <= 0xc0) {
    if (data.length !== 4) return null;
    const supported = bitmap(pid, data);
    return {
      supported,
      detail:
        'Supported PIDs ' +
        octet(pid + 1) +
        '–' +
        octet(pid + 32) +
        ' · ' +
        (supported.map(octet).join(' ') || 'no bits set'),
    };
  }
  const extra = extraByPid.get(pid);
  if (extra && data.length !== extra.width) return null;
  if (pid === 1) return data.length === 4 ? { detail: status(data) } : null;
  if (pid === 2)
    return data.length === 2
      ? { detail: 'Freeze DTC · ' + (data.some(Boolean) ? dtc(data[0], data[1]) : 'none reported') }
      : null;
  if (pid === 3)
    return data.length === 2
      ? { detail: 'Fuel systems · ' + data.map(fuelState).join(' / ') }
      : null;
  const [a, b, c, d] = data;
  if (pid === 0x12) {
    const flags: Record<number, string> = {
      1: 'upstream',
      2: 'downstream',
      4: 'off or atmosphere',
    };
    return { detail: 'Commanded secondary air · ' + (flags[a] ?? 'status 0x' + octet(a)) };
  }
  if (pid === 0x13 || pid === 0x1d) {
    const per = pid === 0x13 ? 4 : 2;
    const ids = Array.from({ length: 8 }, (_, i) => i)
      .filter((i) => a & (1 << i))
      .map((i) => 'B' + (Math.floor(i / per) + 1) + 'S' + ((i % per) + 1));
    return { detail: 'Oxygen sensors present · ' + (ids.join(' ') || 'no bits set') };
  }
  if (pid === 0x1e) return { detail: 'Power takeoff · ' + (a & 1 ? 'active' : 'inactive') };
  if (pid === 0x41)
    return {
      detail:
        'Drive-cycle monitor bits · ' + data.map((n) => n.toString(2).padStart(8, '0')).join(' '),
    };
  if (pid === 0x4f)
    return { detail: 'Maxima · ratio ' + a + ' · ' + b + ' V · ' + c + ' mA · ' + d * 10 + ' kPa' };
  if (pid === 0x50) return { detail: 'Maximum airflow · ' + a * 10 + ' g/s' };
  if (pid === 0x54)
    return { detail: 'EVAP vapor pressure · ' + ((pair(a, b) << 16) >> 16) + ' Pa' };
  if (pid >= 0x55 && pid <= 0x58)
    return {
      detail:
        extra!.name + ' · ' + data.map((n) => rounded((n * 100) / 128 - 100) + '%').join(' / '),
    };
  if (extra) return { detail: extra.name + ' · encoded value ' + hexText(data) };
  return data.length ? { detail: 'PID ' + octet(pid) + ' · raw ' + hexText(data) } : null;
}

// Interpret only a complete VPW record, never an embedded byte pattern. A
// negative response, observation of a request and unrecognized traffic are
// independent categories. A source byte is not a verified module identity.
export function inspectVpw(
  hex: string,
  ms: number | null,
  reported: VpwFrame['reported'],
): VpwFrame {
  if (!/^(?:[0-9a-f]{2} ){0,31}[0-9a-f]{2}$/i.test(hex))
    throw new Error('Expected one VPW frame of 1–32 hex bytes.');
  const bytes = hex.split(' ').map((x) => parseInt(x, 16));
  const crc = bytes.length >= 2 ? vpwCrc(bytes.slice(0, -1)) : null;
  const base = {
    hex: hex.toUpperCase(),
    ms,
    reported,
    expectedCrc: crc == null ? null : octet(crc),
  };
  const damaged = (detail: string): VpwFrame => ({ ...base, kind: 'damaged', detail });
  if (reported === 'broken' || reported === 'long')
    return damaged('Listener flagged ' + reported + ' · bytes may be partial');
  if (crc == null || bytes.at(-1) !== crc)
    return damaged(crc == null ? 'Missing checksum' : 'CRC mismatch · expected ' + octet(crc));
  if (reported === 'crc') return damaged('Listener flagged CRC despite a matching byte · withheld');
  if (bytes.length < 5)
    return { ...base, kind: 'unknown', detail: 'Short frame · no assumed header' };
  const [priority, target, sender] = bytes;
  const payload = bytes.slice(3, -1);
  const [service, pid, arg] = payload;
  const unknown = (detail: string): VpwFrame => ({ ...base, kind: 'unknown', detail });
  const source = octet(sender);
  if (priority === 0x68 && target === 0x6a) {
    return {
      ...base,
      source,
      kind: 'request',
      detail:
        'Observed request ' +
        hexText(payload) +
        (base.hex === pid00Request ? ' · PID discovery' : ''),
    };
  }
  if (priority !== 0x48 || target !== 0x6b || sender === 0xf1) {
    return unknown('Other traffic · byte 3 is ' + source + ' · raw only');
  }
  const response = { ...base, source };
  const malformed = () => damaged('Unexpected payload size or format · ' + hexText(payload));
  if (service === 0x7f) {
    if (payload.length !== 3) return malformed();
    return {
      ...response,
      kind: 'negative',
      detail: 'Negative response · service ' + octet(pid) + ' · code ' + octet(arg),
    };
  }
  if (service === 0x41 || service === 0x42) {
    const freeze = service === 0x42;
    if (payload.length < (freeze ? 4 : 3)) return malformed();
    const decoded = decodePid(pid, payload.slice(freeze ? 3 : 2));
    if (!decoded) return malformed();
    if (freeze)
      return {
        ...response,
        kind: 'reply',
        pid,
        freezeNumber: arg,
        ...(decoded.supported ? { freezePage: decoded.supported } : {}),
        ...(pid === 2 ? { freezeTrigger: pair(payload[3], payload[4]) } : {}),
        detail: 'Freeze frame ' + octet(arg) + ' · ' + decoded.detail,
      };
    return { ...response, kind: 'reply', pid, ...decoded };
  }
  if (service === 0x43 || service === 0x47) {
    if (payload.length !== 7) return malformed();
    const codes: string[] = [];
    let padding = false;
    for (let i = 1; i < payload.length; i += 2) {
      if (!payload[i] && !payload[i + 1]) padding = true;
      else if (padding) return malformed();
      else codes.push(dtc(payload[i], payload[i + 1]));
    }
    return {
      ...response,
      kind: 'reply',
      detail:
        (service === 0x43 ? 'Confirmed' : 'Pending') +
        ' DTC fragment · ' +
        (codes.join(' ') || 'padding only'),
    };
  }
  if (service === 0x49) {
    if (payload.length === 6 && pid === 0)
      return {
        ...response,
        kind: 'reply',
        detail:
          'Mode 09 types · ' + (bitmap(0, payload.slice(2)).map(octet).join(' ') || 'no bits set'),
      };
    if (payload.length === 3 && [1, 3, 5, 7, 9].includes(pid))
      return {
        ...response,
        kind: 'reply',
        detail: 'Mode 09 type ' + octet(pid) + ' · message count ' + arg,
      };
    if (payload.length === 7 && [2, 4, 6].includes(pid) && arg > 0) {
      const name = pid === 2 ? 'VIN' : pid === 4 ? 'CALID' : 'CVN';
      return {
        ...response,
        kind: 'reply',
        detail: name + ' fragment ' + arg + ' · ' + hexText(payload.slice(3)) + ' · partial only',
      };
    }
  }
  return { ...response, kind: 'unknown', detail: 'Unrecognized payload · ' + hexText(payload) };
}

export function vpwSummary(frames: VpwFrame[]) {
  const counts: Record<FrameKind, number> = {
    request: 0,
    reply: 0,
    negative: 0,
    damaged: 0,
    unknown: 0,
  };
  const sources = new Set<string>();
  const discovery = new Set<string>();
  const latest = new Map<string, VpwFrame>();
  for (const frame of frames) {
    counts[frame.kind]++;
    if (frame.source) sources.add(frame.source);
    if (frame.source && frame.kind === 'reply') {
      if (frame.pid === 0 && frame.supported) discovery.add(frame.source);
      if (frame.reading) latest.set(frame.source + '/' + frame.pid, frame);
    }
  }
  return {
    counts,
    sources: [...sources].sort(),
    discovery: [...discovery].sort(),
    latest: [...latest.values()],
  };
}
