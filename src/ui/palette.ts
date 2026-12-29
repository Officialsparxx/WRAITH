/**
 * Sequential heat palette sampled from matplotlib's "plasma" colormap (CC0, by Stéfan van der
 * Walt and Nathaniel Smith). It is perceptually ordered, so equal value steps look like equal
 * color steps, and it stays readable for common color-vision deficiencies.
 */
export const HEAT_STOPS: readonly (readonly [number, number, number])[] = [
  [13, 8, 135],
  [75, 3, 161],
  [125, 3, 168],
  [168, 34, 150],
  [203, 70, 121],
  [229, 107, 93],
  [248, 148, 65],
  [253, 195, 40],
  [240, 249, 33],
];

function clamp01(t: number) {
  return Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
}

/** RGB channels (0–255) for a normalized position along the heat palette. */
export function heatRgb(t: number): [number, number, number] {
  const position = clamp01(t) * (HEAT_STOPS.length - 1);
  const index = Math.min(Math.floor(position), HEAT_STOPS.length - 2);
  const blend = position - index;
  const a = HEAT_STOPS[index];
  const b = HEAT_STOPS[index + 1];
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * blend)) as [number, number, number];
}

export function heatColor(t: number): string {
  const [r, g, b] = heatRgb(t);
  return `rgb(${r} ${g} ${b})`;
}

function luminance([r, g, b]: [number, number, number]) {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Pick whichever text color has the higher WCAG contrast against the heat color. */
export function heatText(t: number): string {
  const l = luminance(heatRgb(t));
  const light = 1.05 / (l + 0.05);
  const dark = (l + 0.05) / (luminance([18, 12, 30]) + 0.05);
  return dark >= light ? '#120c1e' : '#f6f2ff';
}

/** Diverging colors for differences from the baseline: cool for lower, hot for higher. */
export function deltaColor(delta: number, maxAbs: number): string {
  if (!delta || !maxAbs) return 'rgb(36 30 58)';
  const t = clamp01(Math.abs(delta) / maxAbs);
  const base = [36, 30, 58];
  const target = delta > 0 ? [236, 72, 153] : [56, 189, 248];
  const strength = 0.25 + 0.75 * t;
  const [r, g, b] = base.map((v, i) => Math.round(v + (target[i] - v) * strength));
  return `rgb(${r} ${g} ${b})`;
}

/** Normalize a value into the 0–1 heat range for a table's current values. */
export function normalizer(values: readonly (readonly number[])[]) {
  let low = Infinity;
  let high = -Infinity;
  for (const row of values) {
    for (const value of row) {
      if (value < low) low = value;
      if (value > high) high = value;
    }
  }
  const span = high - low;
  return {
    low,
    high,
    at: (value: number) => (span > 0 ? (value - low) / span : 0.5),
  };
}
