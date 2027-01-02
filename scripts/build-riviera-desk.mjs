// Private offline desk. Explicitly read the two recorded pairs only.
// The operator context comes from the operator, never from the filename.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';
import { buildViewer } from './standalone-view.mjs';
import { readRecordPair } from './read-record-pair.mjs';
const [context, ...args] = process.argv.slice(2);
if (context !== '--parked-key-on-engine-off' || args.length !== 4)
  throw new Error(
    'Supply the confirmed parked condition followed by one PROBE pair and one snapshot pair.',
  );
const load = async (key) =>
  (
    await runnerImport(
      fileURLToPath(new URL('../src/diagnostics/' + key + '.ts', import.meta.url)),
      { configFile: false, envFile: false, logLevel: 'error' },
    )
  ).module;
const { readEvidence } = await load('riviera');
const { snapshotLimit, snapshotOrder, snapshotExampleName, parseSnapshot } =
  await load('linkSnapshot');
const { logLimits, inspectLog } = await load('linkPinLog');
const pattern = /^(Riviera-(\d{8})-\d{6}-\d{6})\.(probe|snapshot)\.(txt|tsv|log)$/;
async function pair(which, files) {
  const data = await readRecordPair(files, (name) => {
    const m = pattern.exec(name);
    if (!m || snapshotExampleName(name) || m[3] !== which) return;
    const kind = m[4] === 'log' ? 'trace' : 'summary';
    if (kind === 'summary' && m[4] !== (which === 'probe' ? 'txt' : 'tsv')) return;
    const limit =
      which === 'probe'
        ? kind === 'summary'
          ? 512
          : 32768
        : kind === 'summary'
          ? snapshotLimit
          : logLimits.snapshot;
    return { key: m[1], kind, limit };
  });
  return { base: pattern.exec(data.first)[1], inputs: data.inputs, files: data.files };
}
const probe = await pair('probe', args.slice(0, 2)),
  run = await pair('snapshot', args.slice(2));
const a = readEvidence(probe);
const b = inspectLog('snapshot', run.inputs.trace, run.inputs.summary);
const c = parseSnapshot(run.inputs.summary);
if (
  !c.complete ||
  c.synthetic ||
  a.nextPage ||
  a.source !== '10' ||
  a.pids.length !== snapshotOrder.length ||
  snapshotOrder.some((pid) => !a.pids.includes(pid)) ||
  b.status !== 'closed' ||
  !b.tableMatches ||
  b.aligned !== 17 ||
  b.origin !== 'unverified-file' ||
  run.base.slice(0, 17) !== probe.base.slice(0, 17) ||
  probe.base >= run.base
)
  throw new Error(
    'Use a matching same-day discovery and a closed 17-channel snapshot with pin agreement.',
  );
await buildViewer({
  entry: 'RivieraDesk.tsx',
  name: 'WraithRivieraDesk',
  title: 'Riviera diagnostic desk · private',
  output: 'artifacts/diagnostics/WRAITH-Riviera-Desk.html',
  define: { __DESK__: JSON.stringify({ probe, run }) },
});
