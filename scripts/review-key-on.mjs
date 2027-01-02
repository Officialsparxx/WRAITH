// Offline, explicitly selected files only. No transport, recorder, watch loop or
// discovery. A path inside the visit log is never used to find another file.
import { readRecordPair } from './read-record-pair.mjs';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

async function main(args) {
  if (!args.length || args.length > 2 || args.includes('--help')) {
    console.log('node scripts/review-key-on.mjs <Riviera-…scope.txt> <Riviera-…visit.log>');
    console.log(
      'One file is allowed for partial review. Output is private JSON. No files are changed.',
    );
    return args.includes('--help') ? 0 : 1;
  }
  const { module: api } = await runnerImport(
    fileURLToPath(new URL('../src/diagnostics/keyOnReview.ts', import.meta.url)),
    { configFile: false, envFile: false, logLevel: 'error' },
  );
  const { inputs, files, first } = await readRecordPair(args, (name) => {
    const match = api.keyOnName.exec(name);
    if (!match) return;
    const scope = match[2] === 'scope.txt';
    return {
      key: match[1],
      kind: scope ? 'scope' : 'audit',
      limit: scope ? api.SCOPE_BYTES : api.keyOnLogLimit,
    };
  });
  const result = api.reviewKeyOn(first, inputs.scope, inputs.audit);
  console.log(JSON.stringify({ ...result, files }, null, 2));
  return result.agreement ? 0 : 2;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(e.code ? 'Cannot read the supplied local files.' : e.message);
  process.exitCode = 1;
}
