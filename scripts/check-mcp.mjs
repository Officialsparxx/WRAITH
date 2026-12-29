/** Exercise the shipped Rust stdio server via actual newline-framed JSON-RPC.
 * Deliberately uses only files created by the test, never a serial device. */
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const profile = process.env.WRAITH_BUILD_PROFILE ?? 'debug';
assert(['release', 'debug'].includes(profile));
const cli = resolve(
  process.env.WRAITH_BIN_DIR ?? join('target', profile),
  process.platform === 'win32' ? 'wraith.exe' : 'wraith',
);
const clientInfo = { name: 'wraith-smoke', version: '1.0.0' };
const modern = '2026-07-28';
const legacy = '2025-11-25';

function command(name, args = {}, method = 'request') {
  return execFileSync(cli, [method], {
    input: JSON.stringify({ protocolVersion: 1, id: 'mcp-offline', command: name, args }),
    encoding: 'utf8',
    timeout: 15000,
    windowsHide: true,
  });
}

async function exercise(args, version, check) {
  const child = spawn(cli, ['mcp', ...args], { windowsHide: true });
  const exited = once(child, 'close');
  const timeout = setTimeout(() => child.kill(), 20000);
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity })[
    Symbol.asyncIterator
  ]();
  let id = 0;
  const meta =
    version === modern
      ? {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': modern,
            'io.modelcontextprotocol/clientInfo': clientInfo,
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        }
      : {};
  function send(msg) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  }
  async function request(method, params = {}) {
    send({ id: ++id, method, params: { ...meta, ...params } });
    const { value, done } = await reader.next();
    assert(!done, 'Unexpected end of stdio. ' + stderr);
    const reply = JSON.parse(value);
    assert.equal(reply.jsonrpc, '2.0');
    assert.equal(reply.id, id, JSON.stringify(reply));
    return reply;
  }
  async function call(name, params = {}) {
    const reply = await request('tools/call', { name, arguments: params });
    assert(!reply.error, JSON.stringify(reply.error));
    assert(!reply.result.isError, JSON.stringify(reply.result));
    const data = reply.result.structuredContent;
    assert(data && typeof data === 'object');
    assert.deepEqual(JSON.parse(reply.result.content[0].text), data);
    return data;
  }
  try {
    if (version === modern) {
      const discovery = await request('server/discover');
      assert(discovery.result?.supportedVersions.includes(modern), JSON.stringify(discovery));
      assert.equal(discovery.result._meta['io.modelcontextprotocol/serverInfo'].name, 'wraith');
    } else {
      const info = await request('initialize', {
        protocolVersion: version,
        capabilities: {},
        clientInfo,
      });
      assert.equal(info.result?.protocolVersion, version, JSON.stringify(info));
      assert.equal(info.result.serverInfo.name, 'wraith');
      send({ method: 'notifications/initialized' });
    }
    const list = await request('tools/list');
    assert(list.result?.tools, JSON.stringify(list));
    const tools = list.result.tools;
    for (const tool of tools) {
      assert.equal(tool.annotations.readOnlyHint, true);
      assert.equal(tool.annotations.openWorldHint, false);
      assert.equal(tool.inputSchema.additionalProperties, false);
    }
    const names = tools.map((t) => t.name);
    const status = await call('wraith_status');
    assert.equal(status.deviceAccess, false);
    assert.equal(status.firmwareWrite, false);
    const forbidden = await request('tools/call', { name: 'obd.log', arguments: {} });
    assert(forbidden.error || forbidden.result?.isError);
    await check({ status, names, call, request });
    child.stdin.end();
    const [code] = await exited;
    assert.equal(code, 0, stderr);
    assert.equal(stderr, '');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    clearTimeout(timeout);
    await exited;
  }
}

