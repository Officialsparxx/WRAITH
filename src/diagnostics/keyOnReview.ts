// Compare a saved passive capture with the companion written by the guided
// Key-On recorder. No serial access. No recorded path is opened or returned.
import { parseScope, spans, type Scope } from './linkScope';
import { calibrationLimitMv, stepUs } from './linkPulse';
export { SCOPE_BYTES } from './linkScope';

export const keyOnName = /^(Riviera-\d{8}-\d{6}-\d{6})\.(scope\.txt|visit\.log)$/;
export const keyOnLogLimit = 16 * 1024;

const recordedTime = /^(\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d{6})?[+-]\d\d:\d\d) (.+)$/;
const stopped = /^Stopped\. No automatic retry\. /;
const openWindow = 'CAPTURING. With key OFF connect now. Then key ON, engine OFF.';
const closing = 'KEY OFF. Remove the vehicle plug now. Keep USB plugged in.';

// The logger timestamps the first line of its multiline summary only.
// Reconstruct it from the actual readings, including any candidate bytes.
// This cross-check cannot authenticate the two files or the operator actions.
function description({ trigger, mv, peakMv, frames }: Scope) {
  const peak = peakMv === null ? 'outside characterized range or clipped' : peakMv + ' mV';
  const lines: string[] = [];
  if (trigger === null) {
    const high = mv[0] >= 800;
    lines.push(
      'No qualifying pair after the 128-sample history filled during 30 s.' +
        (high ? ' Excursions were present during initial history or as isolated samples.' : ''),
      'Maximum sampled GPIO10 indication ' + peak + '.',
    );
  } else {
    lines.push(
      'Local trigger at sample ' + trigger + '. Window peak ' + peak + '.',
      'The first of two readings at or above 800 mV is at index 128 or earlier if already high.',
    );
    for (const t of [800, 1620]) {
      const runs = spans(mv, t);
      lines.push(
        runs.length -
          1 +
          ' crossings at ' +
          t +
          ' mV. Input starts ' +
          (runs[0].high ? 'high.' : 'low.'),
      );
    }
    for (const f of frames) {
      const i = Math.round((f.ms! * 1000) / stepUs);
      lines.push('CRC-consistent candidate at window index ' + i + '  ' + f.hex);
    }
    if (!frames.length)
      lines.push('No unambiguous complete CRC-consistent VPW candidate at 1.62 V.');
  }
  lines.push(
    'Input-only GPIO10 ADC evidence. No plug voltage, source identity or communication verified.',
  );
  return lines;
}

type Review =
  | { status: 'stopped' | 'incomplete' | 'inconsistent' }
  | { status: 'matched'; idleMv: number; hostWindowMs: number };

export function compareKeyOn(name: string, audit: string, scope?: Scope): Review {
  const bad = { status: 'inconsistent' } as const;
  const partial = { status: 'incomplete' } as const;
  const match = keyOnName.exec(name);
  if (!match || match[2] !== 'scope.txt' || audit.length > keyOnLogLimit) return bad;
  if (!audit.endsWith('\n')) return partial;
  const lines = audit.replaceAll('\r\n', '\n').slice(0, -1).split('\n');
  if (lines.length > 64 || /[\x00-\x09\x0B-\x1F\x7F]/.test(lines.join(''))) return bad;
  const last = recordedTime.exec(lines.at(-1)!);
  if (last && stopped.test(last[2])) return { status: 'stopped' };
  if (!scope || !last || !last[2].startsWith('Saved ')) return partial;
  let n = 0;
  let time = -Infinity;
  function event() {
    const pair = recordedTime.exec(lines[n++] ?? '');
    if (!pair) return '';
    const stamp = Date.parse(pair[1]);
    if (!Number.isFinite(stamp) || stamp < time) return '';
    time = stamp;
    return pair[2];
  }
  if (event() !== '1/2  USB only. Leave vehicle unplugged during BOTH loads.') return bad;
  const ready = /^LISTEN READY 1 (0|[1-9]\d{0,2})$/.exec(event());
  if (!ready || Number(ready[1]) > 150) return bad;
  for (let tick = 1; tick <= 3; tick++)
    if (event() !== 'LISTEN TICK ' + tick + ' 0 0 0') return bad;
  if (event() !== '2/2  Keep the vehicle unplugged. Loading the passive scope.') return bad;
  if (event() !== openWindow) return bad;
  const opened = time;
  if (event() !== 'About 28 seconds remaining. Do not start the engine. Wait for KEY OFF.')
    return bad;
  if (scope.trigger !== null && event() !== 'An input event was recorded. Saving samples.')
    return bad;
  if (event() !== closing) return bad;
  const hostWindowMs = time - opened;
  if (event() !== 'USB port released. No vehicle requests.') return bad;
  const [first, ...more] = description(scope);
  if (event() !== first || more.some((expected) => lines[n++] !== expected)) return bad;
  const saved = event();
  if (
    !saved.startsWith('Saved ') ||
    saved.slice(6).split(/[\\/]/).at(-1) !== name ||
    n !== lines.length
  )
    return bad;
  return { status: 'matched', idleMv: Number(ready[1]), hostWindowMs };
}

