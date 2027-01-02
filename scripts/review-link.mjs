// Read the latest WRAITH-Link recording. The listener remains the sole owner of its port.
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  MAX_LINK_BYTES,
  pairLinkFiles,
  parseLinkCapture,
} from '../src/diagnostics/linkCaptureLog.ts';

const { values, positionals } = parseArgs({
  options: { watch: { type: 'boolean' } },
  allowPositionals: true,
});
if (positionals.length !== 1) {
  console.error('Usage: node scripts/review-link.mjs [--watch] <listener logs directory>');
  process.exit(2);
}
const folder = resolve(positionals[0]);

function read(name) {
  const path = join(folder, name);
  const info = lstatSync(path);
  if (!info.isFile() || info.size > MAX_LINK_BYTES) throw new Error('Expected a log up to 8 MiB.');
  return readFileSync(path, 'utf8');
}

// Modification times on Windows can lag until a writer closes its file.
// Only a newly observed heartbeat in the same recording shows progress.
let observation;
function progress(name, s) {
  if (s.status !== 'unconfirmed') return s.status;
  const now = performance.now();
  if (name !== observation?.name) {
    observation = { name, tick: s.lastTick, at: now, advanced: false };
  } else if (s.lastTick !== observation.tick) {
    observation.advanced = s.lastTick > (observation.tick ?? 0);
    observation.tick = s.lastTick;
    observation.at = now;
  }
  if (now - observation.at > 5000) return 'no new heartbeat for 5 seconds';
  return observation.advanced ? 'heartbeat advanced' : 'open or incomplete';
}

function latest() {
  const names = readdirSync(folder);
  const health = names
    .filter((n) => /^listen-\d{8}-\d{6}-\d{6}\.health\.tsv$/.test(n))
    .sort()
    .at(-1);
  if (!health) throw new Error('No Rev C health log found.');
  const pair = pairLinkFiles([health, health.replace(/\.health\.tsv$/, '.txt')]);
  if (!names.includes(pair.frames)) throw new Error('Waiting for the matching frame file.');
  const s = parseLinkCapture(read(pair.health), read(pair.frames));
  const state = progress(health, s);
  return [
    [s.startedAt, state, s.restMv + ' mV at startup'].join(' | '),
    [
      s.ticks + ' heartbeats',
      s.missingTicks + ' missing',
      s.drops + ' drops',
      (s.invalidSerial ?? 'unknown') + ' invalid serial records',
    ].join(' | '),
    [
      s.edges + ' edges',
      s.highMs + ' high samples at 1 ms intervals',
      s.frames + ' frames',
      s.good + ' marked good',
    ].join(' | '),
    ...s.warnings,
  ].join('\n');
}

let previous;
do {
  let message;
  try {
    message = latest();
  } catch (error) {
    message = error.code ? 'Unable to read the log pair (' + error.code + ').' : error.message;
    if (!values.watch) process.exitCode = 1;
  }
  if (message !== previous) console.log(message);
  previous = message;
  if (values.watch) await delay(1000);
} while (values.watch);
