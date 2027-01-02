import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { decodeScalar } from '../src/diagnostics/vpw.ts';
import { createDemoProject, parseProject, serializeProject, updateCell } from '../src/domain.ts';

const executable = resolve(
  process.env.WRAITH_BIN_DIR ?? 'target/debug',
  process.platform === 'win32' ? 'wraith.exe' : 'wraith',
);
function request(command, args = {}, expectedError) {
  const child = spawnSync(executable, ['request'], {
    input: JSON.stringify({ protocolVersion: 1, id: 'contract-test', command, args }),
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    timeout: 30000,
  });
  if (child.error) throw child.error;
  const reply = JSON.parse(child.stdout);
  assert.equal(reply.protocolVersion, 1);
  assert.equal(reply.id, 'contract-test');
  assert.equal(reply.ok, !expectedError);
  assert.equal(child.status, expectedError ? 1 : 0);
  if (expectedError) {
    assert.equal(reply.error.code, expectedError);
    assert.equal(reply.result, undefined);
  }
  return reply.result;
}

const browserProject = createDemoProject();
const demo = request('project.create_demo');
assert.deepEqual(demo.project, browserProject, 'Rust and browser synthetic fixtures must agree.');
assert.deepEqual(parseProject(serializeProject(demo.project)), browserProject);
const validation = request('project.validate', { project: browserProject });
assert.equal(validation.cellCount, 384);
assert.equal(validation.projectSha256, demo.projectSha256);

const edit = {
  project: browserProject,
  mapId: 've-primary',
  row: 2,
  col: 3,
  value: 51.248178375505404,
  expectedProjectSha256: demo.projectSha256,
};
const edited = request('map.edit', edit);
assert.deepEqual(
  edited.project,
  updateCell(browserProject, edit.mapId, edit.row, edit.col, edit.value),
);
assert.equal(edited.originalProjectSha256, demo.projectSha256);
assert.equal(edited.vehicleWritten, false);
request('map.edit', { ...edit, expectedProjectSha256: '0'.repeat(64) }, 'conflict');
request('map.edit', { ...edit, value: 200 }, 'invalid_cell');
const changes = [
  { row: 0, col: 0, value: 44.75 },
  { row: 1, col: 1, value: 52.125 },
];
const patched = request('map.patch', {
  project: browserProject,
  mapId: 've-primary',
  changes,
  expectedProjectSha256: demo.projectSha256,
});
const expectedPatch = changes.reduce(
  (p, c) => updateCell(p, 've-primary', c.row, c.col, c.value),
  browserProject,
);
assert.deepEqual(patched.project, expectedPatch);
assert.equal(patched.vehicleWritten, false);
request(
  'map.patch',
  {
    project: browserProject,
    mapId: 've-primary',
    changes: [...changes, { row: 2, col: 2, value: 500 }],
  },
  'invalid_cell',
);
for (const result of [edited, patched]) {
  const text = JSON.stringify(result.proposal);
  assert.deepEqual(
    request('map.review_proposal', { project: browserProject, text }),
    result.proposal,
  );
  request('map.review_proposal', { project: result.project, text }, 'conflict');
  request(
    'map.review_proposal',
    { project: browserProject, text: JSON.stringify({ ...result.proposal, applied: true }) },
    'invalid_proposal',
  );
  request(
    'map.review_proposal',
    { project: browserProject, text: text.replace('{', '{"mapId":"ve-primary",') },
    'invalid_proposal',
  );
}
request('ecu.flash', {}, 'unknown_command');