await exercise(['--demo-log'], legacy, async ({ status, names, call, request }) => {
  assert.equal(names.length, 9);
  assert.equal(status.logProvenance, 'scripted-replay');
  const { report } = await call('wraith_review');
  assert(report.missingObservations > 0);
  assert.equal(report.coverage.pairs, 9);
  assert.equal(report.coverage.cyclesMissingPair, 3);
  assert.equal(report.coverage.pairs + report.coverage.cyclesMissingPair, 12);
  assert(report.coverage.maxSeparationMs > 0);
  assert(!report.tuningValidated);
  assert((await call('wraith_channels')).catalog.length > 3);
  assert.equal((await call('wraith_plan', { mode: 'dyno' })).mode, 'dyno');
  await call('wraith_riviera_requirements');
  const samples = await call('wraith_samples', { pid: 12, offset: 3, limit: 2 });
  assert.equal(samples.samples.length, 2);
  assert.equal(samples.samples[0].cycle, 4);
  for (const key of ['port', 'adapterIdentity', 'requestedAtUnixMs', 'rawPayload']) {
    assert(!JSON.stringify(samples).includes('"' + key + '"'));
  }
  const before = await call('wraith_maps');
  const mapId = before.maps[0].id;
  await call('wraith_map', { mapId });
  const proposal = await call('wraith_preview_patch', {
    mapId,
    expectedProjectSha256: before.projectSha256,
    changes: [{ row: 0, col: 0, value: 70 }],
  });
  assert.equal(proposal.applied, false);
  assert.equal(proposal.artifactType, 'wraith-map-proposal');
  const base = JSON.parse(command('project.create_demo')).result.project;
  assert.deepEqual(
    JSON.parse(command('map.review_proposal', { project: base, text: JSON.stringify(proposal) }))
      .result,
    proposal,
  );
  assert(!('project' in proposal));
  assert.notEqual(proposal.projectSha256, before.projectSha256);
  assert.deepEqual(await call('wraith_maps'), before);
  for (const invalid of [{ limit: 101 }, { path: 'elsewhere' }, { command: 'obd.read' }]) {
    const reply = await request('tools/call', { name: 'wraith_samples', arguments: invalid });
    assert(reply.error || reply.result?.isError);
  }
});
console.log(
  'PASS initialize, nine read-only tools, missing data, bounded samples and immutable proposals',
);

