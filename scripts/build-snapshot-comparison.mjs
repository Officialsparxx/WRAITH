// A separate portable file. No inputs produces an empty viewer with exercises.
// Supplying a single real recording embeds a private reference in another file.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';
import { buildViewer } from './standalone-view.mjs';
import { readRecordPair } from './read-record-pair.mjs';
const args = process.argv.slice(2);
if (args.length > 1) throw new Error('Pass one reference snapshot or omit the argument.');
let input = null;
if (args.length) {
  const {
    module: { nativeTable: nativeSample },
  } = await runnerImport(
    fileURLToPath(new URL('../src/diagnostics/recordingExamples.ts', import.meta.url)),
    { configFile: false, envFile: false, logLevel: 'error' },
  );
  const { module: api } = await runnerImport(
    fileURLToPath(new URL('../src/diagnostics/linkSnapshot.ts', import.meta.url)),
    { configFile: false, envFile: false, logLevel: 'error' },
  );
  const { first, inputs, files } = await readRecordPair(args, (name) =>
    api.snapshotName(name)
      ? { key: 'single', kind: 'snapshot', limit: api.snapshotLimit }
      : undefined,
  );
  if (
    api.parseSnapshot(
      inputs.snapshot,
      api.snapshotExampleName(first) || nativeSample.startsWith(inputs.snapshot),
    ).synthetic
  )
    throw new Error('Use Try rehearsal for practice files.');
  input = { text: inputs.snapshot, sha256: files.snapshot.sha256, name: first };
}
await buildViewer({
  entry: 'CompareDesk.tsx',
  name: 'WraithCompare',
  title: 'Snapshot comparison',
  output:
    'artifacts/diagnostics/' + (input ? 'WRAITH-Riviera-Compare' : 'WRAITH-Compare') + '.html',
  define: { __REFERENCE__: JSON.stringify(input) },
});
