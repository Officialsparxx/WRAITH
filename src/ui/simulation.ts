import type { CalibrationMap } from '../domain';
import type { Cell } from '../editor/tableOps';

/** One generated sample. These are demonstration signals, never vehicle measurements. */
export interface Sample {
  time: number;
  rpm: number;
  map: number;
  throttle: number;
  load: number;
  coolant: number;
}

export type Channel = keyof Omit<Sample, 'time'>;

export interface ChannelSpec {
  field: Channel;
  label: string;
  unit: string;
  min: number;
  max: number;
  decimals: number;
  color: string;
}

export const CHANNELS: readonly ChannelSpec[] = [
  {
    field: 'rpm',
    label: 'Engine speed',
    unit: 'rpm',
    min: 500,
    max: 4000,
    decimals: 0,
    color: '#a48bff',
  },
  {
    field: 'map',
    label: 'Manifold pressure',
    unit: 'kPa',
    min: 15,
    max: 100,
    decimals: 0,
    color: '#6fe4ff',
  },
  {
    field: 'throttle',
    label: 'Throttle position',
    unit: '%',
    min: 0,
    max: 100,
    decimals: 0,
    color: '#ff5fd2',
  },
  {
    field: 'load',
    label: 'Calculated load',
    unit: '%',
    min: 0,
    max: 100,
    decimals: 0,
    color: '#c9a7ff',
  },
  {
    field: 'coolant',
    label: 'Coolant temperature',
    unit: '°C',
    min: 70,
    max: 105,
    decimals: 1,
    color: '#ffb950',
  },
];

export const SAMPLE_INTERVAL = 0.5;
export const SAMPLE_WINDOW = 120;

export function makeSample(time: number): Sample {
  const throttle = Math.round(27 + 19 * Math.sin(time * 0.28 + 0.4));
  return {
    time,
    rpm: Math.round(2150 + 900 * Math.sin(time * 0.28) + 290 * Math.sin(time * 0.67)),
    map: Math.round(22 + throttle * 1.35 + 4 * Math.sin(time * 0.9)),
    throttle,
    load: Math.round(51 + 20 * Math.sin(time * 0.28 + 0.7)),
    coolant: Math.round((89 + 1.8 * Math.sin(time * 0.06)) * 10) / 10,
  };
}

export function initialSamples(): Sample[] {
  return Array.from({ length: 61 }, (_, i) => makeSample(i * SAMPLE_INTERVAL));
}

export function samplesToCsv(samples: readonly Sample[]): string {
  return [
    '# WRAITH simulated demonstration log. Generated signals, not vehicle measurements.',
    'time_seconds,rpm,manifold_kpa,throttle_percent,load_percent,coolant_c',
    ...samples.map((s) => `${s.time},${s.rpm},${s.map},${s.throttle},${s.load},${s.coolant}`),
  ].join('\n');
}

/** Whether a table is indexed by the simulated engine speed and manifold pressure. */
export function traceable(map: CalibrationMap): boolean {
  return (
    map.xAxis.unit.trim().toLowerCase() === 'rpm' && map.yAxis.unit.trim().toLowerCase() === 'kpa'
  );
}

function nearest(values: number[], value: number): number {
  let best = 0;
  for (let i = 1; i < values.length; i++)
    if (Math.abs(values[i] - value) < Math.abs(values[best] - value)) best = i;
  return best;
}

export function sampleCell(map: CalibrationMap, sample: Sample): Cell {
  return { row: nearest(map.yAxis.values, sample.map), col: nearest(map.xAxis.values, sample.rpm) };
}

/** Count how many samples landed nearest each cell, like a logger's cell-hit coverage. */
export function coverage(map: CalibrationMap, samples: readonly Sample[]): number[][] {
  const hits = map.values.map((row) => row.map(() => 0));
  for (const sample of samples) {
    const { row, col } = sampleCell(map, sample);
    hits[row][col] += 1;
  }
  return hits;
}