const folder = await mkdtemp(join(tmpdir(), 'wraith-mcp-'));
try {
  const log = join(folder, 'example session.ndjson');
  const project = join(folder, 'synthetic project.json');
  const { project: demo, projectSha256 } = JSON.parse(command('project.create_demo')).result;
  const statusFile = join(folder, 'emissions status.json');
  const originalStatus = JSON.parse(command('obd.replay_status', { scenario: 'vpw-codes' })).result;
  const statusText = JSON.stringify(originalStatus);
  const summary = JSON.parse(command('obd.review_status', { text: statusText })).result;
  await writeFile(statusFile, statusText);
  const discoveryFile = join(folder, 'saved discovery.json');
  const ids = JSON.parse(command('obd.replay_ids', { scenario: 'vpw-id' })).result;
  const record = {
    schemaVersion: 2,
    artifactType: 'wraith-discovery',
    discovery: ids.connection,
    adapter: null,
    calibration: ids,
    emissions: originalStatus,
  };
  const discoveryText = JSON.stringify(record);
  const redacted = JSON.parse(command('obd.review_discovery', { text: discoveryText })).result;
  await writeFile(discoveryFile, discoveryText);
  await exercise(
    ['--discovery', discoveryFile],
    modern,
    async ({ status, names, call, request }) => {
      assert.equal(status.discoveryProvenance, 'scripted-replay');
      assert.equal(status.discoverySelected, true);
      assert.equal(status.emissionsSelected, false);
      assert(!names.includes('wraith_emissions'));
      assert.equal(names.length, 8);
      assert.equal(redacted.calibrationIdCount, 1);
      assert(redacted.supportPayloadsChecked && redacted.availableMeasurementPids.includes(12));
      assert.deepEqual(await call('wraith_discovery'), redacted);
      for (const value of ['ELM327', 'WRAITH-DEMO', 'offline-replay', 'P0133'])
        assert(!JSON.stringify(redacted).includes(value));
      for (const key of [
        'ecuSource',
        'calibrationIds',
        'port',
        'rawResponses',
        'adapterIdentity',
        'rawSupportPayloads',
      ])
        assert(!(key in redacted));
      const rejected = await request('tools/call', {
        name: 'wraith_discovery',
        arguments: { file: discoveryFile },
      });
      assert(rejected.error || rejected.result?.isError);
      record.calibration.rawResponses[2][1][2] = 1;
      await writeFile(discoveryFile, JSON.stringify(record));
      assert.deepEqual(await call('wraith_discovery'), redacted);
    },
  );
  const mismatched = spawnSync(cli, ['mcp', '--discovery', discoveryFile], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
    input: '',
  });
  assert.equal(mismatched.status, 1);
  assert.equal(mismatched.stdout, '');
  assert.match(mismatched.stderr, /Calibration data does not match/);
  console.log('PASS saved discovery, withheld identifiers and rejection of altered ID fragments');
  const recording = command('obd.replay', { scenario: 'can' }, 'stream');
  await writeFile(project, JSON.stringify(demo));
  await writeFile(log, recording);
  await exercise(
    ['--log', log, '--project', project, '--status', statusFile],
    modern,
    async ({ status, names, call, request }) => {
      assert.equal(names.length, 10);
      assert.equal(status.emissionsProvenance, 'scripted-replay');
      originalStatus.confirmedCount = 0;
      await writeFile(statusFile, JSON.stringify(originalStatus));
      assert.deepEqual(await call('wraith_emissions'), summary);
      assert.deepEqual(summary.confirmedCodes, ['P0133', 'P0443']);
      for (const key of [
        'connection',
        'adapterIdentity',
        'rawStatusPayload',
        'rawCodePayloads',
        'startedAtUnixMs',
        'port',
      ]) {
        assert(!JSON.stringify(summary).includes('"' + key + '"'));
      }
      const attack = await request('tools/call', {
        name: 'wraith_emissions',
        arguments: { file: statusFile },
      });
      assert(attack.error || attack.result?.isError);
      assert.equal(status.project, 'selected synthetic project');
      assert.equal((await call('wraith_maps')).projectSha256, projectSha256);
      await writeFile(log, 'truncated after startup');
      assert.equal((await call('wraith_review')).report.complete, true);
    },
  );
  const inconsistent = spawnSync(cli, ['mcp', '--status', statusFile], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
    input: '',
  });
  assert.equal(inconsistent.status, 1);
  assert.equal(inconsistent.stdout, '');
  assert.match(inconsistent.stderr, /Invalid WRAITH emissions status/);
  console.log('PASS independently validated emissions snapshot and privacy checks');
  const invalid = spawnSync(cli, ['mcp', '--log', log], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
    input: '',
  });
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /Invalid diagnostic log/);
  const reset = spawnSync(cli, ['request'], {
    input: JSON.stringify({
      protocolVersion: 1,
      command: 'obd.replay',
      args: { scenario: 'vpw-reset' },
    }),
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true,
  });
  assert.equal(reset.status, 1);
  const failed = JSON.parse(reset.stdout).result;
  failed.summary.issue.message = 'PRIVATE DEVICE TEXT';
  await writeFile(log, JSON.stringify(failed));
  await exercise(['--log', log], modern, async ({ call }) => {
    const info = await call('wraith_review');
    assert.equal(info.report.status, 'failed');
    assert.equal(info.report.validObservations, 4);
    assert.equal(info.report.adapterAlert, 'low_voltage_reset');
    assert(!JSON.stringify(info).includes('PRIVATE DEVICE TEXT'));
  });
  console.log('PASS checked partial log with a typed adapter alert and no raw error text');
  await exercise([], modern, async ({ names, status }) => {
    assert.equal(status.logSelected, false);
    assert.equal(status.discoverySelected, false);
    assert(!names.includes('wraith_discovery'));
    assert.equal(status.emissionsSelected, false);
    assert(!names.includes('wraith_emissions'));
    assert.equal(names.length, 7);
    assert(!names.includes('wraith_samples') && !names.includes('wraith_review'));
  });
  console.log(
    'PASS server/discover, snapshot isolation, invalid input rejection and log-free startup',
  );
} finally {
  await rm(folder, { recursive: true, force: true });
}
