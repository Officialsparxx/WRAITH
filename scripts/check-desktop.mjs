/** Exercises the locally built Windows app with its embedded webview. This
 * starts a new process and isolated WebView2 profile, never a user's browser.
 * Only replay, import, validation and local file operations are exercised. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

if (process.platform !== 'win32')
  throw new Error('This smoke test runs a Windows WebView2 release build.');
const profile = process.env.WRAITH_BUILD_PROFILE ?? 'release';
assert(['release', 'debug'].includes(profile));
const bin = process.env.WRAITH_BIN_DIR ?? join('target', profile);
const desktop = resolve(bin, 'wraith-desktop.exe');
const cli = resolve(bin, 'wraith.exe');
await Promise.all([access(desktop), access(cli)]);
const dir = resolve('artifacts', 'desktop');
await mkdir(dir, { recursive: true });
const root = await mkdtemp(join(tmpdir(), 'wraith-check-'));
const userData = join(root, 'webview');
const downloads = join(root, 'downloads');
await mkdir(downloads);
const reviewOnly = process.env.WRAITH_TEST_REVIEW_ONLY;
const syntheticFile = join(root, 'synthetic one request.probe.txt');
const codesMode = reviewOnly?.startsWith('codes');
const snapshotMode = reviewOnly?.startsWith('snapshot');
const codesFile = join(root, 'synthetic saved.codes.tsv');
const codes = JSON.parse(await readFile('src/diagnostics/synthetic-codes.json', 'utf8'));
await writeFile(
  codesFile,
  reviewOnly === 'codes-bad' ? codes.one.replace('007A', '007B') : codes.three,
);
const sample = JSON.parse(await readFile('src/diagnostics/synthetic-snapshots.json', 'utf8'));
const samplePath = join(root, 'synthetic practice.snapshot.tsv');
const corruptSnapshot = reviewOnly === 'snapshot-bad';
const content = corruptSnapshot
  ? sample.all.replace('000053', '000052')
  : reviewOnly === 'snapshot-prefix'
    ? sample.short
    : sample.status;
await writeFile(samplePath, content);
const launchFile = codesMode
  ? codesFile
  : snapshotMode
    ? samplePath
    : reviewOnly === 'desk'
      ? process.env.WRAITH_DESK_FIXTURE
      : syntheticFile;
if (reviewOnly === 'desk' && !launchFile?.endsWith('.fixture.txt'))
  throw new Error('Choose the detached fixture sample.');
const testResult =
  'PROBE READY 1 1234ABCD 0\r\nPROBE RESULT 1 1234ABCD 2 25 50 4750 82 5031 0 0 1 486B10410008108000BB\r\n';
if (reviewOnly === 'valid') await writeFile(syntheticFile, testResult);
if (reviewOnly === 'invalid') await writeFile(syntheticFile, 'X'.repeat(513));
const options = codesMode
  ? ['--review-codes', launchFile]
  : snapshotMode
    ? ['--review-snapshot', launchFile]
    : reviewOnly
      ? ['--review-pid00', launchFile]
      : [];
if (reviewOnly === 'snapshot-extra') options.push(launchFile);
const app = spawn(desktop, options, {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: userData,
    WRAITH_EXPORT_DIR: downloads,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
      '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 --no-first-run --enable-unsafe-swiftshader',
  },
});
app.stdout.pipe(process.stdout);
app.stderr.pipe(process.stderr);
let browser, page;
const failures = [];
const button = (name) => page.getByRole('button', { name, exact: true });
const nav = (name) => page.getByRole('navigation').getByRole('button', { name, exact: true });
const picture = (filename) => page.screenshot({ path: join(dir, filename + '.png') });
const upload = (label, file) =>
  page.locator('input[aria-label="' + label + '"]').setInputFiles(file);

function runCli(command, args, mode = 'request') {
  return execFileSync(cli, [mode], {
    input: JSON.stringify({ protocolVersion: 1, id: 'native-smoke', command, args }),
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function attach() {
  // Port zero lets the OS choose a free port. Only read the marker in this
  // run's throwaway profile. Never attach to an unrelated browser on a fixed port.
  for (let attempt = 0; attempt < 160; attempt++) {
    if (app.exitCode !== null)
      throw new Error('Desktop exited on startup with code ' + app.exitCode);
    for (const file of [
      join(userData, 'EBWebView', 'DevToolsActivePort'),
      join(userData, 'DevToolsActivePort'),
    ]) {
      const marker = await readFile(file, 'utf8').catch(() => '');
      const [port, path] = marker.split(/\r?\n/);
      if (!/^\d+$/.test(port) || !path?.startsWith('/devtools/browser/')) continue;
      browser = await chromium.connectOverCDP('ws://127.0.0.1:' + port + path, { timeout: 15000 });
      const ctx = browser.contexts()[0];
      page = ctx.pages()[0] ?? (await ctx.waitForEvent('page', { timeout: 10000 }));
      page.setDefaultTimeout(12000);
      page.on('pageerror', (e) => failures.push(e.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') console.error('webview', msg.text().slice(0, 200));
      });
      await page.waitForURL(/^https?:\/\/tauri\.localhost(\/|$)/);
      // Compare the hashed entry, since a build started before Vite finished
      // can otherwise appear to pass while serving an earlier revision.
      const html = await readFile(resolve('dist', 'index.html'), 'utf8');
      const entry = html.match(/src="([^"]+\.js)"/)?.[1];
      assert(entry, 'Missing JavaScript entry in dist/index.html');
      await page.waitForLoadState('domcontentloaded');
      const embedded = await page
        .locator('script[src]')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('src')));
      assert(
        embedded.includes(entry),
        'Desktop assets differ from dist. Build the frontend first, then rebuild the native app.',
      );
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: downloads,
        eventsEnabled: true,
      });
      return;
    }
    await delay(200);
  }
  throw new Error('WebView2 did not create the isolated debugging marker.');
}

async function main() {
  await attach();
  if (codesMode) {
    await expect(page.getByRole('heading', { name: 'Stored code fragment' })).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(button('Scan for adapters')).toHaveCount(0);
    await expect(button('Send 01 00 once')).toHaveCount(0);
    await expect(page.locator('#pid00, #snapshot')).toHaveCount(0);
    const blocked = await page.evaluate(async () => {
      try {
        await window.__TAURI_INTERNALS__.invoke('get_session_plan', { mode: 'read' });
        return false;
      } catch (e) {
        return /not found/i.test(String(e));
      }
    });
    assert.equal(blocked, true);
    const panel = page.locator('#codes');
    if (reviewOnly === 'codes-bad') {
      await expect(panel.getByRole('alert')).toContainText('invalid checksum');
      await expect(panel.locator('.snap-result')).toHaveCount(0);
    } else {
      await expect(panel).toContainText('Synthetic codes · no vehicle');
      await expect(panel).toContainText('C0002 · B255A · P0026');
      await expect(panel).toContainText('48 6B 10 43 40 02 A5 5A 00 26 26');
      await picture('codes-review-only');
      await button('Private code JSON').click();
      const json = join(downloads, 'wraith-synthetic-codes-fragment-private.json');
      await expect
        .poll(async () => await readFile(json, 'utf8').catch(() => ''), { timeout: 10000 })
        .toContain('completeListVerified');
      const report = JSON.parse(await readFile(json, 'utf8'));
      assert.equal(report.hardwareVerified, false);
      assert.equal(report.completeListVerified, false);
      assert.deepEqual(report.codes, ['C0002', 'B255A', 'P0026']);
      for (const [key, names] of [
        ['empty', []],
        ['one', ['P0300']],
        ['two', ['P1234', 'U0123']],
        ['three', ['C0002', 'B255A', 'P0026']],
      ]) {
        await page.getByLabel('Mode 03 TSV file').setInputFiles({
          name: 'renamed.codes.tsv',
          mimeType: 'text/plain',
          buffer: Buffer.from(codes[key]),
        });
        await expect(panel.getByRole('status')).toContainText(
          names.length ? names.join(' · ') : 'Padding only',
        );
        await expect(panel).toContainText('Synthetic codes · no vehicle');
      }
    }
    assert.deepEqual(failures, []);
    console.log('PASS isolated Mode 03 launch · ' + reviewOnly + ' · main IPC absent');
    return;
  }
  if (snapshotMode) {
    await expect(page.getByRole('heading', { name: 'Riviera readings' })).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(button('Scan for adapters')).toHaveCount(0);
    await expect(button('Send 01 00 once')).toHaveCount(0);
    await expect(page.locator('#pid00')).toHaveCount(0);
    // Use a harmless, offline-only app command to verify that the normal
    // bridge is absent. Never enumerate adapters or try a hardware operation.
    const blocked = await page.evaluate(async () => {
      try {
        await window.__TAURI_INTERNALS__.invoke('get_session_plan', { mode: 'read' });
        return false;
      } catch (e) {
        return /not found/i.test(String(e));
      }
    });
    assert.equal(blocked, true);
    const panel = page.locator('#snapshot');
    if (corruptSnapshot || reviewOnly === 'snapshot-extra') {
      await expect(panel.getByRole('alert')).toContainText(corruptSnapshot ? 'checksum' : '4 KiB');
      await expect(panel.locator('.snap-result')).toHaveCount(0);
    } else {
      await expect(panel).toContainText('Synthetic snapshot · no vehicle');
      const partial = reviewOnly === 'snapshot-prefix';
      await expect(panel).toContainText(
        partial ? 'Partial · 3 of 17 pairs' : 'Complete · 17 of 17 pairs',
      );
      await expect(panel.locator('[data-recorded=true]')).toHaveCount(partial ? 3 : 17);
      await expect(panel).toContainText(
        partial ? 'Readiness unavailable' : '7 of 8 supported monitors complete',
      );
      await expect(panel.locator('[data-pid="0C"]')).toContainText('0 rpm');
      await picture(reviewOnly + '-review-only');
      await button('Show all pairs').click();
      const rows = content.trimEnd().split('\n').slice(1);
      for (const line of rows) {
        const [, pid, tx, rx, end, start, gap] = line.split('\t');
        const pair = await panel.locator('[data-pid="' + pid + '"] .snap-pair').innerText();
        for (const v of [tx, rx, end + 'µs', start + 'µs', +start - +end + 'µs', gap + 'µs'])
          assert(pair.replaceAll(' ', '').includes(v));
      }
      await button('Private snapshot JSON').click();
      const json = join(
        downloads,
        'wraith-synthetic-' + (partial ? 'partial' : 'full') + '-snapshot-private.json',
      );
      await expect
        .poll(async () => await readFile(json, 'utf8').catch(() => ''), { timeout: 10000 })
        .toContain('hardwareVerified');
      const report = JSON.parse(await readFile(json, 'utf8'));
      assert.equal(report.hardwareVerified, false);
      assert.equal(report.readings.length, rows.length);
      assert.equal(report.origin, 'synthetic');
    }
    assert.equal(await readFile(samplePath, 'utf8'), content);
    assert.deepEqual(failures, []);
    console.log('PASS isolated snapshot launch · ' + reviewOnly + ' · main IPC absent');
    return;
  }
  if (reviewOnly) {
    await expect(page.getByRole('heading', { name: 'PID 00 result' })).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(button('Scan for adapters')).toHaveCount(0);
    await expect(button('Send 01 00 once')).toHaveCount(0);
    if (reviewOnly === 'valid') {
      const view = page.getByLabel('PID 00 outcome', { exact: true });
      for (const text of [
        'Matching captured PID 00 reply',
        'unverified origin',
        '281 µs',
        'Source 0x10',
        '08 10 80 00',
        '05 0C 11',
        'CRC BB',
      ])
        await expect(view).toContainText(text);
      const raw = await page.getByLabel('Raw PID 00 outcome').textContent();
      assert.equal(raw.replaceAll('\r', ''), testResult.replaceAll('\r', ''));
      await picture('pid00-review-only');
    } else if (reviewOnly === 'desk') {
      const view = page.getByLabel('PID 00 outcome', { exact: true });
      for (const text of [
        'Isolated FIXTURE v1',
        'Electrical echo only',
        '-7',
        '25 / 25',
        '50 / 50',
        '4749 µs',
        '8 µs',
        'no later transitions',
      ])
        await expect(view).toContainText(text);
      assert.equal(
        await view.getByLabel('Raw PID 00 outcome').textContent(),
        await readFile(launchFile, 'utf8'),
      );
      await expect(view.locator('.pid00-source')).toHaveCount(0);
      await upload('Matching digital trace', launchFile.replace(/\.txt$/, '.log'));
      const chart = view.getByLabel('Digital edge comparison');
      for (const t of [
        '77 samples',
        'Local request decoded · no later edges',
        '4749.738 µs',
        'Digital levels only · unverified origin',
      ])
        await expect(chart).toContainText(t);
      await expect(chart.getByText('68 6A F1 01 00 17', { exact: true })).toHaveCount(2);
      await expect(chart.getByRole('img', { name: /Recorded digital levels/ })).toBeVisible();
      await chart.screenshot({ path: join(dir, 'pid00-digital.png') });
      await chart.getByRole('button', { name: 'Interval', exact: true }).click();
      await chart.getByRole('button', { name: 'Next interval' }).click();
      await expect(chart).toContainText('Byte 1 · bit 7 = 0');
      await expect(view.locator('.pid00-source')).toHaveCount(0);
    } else {
      await expect(page.getByRole('alert')).toContainText('512 bytes');
      await expect(page.getByLabel('PID 00 outcome', { exact: true })).toHaveCount(0);
    }
    assert.deepEqual(failures, []);
    console.log('PASS isolated PID 00 launch · ' + reviewOnly + ' input, no adapter controls');
    return;
  }
  await expect(nav('Vehicle')).toBeVisible({ timeout: 20000 });
  await picture('calibrate');
  await nav('Vehicle').click();
  await expect(button('Scan for adapters')).toBeVisible();
  await expect(button('Check adapter')).toBeDisabled();
  await picture('vehicle');
  const oneResult = page.locator('summary').filter({ hasText: 'One request · 01 00' });
  await oneResult.click();
  await button('Show one result').click();
  const outcome = page.getByLabel('PID 00 outcome', { exact: true });
  await expect(outcome).toContainText('Synthetic example');
  await expect(outcome).toContainText('Support mask 08 10 80 00');
  await button('Dismiss result').click();
  await oneResult.click();
  const snapshot = page.locator('#snapshot');
  await snapshot.locator('summary').click();
  await upload('Snapshot TSV file', samplePath);
  await expect(snapshot).toContainText('Complete · 17 of 17 pairs');
  await expect(snapshot).toContainText('Synthetic snapshot · no vehicle');
  await expect(snapshot).toContainText('7 of 8 supported monitors complete');
  await expect(button('Check adapter')).toBeDisabled();
  await button('Clear snapshot').click();
  await snapshot.locator('summary').click();
  const codesPanel = page.locator('#codes');
  await codesPanel.locator('summary').click();
  await upload('Mode 03 TSV file', codesFile);
  await expect(codesPanel).toContainText('C0002 · B255A · P0026');
  await expect(codesPanel).toContainText('One Mode 03 fragment');
  await expect(button('Check adapter')).toBeDisabled();
  await button('Clear code view').click();
  await codesPanel.locator('summary').click();
  const preview = page.locator('summary').filter({ hasText: 'Recent ELM traffic' });
  await preview.click();
  await expect(page.getByText('No ELM recording in memory.')).toBeVisible();
  await preview.click();
  const link = page.locator('summary').filter({ hasText: 'Review WRAITH-Link capture' });
  await link.click();
  const passive = page.getByLabel('Passive listener logs');
  await passive.getByRole('button', { name: 'Inspect example' }).click();
  await expect(passive.locator('.vpw-discovery')).toContainText('source 0x10, source 0x18');
  await expect(
    passive.getByRole('region', { name: 'VPW frame review' }).locator('tbody tr'),
  ).toHaveCount(11);
  await passive.getByLabel('Frame source').selectOption('18');
  await passive.getByLabel('Search frames').fill('410c');
  await expect(passive.locator('tbody')).toContainText('1000 rpm');
  await passive.locator('.vpw-discovery').scrollIntoViewIfNeeded();
  await picture('vpw-observations');
  await button('Dismiss capture').click();
  await link.click();
  const serial = page.locator('summary').filter({ hasText: 'ELM serial transcript or RX log' });
  await serial.click();
  await button('Review recent operations').click();
  await expect(page.getByText('No ELM history in memory.')).toBeVisible();
  await button('Load last ELM operation').click();
  await expect(page.getByText(/No current ELM snapshot/)).toBeVisible();
  await button('Review serial example').click();
  const review = page.getByLabel('ELM transcript review');
  await expect(review.getByLabel('Transaction evidence')).toContainText('Matching VPW data');
  await expect(review.locator('.vpw-discovery')).toContainText('source 0x10');
  await button('Dismiss transcript').click();
  // Optional detached captures stay local. Do not include these in the package or screenshots.
  if (process.env.WRAITH_DETACHED_RX) {
    await page.getByLabel('ELM transcript file').setInputFiles(process.env.WRAITH_DETACHED_RX);
    const rx = review.getByLabel('WRAITH-Link receiver stream');
    await expect(rx).toContainText('0 serial bytes before stop');
    await expect(rx).toContainText('Receiver acknowledged stop.');
    await button('Dismiss transcript').click();
  }
  await serial.click();
  await expect(button('Check adapter')).toBeDisabled();
  const idPanel = page.getByRole('region', { name: 'Calibration ID rehearsal' });
  await button('Try ID check').click();
  const ids = JSON.parse(runCli('obd.replay_ids', { scenario: 'vpw-id' })).result;
  await expect(idPanel.getByRole('status')).toContainText(ids.calibrationIds[0]);
  await expect(idPanel.getByRole('status')).toContainText('0900 · 0903 · 0904');
  await page.getByLabel('Calibration example').selectOption('vpw-truncated');
  await button('Try ID check').click();
  await expect(idPanel.getByRole('alert')).toContainText('counts differ');
  await expect(idPanel.getByRole('status')).toHaveCount(0);
  await page.getByLabel('Calibration example').selectOption('vpw-silent');
  await button('Try ID check').click();
  await expect(idPanel.getByRole('status')).toContainText('No reply');
  await expect(idPanel.getByRole('status')).not.toContainText('0903');
  console.log('PASS VPW calibration ID simulation and rejection of incomplete data');
  await button('Try status check').click();
  const status = page.getByRole('region', { name: 'Emissions result' });
  await expect(status).toContainText('P0133');
  await expect(status).toContainText('6 / 7');
  await status.evaluate((section) => section.scrollIntoView({ block: 'center' }));
  await picture('emissions');
  const emissionReport = JSON.parse(runCli('obd.replay_status', { scenario: 'vpw-codes' })).result;
  const folder = join(downloads, 'WRAITH');
  const verified = async (pattern) => {
    const find = async () =>
      (await readdir(folder).catch(() => [])).filter((name) => pattern.test(name));
    await expect.poll(find, { timeout: 15000 }).toHaveLength(1);
    return join(folder, (await find())[0]);
  };
  await button('Save example status').click();
  const savedStatus = await verified(/^wraith-scripted-replay-status-\d+\.json$/);
  await expect(status.locator('p.diag-save-path')).toContainText(savedStatus);
  const statusText = await readFile(savedStatus, 'utf8');
  assert.deepEqual(JSON.parse(statusText), emissionReport);
  assert.deepEqual(
    JSON.parse(runCli('obd.review_status', { text: statusText })).result.confirmedCodes,
    ['P0133', 'P0443'],
  );
  await page.getByLabel('Status example').selectOption('vpw-missing');
  await button('Try status check').click();
  await expect(status).toContainText('no reply');
  await expect(status).not.toContainText('P0133');
  console.log('PASS VPW monitor status, confirmed codes and missing list remain distinct');
  await page.getByText('Review saved reports').click();
  const reportPanel = page.getByRole('region', { name: 'Saved diagnostic reports' });
  const bundle = {
    schemaVersion: 2,
    artifactType: 'wraith-discovery',
    adapter: null,
    discovery: ids.connection,
    calibration: ids,
    emissions: emissionReport,
  };
  const reportFile = join(root, 'saved discovery.json');
  await writeFile(reportFile, JSON.stringify(bundle));
  await upload('Saved diagnostic report', reportFile);
  await expect(reportPanel).toContainText('11 measurement channels advertised');
  await expect(reportPanel).toContainText('matches the saved support bitmaps');
  await expect(reportPanel).toContainText('WRAITH-DEMO-0001');
  await expect(reportPanel).toContainText('P0133');
  await expect(button('Check adapter')).toBeDisabled();
  await expect(button('Discover ECU')).toBeDisabled();
  await expect(button('Start log')).toBeDisabled();
  await expect(button('Save discovery')).toHaveCount(0);
  await reportPanel.evaluate((section) =>
    section.closest('details').scrollIntoView({ block: 'start' }),
  );
  await picture('discovery');
  await button('Save discovery summary').click();
  const summaryFile = join(downloads, 'wraith-discovery-summary.json');
  await expect
    .poll(async () =>
      readFile(summaryFile, 'utf8')
        .then((t) => t.length)
        .catch(() => 0),
    )
    .toBeGreaterThan(0);
  const sharedDiscovery = JSON.parse(await readFile(summaryFile, 'utf8'));
  assert.deepEqual(
    sharedDiscovery,
    JSON.parse(runCli('obd.review_discovery', { text: JSON.stringify(bundle) })).result,
  );
  for (const value of ['WRAITH-DEMO', 'ELM327', 'offline-replay', 'P0133', 'ecuSource'])
    assert(!JSON.stringify(sharedDiscovery).includes(value));
  bundle.calibration.calibrationIds[0] = 'ALTERED';
  await writeFile(reportFile, JSON.stringify(bundle));
  await upload('Saved diagnostic report', reportFile);
  await expect(reportPanel.getByRole('alert')).toContainText('does not match');
  await expect(reportPanel).not.toContainText('WRAITH-DEMO');
  await expect(reportPanel).not.toContainText('ALTERED');
  await expect(reportPanel).not.toContainText('P0133');
  await page.getByLabel('Report type').selectOption('status');
  await upload('Saved diagnostic report', savedStatus);
  await expect(reportPanel).toContainText('P0133');
  await button('Dismiss report').click();
  await expect(reportPanel).not.toContainText('P0133');
  await page.getByText('Review saved reports').click();
  console.log(
    'PASS offline discovery, calibration and emissions review, redaction and failed import isolation',
  );
  await button('Run rehearsal').click();
  await expect(page.getByText('60 valid · 0 missing')).toBeVisible();
  await expect(page.getByText('Scripted rehearsal', { exact: false }).first()).toBeVisible();
  await picture('live');
  const baseline = JSON.parse(runCli('obd.replay', { scenario: 'vpw' })).result;
  await button('Log JSON').click();
  const logPath = await verified(/^wraith-scripted-replay-\d+\.json$/);
  await expect(page.locator('p.diag-save-path')).toContainText(logPath);
  const actual = JSON.parse(await readFile(logPath, 'utf8'));
  assert.deepEqual(actual, baseline);
  await button('NDJSON').click();
  const streamPath = await verified(/^wraith-scripted-replay-\d+\.ndjson$/);
  await expect(page.locator('p.diag-save-path')).toContainText(streamPath);
  const saved = JSON.parse(
    runCli('obd.review', { text: await readFile(streamPath, 'utf8') }),
  ).result;
  assert.deepEqual(
    saved,
    JSON.parse(runCli('obd.review', { text: JSON.stringify(baseline) })).result,
  );
  console.log('PASS verified native JSON and NDJSON saves agree with the CLI');
  await page
    .locator('.coverage-panel')
    .evaluate((section) => section.scrollIntoView({ block: 'center' }));
  await expect(page.locator('.coverage-scroll button')).toHaveCount(4);
  await picture('coverage');
  await page.getByLabel('Scenario').selectOption('vpw-key-on');
  await button('Run rehearsal').click();
  await expect(page.getByText('48 valid · 12 missing')).toBeVisible();
  await expect(page.locator('.diag-tile').first().locator('strong')).toHaveText('0 rpm');
  await expect(page.locator('.coverage-scroll button')).toHaveText('12');
  const ndjson = runCli('obd.replay', { scenario: 'vpw-missing' }, 'stream');
  const input = join(root, 'fixture.ndjson');
  await writeFile(input, ndjson);
  await upload('Open diagnostic log', input);
  await expect(page.getByText(/valid · [1-9]\d* missing/)).toBeVisible();
  await expect(page.locator('.diag-session h2')).toContainText('Imported rehearsal');
  await button('Review JSON').click();
  const reportPath = join(
    downloads,
    'wraith-scripted-replay-' + baseline.header.startedAtUnixMs + '-report.json',
  );
  await expect
    .poll(
      async () =>
        readFile(reportPath, 'utf8')
          .then((t) => t.length)
          .catch(() => 0),
      { timeout: 10000 },
    )
    .toBeGreaterThan(0);
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.deepEqual(report, JSON.parse(runCli('obd.review', { text: ndjson })).result);
  assert.equal(report.coverage.pairs, 9);
  assert.equal(report.coverage.cyclesMissingPair, 3);
  console.log(
    'PASS imported stream and exported review match CLI, including 9 paired and 3 missing cycles',
  );
  await writeFile(input, ndjson.trimEnd().split('\n').slice(0, -1).join('\n'));
  await upload('Open diagnostic log', input);
  await expect(page.getByRole('alert')).toContainText('invalid log');
  await expect(page.getByText(/valid · [1-9]\d* missing/)).toBeVisible();
  await page.getByLabel('Scenario').selectOption('vpw-multiple');
  await button('Run rehearsal').click();
  await expect(page.getByRole('alert')).toContainText('ambiguous ecu');
  await page.getByLabel('Replay ECU').selectOption('18');
  await button('Run rehearsal').click();
  await expect(page.getByText('J1850 VPW · ECU 0x18')).toBeVisible();
  await page.getByLabel('Scenario').selectOption('vpw-corrupt');
  await button('Run rehearsal').click();
  await expect(page.getByText('3 valid · 0 missing')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('checksum');
  for (const [scenario, command] of [
    ['vpw-rejected', 'ATTP2'],
    ['vpw-no-ecu', '0100'],
    ['vpw-bus-busy', 'idle bus'],
    ['adapter-silent', 'ATZ'],
  ]) {
    await page.getByLabel('Scenario').selectOption(scenario);
    await button('Run rehearsal').click();
    await expect(page.locator('.diag-trouble[role="alert"]')).toContainText(command);
    await expect(page.getByText('3 valid · 0 missing')).toBeVisible();
  }
  await page.getByLabel('Scenario').selectOption('vpw-reset');
  await button('Run rehearsal').click();
  await expect(page.getByText('4 valid · 0 missing')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('low-voltage reset');
  console.log('PASS native import, incomplete stream rejection, ECU selection and failed session');
  const fullLog = runCli('obd.replay', {
    scenario: 'can',
    config: {
      pids: [4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17, 66],
      cycles: 600,
      intervalMs: 100,
      maxDurationMs: 3600000,
    },
  });
  const fullPath = join(root, 'full-log.json');
  await writeFile(fullPath, fullLog);
  const fullStarted = performance.now();
  await upload('Open diagnostic log', fullPath);
  await expect(page.getByText('7200 valid · 0 missing')).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('600 paired cycles')).toBeVisible();
  console.log(
    'PASS 7,200 readings and 600 complete pairs via WebView2 (ms)',
    Math.round(performance.now() - fullStarted),
  );
  await page.getByLabel('Recent sessions').selectOption('0');
  await expect(page.getByText('4 valid · 0 missing')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('low-voltage reset');
  await page.getByLabel('Recent sessions').selectOption('1');
  await expect(page.getByText('3 valid · 0 missing')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText(/checksum/i);
  await nav('Files').click();
  const image = Buffer.alloc(4 * 1024 * 1024);
  image[0] = 17;
  image[image.length - 1] = 255;
  const sha = createHash('sha256').update(image).digest('hex');
  const filename = join(root, 'Rivière.bin');
  await writeFile(filename, image);
  const inspectionStarted = performance.now();
  await page.locator('input[accept*=".hex"]').setInputFiles(filename);
  await expect(page.getByText(sha, { exact: true })).toBeVisible({ timeout: 20000 });
  console.log('4 MiB import via WebView2 (ms)', Math.round(performance.now() - inspectionStarted));
  const candidate = Buffer.from(image);
  candidate[0] = 0;
  candidate[1] = 44;
  candidate[107] = 16;
  candidate[candidate.length - 1] = 255;
  candidate[candidate.length - 2] = 9;
  const otherPath = join(root, 'candidate.bin');
  await writeFile(otherPath, candidate);
  await upload('Compare second image', otherPath);
  await expect(
    page.getByText('4 changed bytes in 3 ranges within the shared file length.'),
  ).toBeVisible({ timeout: 30000 });
  await page.getByText('Changed ranges', { exact: true }).click();
  await expect(
    page.getByRole('table', { name: 'Changed file offsets' }).locator('tbody tr'),
  ).toHaveCount(3);
  await button('Comparison JSON').click();
  const comparisonPath = join(downloads, 'wraith-image-comparison.json');
  await expect
    .poll(async () =>
      readFile(comparisonPath, 'utf8')
        .then((t) => t.length)
        .catch(() => 0),
    )
    .toBeGreaterThan(0);
  const comparison = JSON.parse(await readFile(comparisonPath, 'utf8'));
  assert.deepEqual(
    comparison,
    JSON.parse(
      runCli('firmware.compare', {
        baselineHex: image.toString('hex'),
        candidateHex: candidate.toString('hex'),
      }),
    ).result,
  );
  assert.equal(comparison.lastDifference, candidate.length - 2);
  await upload('Compare second image', filename);
  await expect(page.getByText('Both files contain exactly the same bytes.')).toBeVisible({
    timeout: 30000,
  });
  console.log('PASS two 4 MiB images and exact byte ranges match CLI comparison');
  for (const [key, text] of Object.entries({
    Vehicle: 'Synthetic',
    Controller: 'Test',
    Adapter: 'None',
    'Acquisition tool': 'Offline test',
  }))
    await page.locator('.image-labels').getByLabel(key, { exact: true }).fill(text);
  await button('Create manifest').click();
  await expect(page.getByRole('alert')).toContainText('address');
  await page.getByLabel('Start address').fill('0x400');
  const creationStarted = performance.now();
  await button('Create manifest').click({ timeout: 30000 });
  await expect(button('Save manifest')).toBeVisible({ timeout: 20000 });
  console.log('4 MiB manifest via WebView2 (ms)', Math.round(performance.now() - creationStarted));
  await button('Save manifest').click();
  const emptyFile = join(root, 'empty.bin');
  await writeFile(emptyFile, Buffer.alloc(0));
  await page.locator('input[accept*=".hex"]').setInputFiles(emptyFile);
  await expect(page.getByRole('alert')).toContainText('nonempty');
  await expect(button('Save manifest')).toBeVisible();
  const manifest = join(downloads, 'wraith-' + sha.slice(0, 12) + '.manifest.json');
  await expect
    .poll(
      async () =>
        readFile(manifest, 'utf8')
          .then((t) => t.length)
          .catch(() => 0),
      { timeout: 10000 },
    )
    .toBeGreaterThan(0);
  await button('Close manifest').click();
  await upload('Open manifest', manifest);
  await upload('Verify image', filename);
  await expect(page.getByText('Image matches manifest')).toBeVisible({ timeout: 20000 });
  const shorter = join(root, 'shorter.bin');
  await writeFile(shorter, image.subarray(0, 32));
  await upload('Verify image', shorter);
  await expect(page.getByText('Image differs from manifest')).toBeVisible();
  await expect(page.getByText('Different regions · Image')).toBeVisible();
  await page.getByText('Image differs from manifest').scrollIntoViewIfNeeded();
  await picture('verification');
  console.log('PASS native 4 MiB packet, explicit coverage, manifest round trip and truncation');
  const fixture = JSON.parse(await readFile(resolve('src', 'diagnostics', 'table.json'), 'utf8'));
  const def = join(root, 'example.definition.json');
  const bin = join(root, 'example.bin');
  await writeFile(def, JSON.stringify(fixture.args.definition));
  await writeFile(bin, Buffer.from(fixture.args.bytes));
  await upload('Open table definition', def);
  await expect(page.getByRole('alert')).toContainText('differs from the definition');
  await page.locator('input[accept*=".hex"]').setInputFiles(bin);
  await expect(page.getByText(fixture.args.definition.imageSha256, { exact: true })).toBeVisible();
  await upload('Open table definition', def);
  await expect(page.getByRole('table', { name: 'Decoded table values' })).toBeVisible();
  await expect(page.locator('.decoded-scroll td button')).toHaveCount(108);
  await page.locator('.decoded-scroll td button').nth(14).click();
  await expect(page.locator('.decoded-values [role=status]')).toContainText('0x26');
  await button('Preview JSON').click();
  const previewPath = join(downloads, 'wraith-preview.json');
  await expect
    .poll(async () =>
      readFile(previewPath, 'utf8')
        .then((t) => t.length)
        .catch(() => 0),
    )
    .toBeGreaterThan(0);
  assert.deepEqual(JSON.parse(await readFile(previewPath, 'utf8')), fixture.preview);
  await picture('decoded');
  console.log('PASS definition identity, linked cell selection, desktop decode matches CLI');
  await nav('AI & tests').click();
  await expect(page.getByLabel('MCP settings')).toHaveValue(/^\[mcp_servers.wraith\]/);
  await page.getByLabel('Client settings').selectOption('json');
  await expect
    .poll(
      async () =>
        JSON.parse(await page.getByLabel('MCP settings').inputValue()).mcpServers.wraith.command,
    )
    .toBe(cli);
  assert.deepEqual(
    JSON.parse(await page.getByLabel('MCP settings').inputValue()).mcpServers.wraith.args,
    ['mcp', '--demo-log'],
  );
  await page
    .locator('.assistant-setup')
    .evaluate((section) => section.scrollIntoView({ block: 'center' }));
  await picture('assistant');
  await page.getByLabel('Request example').selectOption('obd.review');
  const request = JSON.parse(await page.getByLabel('CLI JSON request').inputValue());
  assert.equal(JSON.parse(runCli(request.command, request.args)).result.status, 'failed');
  await expect(button('Export session plan')).toBeEnabled();
  console.log('PASS review handoff to CLI and session plan');
  const demo = JSON.parse(runCli('project.create_demo', {})).result;
  await page.keyboard.press('Control+s');
  const projectPath = await verified(/^wraith-project-\d+\.wraith\.json$/);
  await expect(page.getByText(/Project saved to/).first()).toBeVisible();
  assert.deepEqual(JSON.parse(await readFile(projectPath, 'utf8')), demo.project);
  const proposal = JSON.parse(
    runCli('map.patch', {
      project: demo.project,
      mapId: 've-primary',
      changes: [
        { row: 0, col: 0, value: 62.5 },
        { row: 4, col: 5, value: 51.248178375505404 },
      ],
    }),
  ).result.proposal;
  const panel = page.locator('.proposal-review');
  const field = page.getByLabel('Proposal JSON');
  const bad = structuredClone(proposal);
  bad.changes[0].previous += 1;
  await field.fill(JSON.stringify(bad));
  await button('Review proposal').click();
  await expect(panel.getByRole('alert')).toContainText('fingerprints');
  const path = join(root, 'checked.proposal.json');
  await writeFile(path, JSON.stringify(proposal));
  await upload('Proposal file', path);
  await expect(field).toHaveValue(JSON.stringify(proposal));
  await button('Review proposal').click();
  await expect(panel.getByRole('table')).toContainText('51.248178375505404');
  await expect(panel.getByRole('status')).toContainText('2 of 2');
  await panel.evaluate((section) => section.scrollIntoView({ block: 'center' }));
  await picture('proposal');
  const edits = page.locator('.status-edits');
  await expect(edits).toContainText('0 changed');
  await button('Apply to demo').click();
  await expect(edits).toContainText('1 edit · 2 changed');
  await page.keyboard.press('Control+z');
  await expect(edits).toContainText('0 changed');
  await page.keyboard.press('Control+y');
  await expect(edits).toContainText('2 changed');
  await nav('AI & tests').click();
  await field.fill(JSON.stringify(proposal));
  await button('Review proposal').click();
  await expect(panel.getByRole('alert')).toContainText('starting revision');
  await expect(button('Apply to demo')).toHaveCount(0);
  await button('Undo').click();
  await expect(edits).toContainText('0 changed');
  console.log(
    'PASS proposal import, integrity checks, explicit apply, undo, redo and stale revision rejection',
  );
  // Close only the test process we created. CloseMainWindow posts a genuine
  // window close request, so this also verifies the native Tauri event wiring.
  await button('Redo').click();
  await expect(edits).toContainText('2 changed');
  function requestClose() {
    assert.equal(app.exitCode, null);
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        [
          '$ErrorActionPreference="Stop"',
          '$testApp=Get-Process -Id ' + app.pid,
          'if($testApp.Path -ne $env:WRAITH_TEST_EXE){throw "Process changed"}',
          'if(-not $testApp.CloseMainWindow()){throw "Close request failed"}',
        ].join('\n'),
      ],
      { windowsHide: true, timeout: 10000, env: { ...process.env, WRAITH_TEST_EXE: desktop } },
    );
  }
  requestClose();
  await expect(page.getByRole('dialog')).toContainText('open project has changes');
  await button('Keep working').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(edits).toContainText('2 changed');
  requestClose();
  await expect(page.getByRole('dialog')).toBeVisible();
  await button('Discard and close')
    .click()
    .catch((error) => {
      if (!page.isClosed()) throw error;
    });
  await expect.poll(() => app.exitCode, { timeout: 12000 }).toBe(0);
  console.log('PASS native close guard protected an unsaved edit, then allowed explicit discard');
  assert.deepEqual(failures, []);
}

try {
  await main();
  if (!reviewOnly) {
    for (const mode of [
      'valid',
      'invalid',
      'snapshot',
      'snapshot-prefix',
      'snapshot-bad',
      'snapshot-extra',
      'codes',
      'codes-bad',
      ...(process.env.WRAITH_DESK_FIXTURE ? ['desk'] : []),
    ])
      execFileSync(process.execPath, [fileURLToPath(import.meta.url)], {
        stdio: 'inherit',
        windowsHide: true,
        timeout: 60000,
        env: { ...process.env, WRAITH_TEST_REVIEW_ONLY: mode },
      });
    console.log('Desktop smoke test passed · no physical adapters accessed');
  }
} catch (error) {
  if (page) {
    await picture('failed').catch(() => {});
    console.error(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-1300),
    );
  }
  throw error;
} finally {
  await browser?.close().catch(() => {});
  if (app.exitCode === null) app.kill();
  if (app.exitCode === null)
    await Promise.race([new Promise((resolve) => app.once('exit', resolve)), delay(3000)]);
  const local = relative(tmpdir(), root);
  if (/^wraith-check-[a-zA-Z0-9]+$/.test(local)) {
    await rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 }).catch((e) =>
      console.warn('Could not clean test profile', e.message),
    );
  }
}
