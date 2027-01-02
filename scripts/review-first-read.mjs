// Read only the explicit result and digital log. Never load a board or send a command.
import { readRecordPair } from './read-record-pair.mjs';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

async function main(args) {
  if (!args.length || args.length > 2 || args.includes('--help')) {
    console.log('node scripts/review-first-read.mjs <name.probe.txt> <name.probe.log>');
    console.log(
      'Accepts one partial file or a matching pair. FIXTURE files stay detached. Output contains private raw bytes.',
    );
    return args.includes('--help') ? 0 : 1;
  }
  const { module: api } = await runnerImport(
    fileURLToPath(new URL('../src/diagnostics/requestEvidence.ts', import.meta.url)),
    { configFile: false, envFile: false, logLevel: 'error' },
  );
  const { inputs, files, first } = await readRecordPair(args, (name) => {
    const match = api.requestFile.exec(name);
    if (!match) return;
    const summary = match[3] === 'txt';
    return {
      key: match[1] + '.' + match[2],
      kind: summary ? 'summary' : 'trace',
      limit: summary ? api.FIXTURE_LIMIT : api.edgeFileLimit,
    };
  });
  const profile = api.requestFile.exec(first)[2].toUpperCase();
  const report = api.requestEvidence(profile, inputs.summary, inputs.trace);
  console.log(JSON.stringify({ ...report, files }, null, 2));
  // Exit zero describes a consistent pair. The status fields describe what happened.
  return report.trace && report.status !== 'conflict' ? 0 : 2;
}
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  console.error(e.code ? 'Cannot read the supplied local files.' : e.message);
  process.exitCode = 1;
}