const capabilities = request('capabilities');
assert.equal(capabilities.hardware.ecuWrite, false);
assert.equal(capabilities.hardware.ecuRead, false);
const image = request('firmware.inspect', { name: 'fixture.bin', bytes: [97, 98, 99] });
assert.equal(image.sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
assert.equal(image.identification, 'unidentified');
const diff = request('firmware.compare', { baselineHex: '00010203FF', candidateHex: '00020203' });
assert.equal(diff.missingTailBytes, 1);
assert.equal(diff.lastDifference, 4);
assert.equal(diff.changedBytes, 1);
assert.deepEqual(diff.ranges, [{ fileOffset: 1, endOffsetExclusive: 2 }]);
assert.equal(diff.writeSupported, false);
request('firmware.compare', { baselineHex: '00010203FF', candidateHex: '0x23' }, 'invalid_args');
// Pass every browser-computed reading through Rust's independent raw-payload
// review. These are generated examples, distinct from supported hardware.
const channels = request('obd.catalog').filter((item) => item.unit !== 'bitmap');
assert.equal(channels.length, 75);
const template = request('obd.replay', {
  scenario: 'vpw',
  config: { pids: [12], cycles: 1, intervalMs: 1000, maxDurationMs: 60000 },
});
const patterns = [
  [0, 0, 0, 0],
  [255, 255, 255, 255],
  [128, 0, 63, 255],
  [17, 129, 233, 0],
];
for (let start = 0; start < channels.length; start += 12) {
  const group = channels.slice(start, start + 12);
  const { header, summary } = structuredClone(template);
  header.activePids = group.map((item) => item.pid);
  header.config.pids = header.activePids;
  header.config.cycles = patterns.length;
  header.connection.supportedPids = Array.from({ length: 96 }, (_, i) => i + 1);
  header.connection.rawSupportPayloads = [0, 32, 64].map((base) => [65, base, 255, 255, 255, 255]);
  const observations = patterns.flatMap((pattern, index) =>
    group.map(({ pid, name, unit, dataBytes }, i) => {
      const raw = pattern.slice(0, dataBytes);
      const reading = decodeScalar(pid, raw);
      assert.equal(reading.name, name);
      assert.equal(reading.unit, unit);
      const seq = index * group.length + i + 1;
      const elapsedMs = seq * 150;
      const receivedAtUnixMs = header.startedAtUnixMs + elapsedMs;
      return {
        ...template.observations[0],
        seq,
        cycle: index + 1,
        pid,
        name,
        unit,
        elapsedMs,
        pollDurationMs: 125,
        responseLatencyMs: 25,
        receivedAtUnixMs,
        requestedAtUnixMs: receivedAtUnixMs - 125,
        rawPayload: [65, pid, ...raw],
        value: reading.value,
      };
    }),
  );
  summary.completedCycles = patterns.length;
  summary.observations = observations.length;
  summary.elapsedMs = observations.at(-1).elapsedMs;
  summary.endedAtUnixMs = observations.at(-1).receivedAtUnixMs;
  const result = request('obd.review', { text: JSON.stringify({ header, observations, summary }) });
  assert.equal(result.validObservations, observations.length);
  assert.equal(result.channels.length, group.length);
}
console.log(
  'PASS all 75 measurement channels verified across Rust and TypeScript with 300 synthetic readings.',
);
const maxLog = request('obd.replay', {
  scenario: 'can',
  config: {
    pids: [4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17, 66],
    cycles: 600,
    intervalMs: 100,
    maxDurationMs: 3600000,
  },
});
assert.equal(maxLog.observations.length, 7200);
const review = request('obd.review', { text: JSON.stringify(maxLog) });
assert.equal(review.validObservations, 7200);
assert.equal(review.channels.length, 12);
assert.equal(review.coverage.pairs, 600);
assert.equal(
  review.coverage.occupied.reduce((sum, bin) => sum + bin.count, 0),
  600,
);
assert(review.coverage.minSeparationMs > 0);
assert.equal(review.complete, true);
assert.equal(review.identityVerified, false);
assert.equal(review.tuningValidated, false);
maxLog.observations.at(-1).value = 0;
request('obd.review', { text: JSON.stringify(maxLog) }, 'invalid_log');
console.log(
  'Passed cross-runtime checks for fixtures, edits, proposals, capabilities, binary inspection and 7200-observation replay with tamper detection.',
);
