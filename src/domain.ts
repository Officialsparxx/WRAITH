/** The v1 format is an offline teaching format, never a vehicle calibration. */
export interface Axis {
  name: string;
  unit: string;
  values: number[];
}
export interface CalibrationMap {
  id: string;
  name: string;
  category: 'fuel' | 'ignition' | 'airflow';
  description: string;
  unit: string;
  xAxis: Axis;
  yAxis: Axis;
  values: number[][];
  min: number;
  max: number;
}
export interface Project {
  schemaVersion: 1;
  name: string;
  vehicle: { year: number; make: string; model: string; engine: string };
  provenance: 'synthetic-demo';
  maps: CalibrationMap[];
}

export const MAX_PROJECT_BYTES = 2 * 1024 * 1024;
export const MAX_FIRMWARE_BYTES = 4 * 1024 * 1024;

function record(value: unknown, path: string, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${path} must be an object.`);
  if (Object.keys(value).some((k) => !allowed.includes(k)))
    throw new Error(path + ' contains unsupported fields.');
  return value as Record<string, unknown>;
}
function string(value: unknown, path: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Error(`${path} must contain 1–${max} characters.`);
  // serde accepts Unicode scalar values; reject lone JS UTF-16 surrogates too.
  if (
    [...value].some((char) => {
      const cp = char.codePointAt(0)!;
      return cp >= 0xd800 && cp <= 0xdfff;
    })
  )
    throw new Error(`${path} contains invalid Unicode.`);
  return value;
}
function finite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new Error(`${path} must be a finite number.`);
  return value;
}
function axis(value: unknown, path: string): Axis {
  const a = record(value, path, ['name', 'unit', 'values']);
  if (!Array.isArray(a.values) || a.values.length < 2 || a.values.length > 64)
    throw new Error(`${path} needs 2–64 breakpoints.`);
  const values = a.values.map((v, i) => finite(v, `${path}[${i}]`));
  if (values.some((v, i) => i > 0 && v <= values[i - 1]))
    throw new Error(`${path} breakpoints must be strictly increasing.`);
  return { name: string(a.name, `${path}.name`), unit: string(a.unit, `${path}.unit`), values };
}

/** Reconstruct the validated shape so unknown keys never reach the native core. */
export function validateProject(value: unknown): Project {
  const p = record(value, 'Project', ['schemaVersion', 'name', 'vehicle', 'provenance', 'maps']);
  if (p.schemaVersion !== 1) throw new Error('Only project schema version 1 is supported.');
  if (p.provenance !== 'synthetic-demo')
    throw new Error('This build accepts synthetic demonstration projects only.');
  const vehicle = record(p.vehicle, 'Vehicle', ['year', 'make', 'model', 'engine']);
  const year = finite(vehicle.year, 'Vehicle year');
  if (!Number.isInteger(year) || year < 1886 || year > 2100)
    throw new Error('Vehicle year is invalid.');
  if (!Array.isArray(p.maps) || p.maps.length < 1 || p.maps.length > 32)
    throw new Error('A project needs 1–32 maps.');
  const ids = new Set<string>();
  const maps = p.maps.map((value, index): CalibrationMap => {
    const path = `Map ${index + 1}`;
    const m = record(value, path, [
      'id',
      'name',
      'category',
      'description',
      'unit',
      'xAxis',
      'yAxis',
      'values',
      'min',
      'max',
    ]);
    const id = string(m.id, `${path} ID`);
    if (ids.has(id)) throw new Error(`Duplicate map ID: ${id}`);
    ids.add(id);
    if (m.category !== 'fuel' && m.category !== 'ignition' && m.category !== 'airflow')
      throw new Error(`${path} has an unsupported category.`);
    const xAxis = axis(m.xAxis, `${path} X axis`);
    const yAxis = axis(m.yAxis, `${path} Y axis`);
    const min = finite(m.min, `${path} minimum`);
    const max = finite(m.max, `${path} maximum`);
    // Keep WebGL coordinates and controls numerically well-conditioned.
    if (min >= max || Math.abs(min) > 1e6 || Math.abs(max) > 1e6)
      throw new Error(`${path} requires valid limits within ±1,000,000.`);
    if ([...xAxis.values, ...yAxis.values].some((v) => Math.abs(v) > 1e9))
      throw new Error(`${path} axis limits exceed ±1,000,000,000.`);
    if (!Array.isArray(m.values) || m.values.length !== yAxis.values.length)
      throw new Error(`${path} row count must match its Y axis.`);
    const values = m.values.map((row, r) => {
      if (!Array.isArray(row) || row.length !== xAxis.values.length)
        throw new Error(`${path} row ${r + 1} must match its X axis.`);
      return row.map((v, c) => {
        const n = finite(v, `${path} cell ${r + 1},${c + 1}`);
        if (n < min || n > max)
          throw new Error(`${path} cell ${r + 1},${c + 1} must be between ${min} and ${max}.`);
        return n;
      });
    });
    return {
      id,
      name: string(m.name, `${path} name`),
      category: m.category,
      description: string(m.description, `${path} description`, 2048),
      unit: string(m.unit, `${path} unit`),
      xAxis,
      yAxis,
      values,
      min,
      max,
    };
  });
  return {
    schemaVersion: 1,
    name: string(p.name, 'Project name'),
    vehicle: {
      year,
      make: string(vehicle.make, 'Make'),
      model: string(vehicle.model, 'Model'),
      engine: string(vehicle.engine, 'Engine'),
    },
    provenance: 'synthetic-demo',
    maps,
  };
}

export function parseProject(text: string): Project {
  if (new TextEncoder().encode(text).length > MAX_PROJECT_BYTES)
    throw new Error('Project exceeds the 2 MiB limit.');
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  return validateProject(data);
}

/** Compact output respects the same byte limit as import, even for large maps. */
export function serializeProject(project: Project): string {
  const text = JSON.stringify(validateProject(project));
  if (new TextEncoder().encode(text).length > MAX_PROJECT_BYTES)
    throw new Error('Project exceeds the 2 MiB limit.');
  return text;
}

export function updateCell(
  project: Project,
  mapId: string,
  row: number,
  col: number,
  value: number,
): Project {
  const map = project.maps.find((m) => m.id === mapId);
  if (!map) throw new Error('Unknown map.');
  if (
    !Number.isInteger(row) ||
    !Number.isInteger(col) ||
    row < 0 ||
    col < 0 ||
    row >= map.values.length ||
    col >= map.xAxis.values.length
  )
    throw new Error('Cell is outside the map.');
  if (!Number.isFinite(value) || value < map.min || value > map.max)
    throw new Error(`Enter a value between ${map.min} and ${map.max} ${map.unit}.`);
  return {
    ...project,
    maps: project.maps.map((m) =>
      m.id === mapId
        ? {
            ...m,
            values: m.values.map((r, ri) =>
              ri === row ? r.map((v, ci) => (ci === col ? value : v)) : r,
            ),
          }
        : m,
    ),
  };
}

export function createDemoProject(): Project {
  const rpm = [600, 1000, 1400, 1800, 2200, 2600, 3000, 3400, 3800, 4200, 4600, 5000];
  const load = [20, 30, 40, 50, 60, 70, 80, 90];
  const make = (
    id: string,
    name: string,
    category: CalibrationMap['category'],
    unit: string,
    min: number,
    max: number,
    fn: (r: number, c: number) => number,
  ): CalibrationMap => ({
    id,
    name,
    category,
    unit,
    min,
    max,
    description:
      'Original synthetic data for exploring the editor. Not read from a vehicle and not suitable for programming an ECU.',
    xAxis: { name: 'Engine speed', unit: 'rpm', values: rpm },
    yAxis: { name: 'Manifold pressure', unit: 'kPa', values: load },
    values: load.map((_, r) =>
      rpm.map((_, c) => {
        const precision = unit === 'λ' ? 1000 : 10;
        return Math.round(fn(r, c) * precision) / precision;
      }),
    ),
  });
  return {
    schemaVersion: 1,
    name: 'Riviera · Exploration',
    vehicle: {
      year: 1997,
      make: 'Buick',
      model: 'Riviera',
      engine: '3.8 L supercharged · expected L67',
    },
    provenance: 'synthetic-demo',
    maps: [
      make(
        've-primary',
        'Volumetric efficiency',
        'fuel',
        '%',
        0,
        150,
        (r, c) => 43 + r * 4.7 + Math.sin((c / 11) * Math.PI) * (13 + r * 1.1) + c * 0.25,
      ),
      make(
        'spark-primary',
        'Ignition advance',
        'ignition',
        '°',
        -10,
        60,
        (r, c) => 18 + c * 1.8 - r * 1.9 + Math.sin((c / 11) * Math.PI) * 5,
      ),
      make(
        'lambda-target',
        'Target lambda',
        'fuel',
        'λ',
        0.65,
        1.3,
        (r, c) => 1 - Math.max(0, r - 3) * 0.025 - Math.max(0, c - 7) * 0.006,
      ),
      make(
        'airflow-model',
        'Airflow model',
        'airflow',
        'g/s',
        0,
        300,
        (r, c) => 4 + (c + 1) * (r + 1) * 2.15,
      ),
    ],
  };
}
