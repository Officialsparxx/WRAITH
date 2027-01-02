// Matches the isolated Rev C PULSE v1 report, not a vehicle capture.
// The sample interval is the configured interval, not measured timing.
export const PULSE_BYTES = 32768;
export const stepUs = 12.8;
export const localDecisionMv = 1620;
export const calibrationLimitMv = 2900;
export interface Pulse {
  raw: number[];
  mv: number[];
  preMv: number;
  peakMv: number | null;
  tailMv: number;
  runs: { start: number; length: number }[];
  finding: string;
}

function analyze(raw: number[], mv: number[], preMv: number): Pulse {
  const runs: Pulse['runs'] = [];
  for (let i = 0; i < mv.length; i++) {
    if (mv[i] < localDecisionMv) continue;
    const run = runs.at(-1);
    if (run && run.start + run.length === i) run.length++;
    else runs.push({ start: i, length: 1 });
  }
  const tailMv = Math.max(...mv.slice(128));
  const max = Math.max(...mv);
  const peakMv = Math.max(...raw) === 4095 || max >= calibrationLimitMv ? null : max;
  let finding: string;
  if (tailMv > 150) finding = 'Residual or later activity';
  else if (!runs.length)
    finding = max > 150 ? 'Below the local decision threshold' : 'No local pulse seen';
  else if (runs.length !== 1) finding = 'Multiple crossings or noise';
  else if (runs[0].start < 64 || runs[0].start > 80 || runs[0].length < 13 || runs[0].length > 18)
    finding = 'Unexpected duration or position';
  else finding = 'One local pulse followed by a return to idle';
  return { raw, mv, preMv, peakMv, tailMv, runs, finding };
}

export function parsePulse(text: string) {
  if (text.length > PULSE_BYTES || /[^\x0a\x0d\x20-\x7e]/.test(text))
    throw new Error('Expected an ASCII pulse record up to 32 KiB.');
  const lines = text.replaceAll('\r\n', '\n').replace(/\n$/, '').split('\n');
  const start = /^PULSE READY 1 ([A-F0-9]{8})$/.exec(lines[0]);
  const begin = /^PULSE BEGIN 1 ([A-F0-9]{8}) 78125 384 (0|[1-9][0-9]{0,2})$/.exec(lines[1]);
  if (
    lines.length !== 387 ||
    !start ||
    !begin ||
    begin[1] !== start[1] ||
    Number(begin[2]) > 150 ||
    lines.at(-1) !== 'PULSE END 1 ' + start[1]
  ) {
    throw new Error(
      'Expected a complete, matching PULSE v1 capture with a low baseline and 384 samples.',
    );
  }
  const raw: number[] = [],
    mv: number[] = [];
  const codes = new Map<number, number>();
  const preMv = Number(begin[2]);
  for (let i = 0; i < 384; i++) {
    const point = /^PULSE S (0|[1-9][0-9]{0,2}) (0|[1-9][0-9]{0,3}) (0|[1-9][0-9]{0,3})$/.exec(
      lines[i + 2],
    );
    if (!point || Number(point[1]) !== i) throw new Error('Missing or out-of-order pulse sample.');
    const code = Number(point[2]),
      value = Number(point[3]);
    if (
      Math.max(code, value) > 4095 ||
      (i < 64 && value > preMv) ||
      (codes.has(code) && codes.get(code) !== value)
    ) {
      throw new Error('Inconsistent pulse baseline, ADC code or voltage.');
    }
    codes.set(code, value);
    raw.push(code);
    mv.push(value);
  }
  return analyze(raw, mv, preMv);
}

export const pulseSamples = {
  normal: 'Local pulse',
  weak: 'Weak pulse',
  clipped: 'Overrange',
  residual: 'Later activity',
};
export function samplePulse(mode: keyof typeof pulseSamples) {
  const mv = Array.from({ length: 384 }, (_, i) => {
    if (i === 66 || i === 82) return 1100;
    if (i > 66 && i < 82)
      return (mode === 'weak' ? 1350 : mode === 'clipped' ? 2950 : 2660) + (i % 7) * 8;
    if (mode === 'residual' && i >= 195 && i < 207) return 2010;
    return 15 + (i % 9);
  });
  return analyze(
    mv.map((m) => m + 10),
    mv,
    23,
  );
}

export function pulseCsv(pulse: Pick<Pulse, 'raw' | 'mv'>, synthetic: boolean) {
  const lines = ['origin,index,nominal_us,adc_code,gpio10_mv,out_of_range'];
  for (let i = 0; i < pulse.mv.length; i++) {
    const clipped = pulse.raw[i] === 4095 || pulse.mv[i] >= calibrationLimitMv;
    lines.push(
      [
        synthetic ? 'synthetic' : 'import',
        i,
        (i * stepUs).toFixed(1),
        pulse.raw[i],
        clipped ? '' : pulse.mv[i],
        Number(clipped),
      ].join(','),
    );
  }
  return lines.join('\n') + '\n';
}
