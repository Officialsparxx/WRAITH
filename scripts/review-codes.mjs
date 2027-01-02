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
    console.log('node scripts/review-codes.mjs <one.codes.tsv>');
    console.log('Private review of one stored-code reply fragment. No complete list assumed.');
    return args[0] === '--help' ? 0 : 1;
  }
  const api = await load('linkCodes');
  const { exampleFileName } = await load('linkTsv');
  const { inputs, files, first } = await readRecordPair(args, (name) =>
    api.codesName(name) ? { key: 'single', kind: 'codes', limit: api.codesLimit } : undefined,
  );
  const report = api.parseCodes(inputs.codes, exampleFileName(first));
  console.log(JSON.stringify({ ...report, files }, null, 2));
  return 0;
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(e.code ? 'Cannot read the selected local file.' : e.message);
  process.exitCode = 1;
}
