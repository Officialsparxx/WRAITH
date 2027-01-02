import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pairLinkFiles, parseLinkCapture } from '../src/diagnostics/linkCaptureLog.ts';

const stem = 'listen-20270101-120000-000001';
const meta = '# rev-c\t2027-01-01T12:00:00-06:00\t' + 'a'.repeat(64) + '\trest_mV=0\r\n';
const health = meta + 'esp_seconds\tedges\thigh_ms\tdropped_total\r\n';
const frames = 'milliseconds\tbytes\tresult\r\n';
const quiet = '29\t0\t0\t0\r\n30\t0\t0\t0\r\n31\t0\t0\t0\r\n';
const stopped = '# stopped\tframes=0\tinvalid_serial=0\tmissing_ticks=0\r\n';

test('only matching Rev C file pairs are accepted, in either order', () => {
  const pair = { health: stem + '.health.tsv', frames: stem + '.txt' };
  assert.deepEqual(pairLinkFiles([pair.frames, pair.health]), pair);
  assert.deepEqual(pairLinkFiles([pair.health, pair.frames]), pair);
  assert.throws(() => pairLinkFiles([pair.health, 'listen-20270101-120001-000001.txt']));
  assert.throws(() => pairLinkFiles([pair.health, pair.frames, pair.frames]));
});

test('a delayed start and quiet heartbeats cannot prove plug state', () => {
  const s = parseLinkCapture(health + quiet + stopped, frames);
  assert.equal(s.status, 'stopped');
  assert.equal(s.ticks, 3);
  assert.equal(s.lastTick, 31);
  assert.equal(s.missingTicks, 0);
  assert.equal(s.frames, 0);
  assert.match(s.warnings.join(' '), /cannot confirm/);
  assert.doesNotMatch(s.warnings.join(' '), /listens only/);
});

test('the pinned listener never requests data, even if another source sends a frame', () => {
  const digest = 'd3724b7aecb99e5c82b4df19abf2649bbc66820d2411aaf99c0c6d5a71f7cfec';
  const revC = health.replace('a'.repeat(64), digest).replace('rest_mV=0', 'rest_mV=14');
  const flat = parseLinkCapture(revC + quiet + stopped, frames);
  assert.equal(flat.restMv, 14);
  assert.match(flat.warnings.join(' '), /sends no diagnostic requests/);
  assert.match(flat.warnings.join(' '), /No GPIO10 transitions/);
  const traffic = parseLinkCapture(
    revC + '1\t82\t3\t0\n' + stopped.replace('frames=0', 'frames=1'),
    frames + '101\t48 6B 10 41 00 08 10 80 00 BB\tgood\n',
  );
  assert.equal(traffic.good, 1);
  assert.match(traffic.warnings.join(' '), /sends no diagnostic requests/);
  assert.doesNotMatch(traffic.warnings.join(' '), /No GPIO10 transitions/);
});

test('no heartbeat is different from a measured quiet input', () => {
  const empty = parseLinkCapture(health, frames);
  assert.match(empty.warnings.join(' '), /Input activity is unknown/);
  assert.doesNotMatch(empty.warnings.join(' '), /quiet input/);
});

test('frame bytes remain private and gaps, serial errors and cumulative drops stay distinct', () => {
  const s = parseLinkCapture(
    health +
      quiet +
      '33\t5\t4\t2\n34\t8\t3\t2\n' +
      '# interrupted\tframes=2\tinvalid_serial=3\tmissing_ticks=1\n',
    frames + '32200\tAB CD EF 00\tgood\n32201\t02 03\tcrc\n',
  );
  assert.equal(s.status, 'interrupted');
  assert.equal(s.drops, 2);
  assert.equal(s.invalidSerial, 3);
  assert.equal(s.missingTicks, 1);
  assert.equal(s.edges, 13);
  assert.equal(s.highMs, 7);
  assert.equal(s.frames, 2);
  assert.equal(s.good, 1);
  assert.doesNotMatch(JSON.stringify(s), /AB CD/);
});

test('a snapshot without a closing record is never called live or complete', () => {
  const s = parseLinkCapture(health + quiet + '32\t1\t0\t0\n', frames);
  assert.equal(s.status, 'unconfirmed');
  assert.equal(s.invalidSerial, null);
  assert.match(s.warnings.join(' '), /activity/);
});

test('reject inconsistent, truncated and malformed data', () => {
  for (const row of ['32\t1\t0', '30\t0\t0\t0', '32\t0\t1001\t0', '32\t-1\t0\t0']) {
    assert.throws(() => parseLinkCapture(health + quiet + row, frames));
  }
  assert.throws(() => parseLinkCapture(health + quiet + stopped, frames + '123\t11\tgood\n'));
  assert.throws(() => parseLinkCapture(health + quiet, frames + '123\tZ9\tgood\n'));
  assert.throws(() => parseLinkCapture(health + quiet + '32\t0\t0\t1\n33\t0\t0\t0', frames));
});