export function reviewKeyOn(name: string, scopeText?: string, log?: string) {
  const scopeName = keyOnName.exec(name);
  if (!scopeName) throw new Error('Select the original timestamped key-on files.');
  const scope = (() => {
    if (scopeText === undefined) return;
    try {
      return parseScope(scopeText);
    } catch {
      return;
    }
  })();
  const audit =
    log === undefined
      ? ({ status: 'missing-log' } as const)
      : compareKeyOn(scopeName[1] + '.scope.txt', log, scope);
  const outcome = !scope
    ? scopeText === undefined
      ? 'missing-scope'
      : 'invalid-or-partial-scope'
    : scope.trigger === null
      ? scope.mv[0] >= 800
        ? 'timeout-with-excursion'
        : 'timeout'
      : scope.frames.length
        ? 'candidate-frames'
        : 'input-trigger';
  const windowComplete = scope && scope.trigger !== null;
  const raw = scope?.raw ?? [],
    mv = scope?.mv ?? [];
  const warnings = [];
  if (audit.status !== 'matched')
    warnings.push('No complete, agreeing recorder pair. Keep any partial files.');
  if (scope?.peakMv === null)
    warnings.push('Outside the calibrated range or clipped. Peak unavailable.');
  if (scope?.trigger === null)
    warnings.push(
      'Only a maximum is stored on timeout. No waveform or conclusion about bus silence.',
    );
  if (audit.status === 'matched' && scope?.trigger === null && audit.hostWindowMs < 25000)
    warnings.push(
      'The host interval is unusually short for a timeout. Check the clock and whether this was a replay.',
    );
  if (
    audit.status === 'matched' &&
    scope &&
    scope.trigger !== null &&
    scope.trigger * stepUs < 1500000
  )
    warnings.push(
      'Nominal trigger time falls within the initial 1.5 s setup delay. Check timing before inferring a key-on event.',
    );
  if (windowComplete)
    warnings.push(
      'The first input event might have occurred during attachment. Ignition time is unknown.',
    );
  return {
    schemaVersion: 1,
    artifactType: 'wraith-passive-key-on-review',
    hardwareVerified: false,
    agreement: audit.status === 'matched',
    audit,
    outcome,
    evidence: scope
      ? {
          sampled: scope.sampled,
          trigger: scope.trigger,
          savedWaveformSamples: windowComplete ? raw.length : 0,
          peakGpio10Mv: scope.peakMv,
          storedMaximumAdcCode: Math.max(...raw),
          clippedOrOutsideRangeSamples: windowComplete
            ? raw.filter((code, i) => code === 4095 || mv[i] >= calibrationLimitMv).length
            : null,
          thresholds: windowComplete
            ? [800, 1620].map((localMv) => {
                const runs = spans(mv, localMv);
                const active = runs.filter((r) => r.high);
                return {
                  localMv,
                  crossings: runs.length - 1,
                  startsHigh: runs[0].high,
                  endsHigh: runs.at(-1)!.high,
                  samplesAtOrAbove: active.reduce((total, r) => total + r.length, 0),
                  longestRunSamples: Math.max(0, ...active.map((r) => r.length)),
                };
              })
            : null,
          candidates: scope.frames.map(({ ms, ...rest }) => ({
            windowIndex: Math.round((ms! * 1000) / stepUs),
            nominalWindowMs: ms,
            ...rest,
          })),
        }
      : null,
    warnings,
    limits:
      'Unverified files. Host prompt times include saving. Local ADC samples cannot verify plug voltage, a controller, connection or ignition state.',
  } as const;
}
