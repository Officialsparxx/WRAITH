// Produce one portable file for Edge. The reviewed import graph must never
// bring in Tauri, native calls, hardware access or requests to a server.
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

export async function buildViewer({ entry, name, title, output, define = {}, packaged = false }) {
  // A validation pass with Vite's runnerImport may have selected the dev JSX runtime.
  // Keep JSX compilation and React's runtime in the same mode for local bundles.
  process.env.NODE_ENV = 'production';
  const built = await build({
    configFile: false,
    publicDir: false,
    plugins: [react()],
    logLevel: 'warn',
    define: { 'process.env.NODE_ENV': JSON.stringify('production'), ...define },
    build: {
      lib: {
        entry: resolve('src/diagnostics', entry),
        name,
        formats: ['iife'],
      },
      write: false,
      cssCodeSplit: false,
      target: 'es2022',
      minify: true,
    },
  });
  const parts = [built].flat().flatMap((r) => r.output);
  const chunks = parts.filter((x) => x.type === 'chunk');
  const styles = parts.filter((x) => x.type === 'asset' && x.fileName.endsWith('.css'));
  if (
    chunks.length !== 1 ||
    styles.length !== 1 ||
    chunks[0].imports.length ||
    chunks[0].dynamicImports.length
  ) {
    throw new Error('Expected one standalone script and one stylesheet.');
  }
  for (const id of Object.keys(chunks[0].modules)) {
    if (/@tauri-apps|[/\\](?:bridge|useDiagnostics|native)\.ts/i.test(id))
      throw new Error('Unexpected native module in the field viewer.');
  }
  const js = chunks[0].code.replaceAll('\r\n', '\n').replace(/<\/script/gi, '<\\/script');
  const css = String(styles[0].source);
  if (
    /<\/style/i.test(css) ||
    /url\((?!['"]?data:)/i.test(css) ||
    /navigator\.(?:serial|usb|bluetooth|hid)\b|__TAURI__|__TAURI_INTERNALS__|\bfetch\(/.test(js)
  ) {
    throw new Error('Unexpected external dependency or device API.');
  }
  const sha = createHash('sha256').update(js, 'utf8').digest('base64');
  const policy =
    "default-src 'none'; script-src 'sha256-" +
    sha +
    "'; style-src 'unsafe-inline'; font-src data:; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'";
  const notes = [
    packaged
      ? 'WRAITH · GPL-3.0-or-later. Corresponding sources are provided with the portable package.'
      : 'WRAITH · GPL-3.0-or-later. Corresponding sources are available in the local WRAITH repository.',
  ];
  for (const file of [
    'LICENSE',
    'node_modules/react/LICENSE',
    'node_modules/react-dom/LICENSE',
    'node_modules/lucide-react/LICENSE',
    'node_modules/scheduler/LICENSE',
    'public/licenses/DM-Sans-OFL.txt',
    'public/licenses/Exo-2-OFL.txt',
  ]) {
    notes.push(file, await readFile(file, 'utf8'));
  }
  const escaped = notes
    .join('\n\n')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  const html =
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    '">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>WRAITH · ' +
    title +
    '</title><style>' +
    css +
    '</style></head>' +
    '<body><div id="root"><p>WRAITH requires JavaScript for local analysis. Open this file in Microsoft Edge.</p></div>' +
    '<details class="field-licenses"><summary>Source and licenses</summary><pre>' +
    escaped +
    '</pre></details><script>' +
    js +
    '</script></body></html>\n';
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, html);
  console.log(
    output +
      ' · ' +
      Math.ceil(Buffer.byteLength(html) / 1024) +
      ' KiB · single file with no serial bridge',
  );
}
