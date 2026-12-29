import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Generate the browser fallback from the same Rust implementation used by desktop and CLI.
const executable = resolve(
  process.env.WRAITH_BIN_DIR ?? 'target/debug',
  process.platform === 'win32' ? 'wraith.exe' : 'wraith',
);
const plans = {};
for (const mode of ['dyno', 'closed-course']) {
  const child = spawnSync(executable, ['request'], {
    input: JSON.stringify({
      protocolVersion: 1,
      id: 'sync-plans',
      command: 'session.plan',
      args: { mode },
    }),
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });
  if (child.error || child.status !== 0)
    throw new Error(child.error?.message || child.stderr || child.stdout);
  const reply = JSON.parse(child.stdout);
  if (!reply.ok || reply.result.mode !== mode) throw new Error('Invalid planner response.');
  plans[mode] = reply.result;
}
const destination = resolve('src/session-plans.json');
const output = `${JSON.stringify(plans, null, 2)}\n`;
if (process.argv.includes('--check')) {
  if (JSON.stringify(JSON.parse(readFileSync(destination, 'utf8'))) !== JSON.stringify(plans))
    throw new Error('Browser plans differ from Rust. Run npm run plans:sync.');
  console.log('Browser and native session plans match.');
} else {
  writeFileSync(destination, output);
  console.log('Generated src/session-plans.json from the Rust CLI.');
}
