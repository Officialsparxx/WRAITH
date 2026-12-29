import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Browser preview has no native bridge. Rebuild its offline examples from
// actual Rust results and fail CI if those checked-in examples drift.
const executable = resolve(
  process.env.WRAITH_BIN_DIR ?? 'target/debug',
  process.platform === 'win32' ? 'wraith.exe' : 'wraith',
);
function call(command, args = {}, exit = 0) {
  const child = spawnSync(executable, ['request'], {
    input: JSON.stringify({ protocolVersion: 1, id: 'offline', command, args }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  if (child.error) throw child.error;
  const reply = JSON.parse(child.stdout);
  assert.equal(child.status, exit, child.stderr || JSON.stringify(reply.error));
  return reply;
}
const catalog = call('obd.catalog').result;
const plan = call('firmware.read_plan', { target: 'buick-riviera-1997-l67' }).result;
const status = {};
for (const scenario of ['vpw-codes', 'vpw-zero', 'vpw-missing', 'can']) {
  const result = call('obd.replay_status', { scenario }).result;
  assert.equal(result.provenance, 'scripted-replay');
  assert.equal(result.codesCleared, false);
  const checked = call('obd.review_status', { text: JSON.stringify(result) }).result;
  assert.equal(checked.codeStatus, result.codeStatus);
  assert(!('connection' in checked));
  status[scenario] = result;
}
const ids = {};
for (const scenario of ['vpw-id', 'vpw-unadvertised', 'vpw-silent', 'vpw-truncated']) {
  const incomplete = scenario === 'vpw-truncated';
  const reply = call('obd.replay_ids', { scenario }, incomplete ? 1 : 0);
  if (incomplete) {
    assert.equal(reply.error.details.adapterCommand, '0904');
    ids[scenario] = { error: reply.error };
  } else {
    assert.equal(reply.result.provenance, 'scripted-replay');
    assert.equal(reply.result.controllerIdentified, false);
    ids[scenario] = { result: reply.result };
  }
}
const examples = {};
const failures = {
  'adapter-silent': 'ATZ',
  'vpw-rejected': 'ATTP2',
  'vpw-no-ecu': '0100',
  'vpw-bus-busy': '0100',
};
for (const scenario of [
  'vpw',
  'vpw-key-on',
  'vpw-missing',
  'vpw-corrupt',
  'vpw-reset',
  'vpw-multiple',
  'can',
  ...Object.keys(failures),
]) {
  for (const ecuSource of scenario === 'vpw-multiple' ? [undefined, '10', '18'] : [undefined]) {
    const key = ecuSource ? scenario + '-' + ecuSource : scenario;
    const ambiguous = scenario === 'vpw-multiple' && !ecuSource;
    const reply = call(
      'obd.replay',
      { scenario, ecuSource },
      ambiguous || failures[scenario] || ['vpw-corrupt', 'vpw-reset'].includes(scenario) ? 1 : 0,
    );
    if (failures[scenario]) {
      assert.equal(reply.error.details.adapterCommand, failures[scenario]);
      if (scenario === 'vpw-bus-busy') assert.equal(reply.error.details.adapterAlert, 'bus_busy');
      if (scenario === 'vpw-rejected')
        assert.equal(reply.error.details.adapterAlert, 'unrecognized_command');
      examples[key] = { error: reply.error };
    } else if (ambiguous) {
      assert.equal(reply.error.code, 'ambiguous_ecu');
      examples[key] = { error: reply.error };
    } else {
      assert.equal(reply.result.header.provenance, 'scripted-replay');
      const report = call('obd.review', { text: JSON.stringify(reply.result) }).result;
      if (scenario === 'vpw-reset') {
        assert.equal(reply.result.summary.issue.adapterAlert, 'low_voltage_reset');
        assert.equal(report.adapterAlert, 'low_voltage_reset');
        assert.equal(report.validObservations, 4);
      }
      assert.equal(report.tuningValidated, false);
      examples[key] = { log: reply.result, report };
    }
  }
}
// Original non-vehicle file with a short header, signed cells, and two bytes
// of row padding. Exercise byte order, scaling and file offsets together.
const width = 12;
const height = 9;
const stride = width * 2 + 2;
const bytes = Buffer.alloc(8 + stride * height, 0xa5);
bytes.write('WRAITH01');
for (let row = 0; row < height; row++) {
  for (let col = 0; col < width; col++) {
    const raw = 380 - 10 * (col - 7) ** 2 - 12 * (row - 5) ** 2 + 3 * row * col;
    bytes.writeInt16LE(raw, 8 + row * stride + col * 2);
  }
}
const definition = {
  schemaVersion: 1,
  artifactType: 'wraith-table-definition',
  source: 'synthetic-fixture',
  reference: 'WRAITH original fixture · scripts/sync-diagnostics.mjs',
  imageSizeBytes: bytes.length,
  imageSha256: createHash('sha256').update(bytes).digest('hex'),
  id: 'fixture-surface',
  name: 'Synthetic airflow surface',
  category: 'airflow',
  description:
    'Generated values for reviewing the decoder and chart. No vehicle measurements or tuning recommendations.',
  unit: 'index',
  min: 0,
  max: 150,
  xAxis: {
    name: 'Speed',
    unit: 'rpm',
    values: Array.from({ length: width }, (_, i) => 500 + i * 500),
  },
  yAxis: {
    name: 'Pressure',
    unit: 'kPa',
    values: Array.from({ length: height }, (_, i) => 20 + i * 10),
  },
  fileOffset: 8,
  rowStrideBytes: stride,
  format: 'i16le',
  scale: 0.125,
  offset: 60,
};
const args = { definition, bytes: [...bytes] };
const preview = call('firmware.decode', args).result;
assert.equal(preview.map.values[0][0], 8.75);
assert.equal(preview.writeSupported, false);
const mismatch = call('firmware.decode', { ...args, bytes: [0, ...args.bytes.slice(1)] }, 1);
assert.equal(mismatch.error.code, 'image_mismatch');
const table = { args, preview };
for (const [filename, value] of [
  ['catalog', catalog],
  ['read-plan', plan],
  ['examples', examples],
  ['table', table],
  ['status', status],
  ['ids', ids],
]) {
  const path = resolve('src/diagnostics', filename + '.json');
  if (process.argv.includes('--check'))
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), value);
  else writeFileSync(path, JSON.stringify(value) + '\n');
}
console.log('Diagnostic catalog, read plan, offline rehearsals and table fixture agree with Rust.');
