// Input-only SCOPE v1 window. Sample indices are relative to the saved
// window and do not share the serial clock of any other capture.
import { localDecisionMv, stepUs, calibrationLimitMv } from './linkPulse';
import { inspectVpw, hexText, vpwCrc, type VpwFrame } from './vpw';

export const SCOPE_BYTES = 65536;
const pre = 128,
  count = 2048,
  waiting = 2343750;
export interface Scope {
  trigger: number | null;
  sampled: number;
  raw: number[];
  mv: number[];
  peakMv: number | null;
  frames: VpwFrame[];
}

export function spans(values: number[], threshold: number) {
  const runs: { start: number; length: number; high: boolean }[] = [];
  for (let i = 0; i < values.length; i++) {
    const high = values[i] >= threshold;
    const last = runs.at(-1);
    if (last && last.high === high) last.length++;
    else runs.push({ start: i, length: 1, high });
  }
  return runs;
}

// Conservative receiver bins from the Link project. Include a one-sample
// uncertainty on both sides of a symbol. Never patch a gap or remove noise.
export function candidates(values: number[]) {
  const runs = spans(values, localDecisionMv);
  const frames: VpwFrame[] = [];
  for (let i = 1; i < runs.length; i++) {
    const sof = runs[i];
    if (!sof.high || sof.length < 14 || sof.length > 17 || runs[i - 1].length < 23) continue;
    const data: number[] = [];
    let bits = 0,
      byte = 0;
    for (let j = i + 1; j < runs.length; j++) {
      const { length, high } = runs[j];
      if (!high && length >= 20) {
        if (bits % 8 === 0 && data.length >= 2 && vpwCrc(data.slice(0, -1)) === data.at(-1)) {
          frames.push(inspectVpw(hexText(data), (sof.start * stepUs) / 1000, 'scope'));
        }
        break;
      }
      const short = length >= 4 && length <= 6;
      if (bits === 96 || (!short && (length < 9 || length > 11))) break;
      byte = ((byte << 1) | Number(short === high)) & 255;
      if (++bits % 8 === 0) data.push(byte);
    }
  }
  return frames;
}

export function parseScope(text: string): Scope {
  if (text.length > SCOPE_BYTES || /[^\x0a\x0d\x20-\x7e]/.test(text))
    throw new Error('Expected SCOPE v1 text up to 64 KiB.');
  const lines = text.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
  const header = /^SCOPE READY 1 ([0-9A-F]{8}) 78125 ([1-9][0-9]{0,3}) 2343750$/.exec(lines[0]);
  if (
    !header ||
    Number(header[2]) >= 4095 ||
    lines.at(-1) !== 'SCOPE END 1 ' + header[1] ||
    (lines.length !== 3 && lines.length !== count + 3)
  )
    throw new Error('Missing or inconsistent SCOPE capture, duration or session.');
  const threshold = Number(header[2]);
  const raw: number[] = [],
    mv: number[] = [];
  const calibration = new Map<number, number>();
  function point(code: number, value: number) {
    if (
      Math.max(code, value) > 4095 ||
      code >= threshold !== value >= 800 ||
      (calibration.has(code) && calibration.get(code) !== value)
    )
      throw new Error('Inconsistent scope ADC values or trigger level.');
    calibration.set(code, value);
    raw.push(code);
    mv.push(value);
  }
  const record = (trigger: number | null, sampled: number): Scope => ({
    trigger,
    sampled,
    raw,
    mv,
    peakMv:
      Math.max(...raw) === 4095 || Math.max(...mv) >= calibrationLimitMv ? null : Math.max(...mv),
    frames: trigger === null ? [] : candidates(mv),
  });
  if (lines.length === 3) {
    const quiet = /^SCOPE QUIET 1 ([0-9A-F]{8}) 2343750 (0|[1-9]\d{0,3}) (0|[1-9]\d{0,3})$/.exec(
      lines[1],
    );
    if (!quiet || quiet[1] !== header[1]) throw new Error('Missing matching SCOPE timeout record.');
    point(Number(quiet[2]), Number(quiet[3]));
    return record(null, waiting);
  }
  const window = /^SCOPE WINDOW 1 ([0-9A-F]{8}) ([1-9]\d{0,6}) ([1-9]\d{0,6}) 2048$/.exec(lines[1]);
  if (!window || window[1] !== header[1])
    throw new Error('Expected a matching SCOPE window record.');
  const trigger = Number(window[2]),
    sampled = Number(window[3]);
  if (trigger < pre || trigger > waiting - 2 || sampled !== trigger + count - pre)
    throw new Error('Impossible trigger or window length.');
  for (let i = 0; i < count; i++) {
    const row = /^SCOPE S (0|[1-9]\d{0,3}) (0|[1-9]\d{0,3}) (0|[1-9]\d{0,3})$/.exec(lines[i + 2]);
    if (!row || Number(row[1]) !== i)
      throw new Error('Missing, reordered or invalid scope sample.');
    point(Number(row[2]), Number(row[3]));
  }
  if (Math.min(raw[pre], raw[pre + 1]) < threshold) throw new Error('Missing trigger pair.');
  for (let i = Math.max(0, pre * 2 - trigger); i < pre; i++) {
    if (Math.min(raw[i], raw[i + 1]) >= threshold)
      throw new Error('Earlier trigger in recorded history.');
  }
  return record(trigger, sampled);
}

export const scopeSamples = {
  reply: 'Reply candidate',
  noise: 'Single spike in data',
  quiet: 'No trigger',
  high: 'Started high',
};

// A normalized synthetic sample window for exercising the offline reviewer.
// Deliberately no transmitter, device or clock access.
export function scopeExample(mode: keyof typeof scopeSamples) {
  const header = 'SCOPE READY 1 B00C0001 78125 800 2343750\n';
  const end = 'SCOPE END 1 B00C0001\n';
  if (mode === 'quiet') return header + 'SCOPE QUIET 1 B00C0001 2343750 212 212\n' + end;
  const points = Array(pre).fill(21);
  const extend = (n: number, value: number) => {
    for (let i = 0; i < n; i++) points.push(value);
  };
  extend(15, 2048);
  for (const b of [0x48, 0x6b, 0x10, 0x41, 0x00, 0x08, 0x10, 0x80, 0, 0xbb]) {
    for (let bit = 7; bit >= 0; bit--) {
      const high = bit % 2 === 0;
      extend(high === Boolean(b & (1 << bit)) ? 5 : 10, high ? 2048 : 21);
    }
  }
  extend(count - points.length, 21);
  if (mode === 'noise') points[145] = 2048;
  if (mode === 'high') points.fill(1995);
  return (
    header +
    'SCOPE WINDOW 1 B00C0001 128 2048 2048\n' +
    points.map((v, i) => 'SCOPE S ' + i + ' ' + v + ' ' + v + '\n').join('') +
    end
  );
}
