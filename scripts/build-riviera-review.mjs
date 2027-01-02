// Private local evidence, separate from the portable app. No folder scan.
// The connected/key-on statement must be explicitly supplied by an operator.
import { readRecordPair } from './read-record-pair.mjs';
import { buildViewer } from './standalone-view.mjs';
import { runnerImport } from 'vite';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
const keyOn = args[0] === '--operator-key-on';
if (keyOn) args.shift();
if (args.length !== 2 && args.length !== 3)
  throw new Error(
    'Use node scripts/build-riviera-review.mjs [--operator-key-on] <name.probe.txt> <name.probe.log> [separate.snapshot.tsv]',
  );
const load = async (name) =>
  (
    await runnerImport(
      fileURLToPath(new URL('../src/diagnostics/' + name + '.ts', import.meta.url)),
      { configFile: false, envFile: false, logLevel: 'error' },
    )
  ).module;
const { requestFile, edgeFileLimit, FIXTURE_LIMIT } = await load('requestEvidence');
const { readEvidence } = await load('riviera');
const { parseSnapshot, snapshotOrder, snapshotName, snapshotExampleName, snapshotLimit } =
  await load('linkSnapshot');
const { inputs, files, first } = await readRecordPair(args.slice(0, 2), (name) => {
  const m = requestFile.exec(name);
  if (!m || m[2] !== 'probe') return;
  const summary = m[3] === 'txt';
  return {
    key: m[1],
    kind: summary ? 'summary' : 'trace',
    limit: summary ? FIXTURE_LIMIT : edgeFileLimit,
  };
});
const base = requestFile.exec(first)[1];
const pair = { base, inputs, files };
const evidence = readEvidence(pair);
if (
  snapshotExampleName(first) ||
  evidence.source !== '10' ||
  evidence.nextPage ||
  evidence.pids.length !== snapshotOrder.length ||
  snapshotOrder.some((pid) => !evidence.pids.includes(pid))
)
  throw new Error('This private review requires the matching Riviera source and support page.');
let snapshot;
if (args[2]) {
  const saved = await readRecordPair([args[2]], (name) =>
    snapshotName(name) ? { key: 'one', kind: 'snapshot', limit: snapshotLimit } : undefined,
  );
  const text = saved.inputs.snapshot;
  if (parseSnapshot(text, snapshotExampleName(saved.first)).synthetic)
    throw new Error(
      'Use Try snapshot for synthetic data. The embedded recording must stay separate.',
    );
  snapshot = { text, name: saved.first, ...saved.files.snapshot };
}
await buildViewer({
  entry: 'RivieraResponse.tsx',
  name: 'WraithRiviera',
  title: 'Riviera · Private diagnostic review',
  output: 'artifacts/diagnostics/WRAITH-Riviera.html',
  define: { __RIVIERA__: JSON.stringify({ keyOn, pair, snapshot }) },
});
console.log(
  'Private local evidence · ' +
    evidence.pids.length +
    ' advertised PIDs · ' +
    (snapshot ? 'separate snapshot included' : 'no measurements embedded'),
);
