import { channelByPid, fieldName, fuelState, octet, type VpwFrame } from './vpw';
import fields from '../../crates/wraith-obd/src/vpw-fields.json' with { type: 'json' };

export const categories = ['Engine', 'Air & fuel', 'Exhaust', 'Status'] as const;
export type Category = (typeof categories)[number];
const category = (pid: number): Category =>
  [0x01, 0x03, 0x1c].includes(pid)
    ? 'Status'
    : [0x13, 0x14, 0x15].includes(pid)
      ? 'Exhaust'
      : [0x06, 0x07, 0x0b, 0x0f, 0x10, 0x11].includes(pid)
        ? 'Air & fuel'
        : 'Engine';
const widths: Record<string, number> = { u8: 1, u16: 2, i16: 2, 'u8-pair': 2, 'u16-pair': 4 };
export function channelInfo(pid: number) {
  const numeric = channelByPid.get(pid),
    other = fields.find((f) => f.pid === pid);
  const width = numeric ? widths[numeric.raw] : other?.width;
  return {
    pid,
    id: octet(pid),
    name: fieldName(pid) ?? 'Unmapped parameter',
    category: category(pid),
    width: width ?? null,
    unit: numeric?.unit ?? null,
    format: numeric ? 'numeric' : other ? 'status' : 'raw',
  };
}

// Historical spark-ignition monitor layout and PID 1C codes through 0D.
// SAE J1979 APR2002, appendix B. Keep unsupported enumerations in hex.
const standards = [
  '',
  'OBD II · California',
  'OBD · Federal',
  'OBD and OBD II',
  'OBD I',
  'No OBD compliance indicated',
  'EOBD',
  'EOBD and OBD II',
  'EOBD and OBD',
  'EOBD, OBD and OBD II',
  'JOBD',
  'JOBD and OBD II',
  'JOBD and EOBD',
  'JOBD, EOBD and OBD II',
];
const monitors = [
  'Misfire',
  'Fuel system',
  'Components',
  'Catalyst',
  'Heated catalyst',
  'Evaporative system',
  'Secondary air',
  'A/C refrigerant',
  'Oxygen sensor',
  'Oxygen sensor heater',
  'EGR',
];

export function decodeReading(frame: VpwFrame) {
  // Read status bytes only from a positive, correctly sized current-data reply.
  const raw = frame.hex.split(' ');
  if (
    frame.kind !== 'reply' ||
    raw[3] !== '41' ||
    frame.pid == null ||
    frame.supported ||
    frame.freezeNumber !== undefined
  )
    throw new Error('Expected a checked current-data reading.');
  const data = raw.slice(5, -1);
  const [a, b, c, d] = data.map((v) => parseInt(v, 16));
  const pid = frame.pid;
  const info = channelInfo(pid);
  const oxygen = pid >= 0x14 && pid <= 0x1b;
  const trim = oxygen && b !== 0xff ? (b * 100) / 128 - 100 : null;
  const standard = pid === 0x1c ? standards[a] || 'Unmapped OBD standard' : null;
  const fuel = pid === 3 ? [fuelState(a), fuelState(b)] : null;
  const sensors =
    pid === 0x13
      ? Array.from({ length: 8 }, (_, i) => ({
          label: 'B' + (1 + Math.floor(i / 4)) + 'S' + (1 + (i % 4)),
          present: !!(a & (1 << i)),
        }))
      : null;
  const supported = (b & 7) | (c << 3),
    pending = ((b >> 4) & 7) | (d << 3);
  const readiness =
    pid === 1
      ? {
          mil: !!(a & 0x80),
          confirmedCount: a & 127,
          monitors:
            b & 8
              ? null
              : monitors.map((name, i) => ({
                  name,
                  status: !(supported & (1 << i))
                    ? 'unsupported'
                    : pending & (1 << i)
                      ? 'incomplete'
                      : 'complete',
                })),
        }
      : null;
  const states = readiness?.monitors
    ?.filter((m) => m.status !== 'unsupported')
    .map((m) => m.name + ' ' + m.status);
  const detail = standard
    ? standard + ' · 0x' + data[0]
    : frame.detail + (states?.length ? ' · ' + states.join(', ') : '');
  return {
    ...info,
    dataHex: data.join(' '),
    detail,
    value: frame.reading?.value ?? null,
    ...(oxygen ? { trimPercent: trim, trimAvailable: trim !== null } : {}),
    ...(standard ? { standard } : {}),
    ...(readiness ? { readiness } : {}),
    ...(sensors ? { sensors } : {}),
    ...(fuel ? { fuel } : {}),
  };
}

export function explainReading(frame: VpwFrame) {
  return decodeReading(frame).detail;
}
