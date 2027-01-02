// Read one explicit local file. Never discover a log, serial port or sibling file.
import { readRecordPair } from './read-record-pair.mjs';
import { runnerImport } from 'vite';
import { fileURLToPath } from 'node:url';
const load = async (name) =>
  (
    await runnerImport(
      fileURLToPath(new URL('../src/diagnostics/' + name + '.ts', import.meta.url)),
      { configFile: false, envFile: false, logLevel: 'error' },
    )
  ).module;
async function main(args) {
  if (args.length !== 1 || args[0] === '--help') {
    console.log('node scripts/review-snapshot.mjs <one.snapshot.tsv>');
    console.log(
      'Private local review with raw frames. Check complete and origin before interpreting.',
    );
    return args[0] === '--help' ? 0 : 1;
  }
  const api = await load('linkSnapshot');
  const { snapshotReport } = await load('snapshotReport');
  const { inputs, files, first } = await readRecordPair(args, (name) =>
    api.snapshotName(name)
      ? { key: 'single', kind: 'snapshot', limit: api.snapshotLimit }
      : undefined,
  );
  const report = snapshotReport(api.parseSnapshot(inputs.snapshot, api.snapshotExampleName(first)));
  console.log(JSON.stringify({ ...report, files }, null, 2));
  return report.complete ? 0 : 2;
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(e.code ? 'Cannot read the selected local file.' : e.message);
  process.exitCode = 1;
}
