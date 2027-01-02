import { expect, test, type Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { scopeExample } from '../../src/diagnostics/linkScope';

const url = pathToFileURL(
  join(process.env.WRAITH_BIN_DIR ?? 'artifacts', 'WRAITH-Diagnostics.html'),
).href;
const health =
  '# rev-c\t2027-01-01T11:29:00-06:00\t' +
  'a'.repeat(64) +
  '\trest_mV=0\nesp_seconds\tedges\thigh_ms\tdropped_total\n';
const data = 'milliseconds\tbytes\tresult\n';
const message = '1003\t48 6B 10 41 00 08 10 80 00 BB\tgood\n';
async function download(page: Page, name: string) {
  const saved = page.waitForEvent('download');
  await page.getByRole('button', { name }).click();
  const file = await saved;
  return await readFile(await file.path(), 'utf8');
}

test('offline HTML starts with no network, native bridge or device. Review, filter and export locally', async ({
  page,
}) => {
  const failures: string[] = [];
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) failures.push(r.url());
  });
  page.on('pageerror', (e) => failures.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') failures.push(msg.text());
  });
  await page.context().setOffline(true);
  await page.goto(url);
  await page.getByRole('button', { name: 'Run offline checks' }).click();
  await expect(page.getByText('8 of 8 passed · software only')).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Send 01 00|Check adapter|Load last ELM/ }),
  ).toHaveCount(0);
  await page
    .getByLabel('Passive listener logs')
    .getByRole('button', { name: 'Inspect example' })
    .click();
  const view = page.getByRole('region', { name: 'VPW frame review' });
  await expect(view.locator('tbody tr')).toHaveCount(11);
  await view.getByLabel('Frame source').selectOption('18');
  await view.getByLabel('Search frames').fill('410c');
  await expect(view.locator('tbody tr')).toHaveCount(1);
  await expect(view.locator('tbody')).toContainText('1000 rpm');
  const summary = await download(page, 'Counts only');
  expect(summary).not.toMatch(/48 6B|P0300|1000|0x10/);
  expect(JSON.parse(summary)).toMatchObject({
    origin: 'example',
    discoverySources: 2,
    hardwareVerified: false,
  });
  const raw = await download(page, 'All frames');
  expect(raw.trim().split('\n')).toHaveLength(12);
  expect(raw).toContain('48 6B 10 41 00 08 10 80 00 BA');
  await page.getByRole('button', { name: 'Dismiss capture' }).click();
  await page.getByText('VPW frame file or pasted bytes').click();
  const archive = page.getByLabel('Imported VPW frames');
  async function choose(content: string) {
    await archive.getByLabel('VPW frame export').setInputFiles({
      name: 'traffic.ndjson',
      mimeType: 'application/x-ndjson',
      buffer: Buffer.from(content),
    });
  }
  await choose(raw);
  await expect(archive.locator('tbody tr')).toHaveCount(11);
  await expect(archive).toContainText('Synthetic example');
  await choose(raw.replace('"source":"10"', '"source":"11"'));
  await expect(archive.getByRole('alert')).toContainText('disagree');
  await expect(archive.locator('tbody tr')).toHaveCount(0);
  await archive.getByRole('textbox').fill('48 6B 10 41 00 08 10 80 00 BB\n486B10410008108000BA');
  await archive.getByRole('button', { name: 'Inspect pasted frames' }).click();
  await expect(archive.locator('tbody tr')).toHaveCount(2);
  await expect(archive).toContainText('CRC mismatch');
  await expect(archive).toContainText('Manually supplied bytes');
  await expect(archive.locator('.vpw-discovery')).toContainText('source 0x10');
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  expect(failures).toEqual([]);
});

test('field review separates local scope measurements, pulse clipping and simulated recovery', async ({
  page,
}) => {
  await page.goto(url);
  await page.getByText('WRAITH-Link input scope').click();
  const scope = page.getByLabel('Input scope review');
  await scope.getByLabel('SCOPE capture file').setInputFiles({
    name: 'synthetic.scope.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(scopeExample('reply')),
  });
  await expect(scope).toContainText('window indices 128');
  await expect(scope).toContainText('source 0x10');
  await scope.getByRole('button', { name: 'Zoom to cursor' }).click();
  await expect(scope.getByLabel('Input sample')).toHaveAttribute('min', '64');
  await scope.getByLabel('Input example').selectOption('quiet');
  await scope.getByRole('button', { name: 'Inspect example' }).click();
  await expect(scope).toContainText('No qualifying pair');
  await expect(scope.getByLabel('VPW frame review')).toHaveCount(0);
  await page.getByText('WRAITH-Link pulse plot').click();
  await page.getByLabel('Pulse example').selectOption('clipped');
  await page.getByRole('button', { name: 'Plot example' }).click();
  await expect(page.getByLabel('GPIO10 pulse evidence')).toContainText('outside calibrated range');
  const csv = await download(page, 'Pulse CSV');
  expect(csv.trim().split('\n')).toHaveLength(385);
  expect(csv).toMatch(/synthetic,67,857\.6,\d+,,1\n/);
  await page.getByText('Write rehearsal').click();
  const mock = page.getByLabel('Write simulation');
  await mock.getByLabel('Exercise').selectOption('calibration');
  await mock.getByLabel('Simulated outcome').selectOption('interrupted');
  for (const name of [
    'Check mock baseline',
    'Apply in simulation',
    'Read mock state',
    'Restore mock baseline',
    'Verify reversal',
  ]) {
    await mock.getByRole('button', { name }).click();
  }
  await expect(mock).toContainText('Original state verified in simulation');
  const report = JSON.parse(await download(page, 'Save rehearsal'));
  expect(report).toMatchObject({
    phase: 'recovered',
    exercise: 'calibration',
    fault: 'interrupted',
    vehicleCommandsSent: 0,
  });
  expect(report.observed).toEqual(report.baseline);
  expect(report.proposed).not.toEqual(report.baseline);
});

test('file follow holds partial rows, flags stale evidence, captures manual markers and stops on a matching footer', async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(
    ({ health, data }) => {
      const state = { health: health + '1\t0\t0\t0\n', data };
      Object.assign(window, {
        state,
        showOpenFilePicker: async () => [
          {
            getFile: async () =>
              new File([state.health], 'listen-20270101-112900-123456.health.tsv'),
          },
          {
            getFile: async () => new File([state.data], 'listen-20270101-112900-123456.txt'),
          },
        ],
      });
    },
    { health, data },
  );
  await page.goto(url);
  await page.getByRole('button', { name: 'Follow growing files' }).click();
  const region = page.getByLabel('WRAITH-Link capture summary');
  await expect(region).toContainText('1 heartbeat');
  await page.clock.runFor(5200);
  await expect(page.getByText(/stale snapshot/)).toBeVisible();
  await page.evaluate((message) => {
    const w = window as unknown as { state: { data: string; health: string } };
    w.state.data += message;
    w.state.health += '2\t82\t2\t0';
  }, message);
  await page.clock.runFor(1000);
  await expect(page.getByText(/File update incomplete/)).toBeVisible();
  await expect(region).toContainText('No frames recorded');
  await page.evaluate(() => {
    (window as unknown as { state: { health: string } }).state.health += '\n';
  });
  await page.clock.runFor(1000);
  await expect(page.getByText(/Heartbeat advanced/)).toBeVisible();
  await expect(region).toContainText('2 heartbeats');
  await expect(page.getByLabel('VPW frame review')).toContainText('source 0x10');
  await page.getByText('Visit notes').click();
  await page.getByRole('combobox', { name: 'Event' }).selectOption({ label: 'Key on' });
  await page.getByLabel('Optional note').fill('Test only');
  await page.getByRole('button', { name: 'Mark event' }).click();
  const markers = JSON.parse(await download(page, 'Save private notes'));
  expect(markers.marks).toHaveLength(1);
  expect(markers.marks[0]).toMatchObject({
    event: 'Key on',
    note: 'Test only',
    latestFileSnapshot: { lastTick: 2, frames: 1, edges: 82 },
  });
  await page.evaluate(() => {
    (window as unknown as { state: { health: string } }).state.health +=
      '# stopped\tframes=1\tinvalid_serial=0\tmissing_ticks=0\n';
  });
  await page.clock.runFor(1000);
  await expect(page.getByText(/File follow finished/)).toBeVisible();
  await expect(region).toContainText('Recording stopped');
  await expect(page.getByRole('button', { name: 'Stop following' })).toHaveCount(0);
});
if (process.env.WRAITH_DETACHED_RX && process.env.WRAITH_DETACHED_SCOPE) {
  test('actual detached receiver and quiet scope evidence remain separate in the viewer', async ({
    page,
  }) => {
    await page.goto(url);
    await page.getByText('ELM serial transcript or RX log').click();
    await page.getByLabel('ELM transcript file').setInputFiles(process.env.WRAITH_DETACHED_RX!);
    const region = page.getByLabel('WRAITH-Link receiver stream');
    await expect(region).toContainText('0 serial bytes before stop · 9 closing bytes');
    await expect(region).toContainText('3.098 s · 0 frames');
    await expect(region).toContainText('Receiver acknowledged stop');
    await region.getByText(/Serial batches/).click();
    await expect(region).toContainText('STOPPED\\r>');
    await page.getByText('WRAITH-Link input scope').click();
    await page.getByLabel('SCOPE capture file').setInputFiles(process.env.WRAITH_DETACHED_SCOPE!);
    await expect(page.getByLabel('Input window evidence')).toContainText('No qualifying pair');
    await expect(page.getByLabel('Input window evidence')).toContainText('Peak 0 mV');
    await expect(page.getByLabel('VPW frame review')).toHaveCount(0);
  });
}
test('unfamiliar frames remain explorable by byte without a controller label', async ({ page }) => {
  await page.goto(url);
  const logs = page.getByLabel('Passive listener logs');
  await logs.getByLabel('Offline example').selectOption('raw');
  await logs.getByRole('button', { name: 'Inspect example' }).click();
  await logs.getByText('Compare byte changes').click();
  const table = page.getByLabel('Byte differences');
  await expect(table.locator('tbody tr')).toHaveCount(7);
  await table.getByRole('button', { name: 'Byte 6' }).click();
  await expect(logs).toContainText('Byte 6 · range 2–6 · 9 changes');
  await expect(table.locator('tbody tr').nth(5)).toContainText('00000100');
  const csv = await download(page, 'Save private byte CSV');
  expect(csv.trim().split('\n')).toHaveLength(91);
  expect(csv).toContain('example,false,1,150,6,2,28 99');
  await page.setViewportSize({ width: 390, height: 890 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('visit review inventories original files and compares changes without leaking names to counts', async ({
  page,
}) => {
  await page.context().setOffline(true);
  await page.goto(url);
  await page.getByText('Review visit files').click();
  const visit = page.getByLabel('Visit file review');
  await visit.getByRole('button', { name: 'Try visit example' }).click();
  await expect(visit).toContainText('3 files · 3 records · 2 flagged');
  await expect(visit).toContainText('No data beyond echo');
  await expect(visit).toContainText('Damaged or mismatched');
  await visit.getByLabel('Flagged only').check();
  await expect(visit.getByRole('listitem')).toHaveCount(2);
  const prefix = 'listen-20271125-213012-772400';
  const upload = (name: string, text: string) => ({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(text),
  });
  const files = (line: string) => [
    upload(
      prefix + '.health.tsv',
      health +
        '1\t0\t0\t0\n2\t0\t0\t0\n3\t0\t0\t0\n# stopped\tframes=1\tinvalid_serial=0\tmissing_ticks=0\n',
    ),
    upload(prefix + '.txt', data + line),
    upload('PERSONAL.scope.txt', scopeExample('quiet')),
  ];
  await visit.getByLabel('Visit recordings').setInputFiles(files(message));
  await expect(visit).toContainText('3 files · 2 records');
  await expect(visit).toContainText('PID 00 response bytes');
  await expect(visit).toContainText('2,343,750 local samples');
  const counts = await download(page, 'Save visit counts');
  expect(counts).not.toMatch(/PERSONAL|20271125|48 6B|SHA|sha256|\.txt|772400/);
  expect(JSON.parse(counts)).toMatchObject({
    entries: 2,
    declaredExamples: 0,
    hardwareVerified: false,
  });
  const inventory = await download(page, 'Save private inventory');
  expect(JSON.parse(inventory).entries[0].files[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  const prior = upload('earlier.json', inventory);
  await visit.getByLabel('Prior private visit inventory').setInputFiles(prior);
  await expect(visit).toContainText('3 matching files · 0 changed');
  await visit.getByLabel('Visit recordings').setInputFiles(files(message.replace('BB', 'BA')));
  await expect(visit).toContainText('No intact frames');
  await visit.getByLabel('Prior private visit inventory').setInputFiles(prior);
  await expect(visit).toContainText('2 matching files · 1 changed');
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 850 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await visit.getByRole('button', { name: 'Clear visit' }).click();
  await expect(visit).not.toContainText('PERSONAL');
});

test('one-query review displays exact raw outcomes and masks without enabling the adapter', async ({
  page,
}) => {
  await page.context().setOffline(true);
  await page.goto(url);
  const card = page.getByLabel('One-request file review');
  const result = card.getByLabel('PID 00 outcome', { exact: true });
  const picker = card.getByLabel('PID 00 result file');
  const pair =
    'PROBE READY 1 1234ABCD 0\nPROBE RESULT 1 1234ABCD 2 25 50 4750 82 5031 0 0 1 486B10410008108000BB\n';
  const open = (text: string, name = 'capture.probe.txt') =>
    picker.setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  await open(pair);
  await expect(result).toContainText('One-request attempt · unverified origin');
  await expect(result).toContainText('281 µs');
  await expect(result).toContainText('Support mask 08 10 80 00');
  await expect(result).toContainText('Source 0x10');
  await expect(result).toContainText('05 0C 11');
  await expect(result).toContainText('Engine speed');
  expect(await result.getByLabel('Raw PID 00 outcome').textContent()).toBe(pair);
  for (const width of [320, 390, 740, 1260]) {
    await page.setViewportSize({ width, height: 830 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await open(pair.replace('PROBE RESULT', 'FIXTURE RESULT'));
  await expect(result).toContainText('Invalid or incomplete PROBE');
  await expect(result).not.toContainText('Source 0x10');
  await open(pair, 'capture.fixture.txt');
  await expect(card.getByRole('alert')).toContainText('FIXTURE');
  await expect(result).toHaveCount(0);
  for (const [scenario, heading] of Object.entries({
    noEcho: 'No electrical echo',
    echo: 'Electrical echo only',
    crc: 'Invalid response',
    textEcho: 'echo or prompt',
    silent: 'No serial response',
  })) {
    await card.getByLabel('One-request example').selectOption(scenario);
    await card.getByRole('button', { name: 'Show one result' }).click();
    await expect(result).toContainText('Synthetic example');
    await expect(result).toContainText(heading);
    await expect(result).not.toContainText('Support mask');
  }
  await open(
    JSON.stringify({
      schemaVersion: 1,
      artifactType: 'wraith-vpw-check',
      hardwareVerified: false,
      latencyMs: 87,
      replies: [
        { source: '10', supportedPids: [5, 12, 17], frame: '48 6B 10 41 00 08 10 80 00 BB' },
      ],
    }),
    'one.json',
  );
  await expect(result).toContainText('87 ms');
  await expect(result).toContainText('Saved VPW check');
  await expect(result).not.toContainText('Detached boot');
  await expect(
    page.getByRole('button', { name: /Send 01 00|Check adapter|Scan for adapters/ }),
  ).toHaveCount(0);
});
if (process.env.WRAITH_PROBE_SAMPLES) {
  test('Link supplied six synthetic PROBE v1 files have the expected read-only results', async ({
    page,
  }) => {
    await page.goto(url);
    const target = page.getByLabel('PID 00 result file');
    const result = page.getByLabel('PID 00 outcome', { exact: true });
    for (const [slug, msg] of Object.entries({
      'match-281': '281 µs',
      match: '1250 µs',
      'no-echo': 'No electrical echo',
      'echo-only': 'Electrical echo only',
      'crc-error': 'CRC error',
      busy: 'Activity before transmission',
    })) {
      const name = join(process.env.WRAITH_PROBE_SAMPLES!, 'synthetic-' + slug + '.probe.txt');
      await target.setInputFiles(name);
      await expect(result).toContainText(msg);
      await expect(result).toContainText('unverified origin');
      const source = await readFile(name, 'utf8');
      expect(await result.getByLabel('Raw PID 00 outcome').textContent()).toBe(source);
      await expect(result.locator('.pid00-source')).toHaveCount(slug.startsWith('match') ? 1 : 0);
    }
  });
}

if (process.env.WRAITH_DESK_FIXTURE) {
  test('actual detached board echo stays separate from PROBE and never produces a PID list', async ({
    page,
  }) => {
    await page.goto(url);
    const filename = process.env.WRAITH_DESK_FIXTURE!;
    await page.getByLabel('PID 00 result file').setInputFiles(filename);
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
    await expect(view.locator('.pid00-source')).toHaveCount(0);
    expect(await view.getByLabel('Raw PID 00 outcome').textContent()).toBe(
      await readFile(filename, 'utf8'),
    );
    await view
      .getByLabel('Matching digital trace')
      .setInputFiles(filename.replace(/\.txt$/, '.log'));
    const compare = view.getByLabel('Digital edge comparison');
    for (const msg of [
      'Digital levels only · unverified origin',
      'Local request decoded · no later edges',
      'SEND · 50 edges',
      'LISTEN · 50 edges',
      '77 samples',
      '4749.738 µs',
      '2.075 µs',
      '3.975 µs',
      '0.000 µs to 2.750 µs',
    ])
      await expect(compare).toContainText(msg);
    await expect(compare.getByText('68 6A F1 01 00 17', { exact: true })).toHaveCount(2);
    await expect(compare.getByRole('img', { name: /Recorded digital levels/ })).toBeVisible();
    await compare.getByRole('button', { name: /LISTEN · 50/ }).click();
    await compare.getByRole('button', { name: 'Interval', exact: true }).click();
    await expect(compare).toContainText('Start · SOF · high');
    await compare.getByRole('button', { name: 'Next interval' }).click();
    await expect(compare).toContainText('Byte 1 · bit 7 = 0');
    await compare.getByText(/Measured widths/).click();
    await expect(compare.locator('tbody tr')).toHaveCount(49);
    for (const width of [320, 390, 740, 1260]) {
      await page.setViewportSize({ width, height: 840 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBe(width);
    }
    const csv = (await download(page, 'Save edge CSV')).trim().split('\n');
    expect(csv).toHaveLength(78);
    expect(csv[1]).toBe('FIXTURE,false,0,160,654,4.087500,0,0');
    expect(csv[2]).toBe('FIXTURE,false,1,160,1058,6.612500,0,1');
    for (const bad of ['wrong.timer.log', 'wrong.probe.log', 'wrong.txt']) {
      await view
        .getByLabel('Matching digital trace')
        .setInputFiles({ name: bad, mimeType: 'text/plain', buffer: Buffer.from('TIMER') });
      await expect(compare.getByRole('alert')).toContainText('.log');
      await expect(compare.getByRole('img')).toHaveCount(0);
      await expect(view.locator('.pid00-source')).toHaveCount(0);
      await expect(view).toContainText('Electrical echo only');
    }
    await page.getByText('Review visit files').click();
    await page.getByLabel('Visit recordings').setInputFiles(filename);
    const entry = page.getByLabel('Visit file review').getByRole('listitem');
    await expect(entry).toContainText('Detached experiment only');
    await expect(entry).toContainText('Local echo only');
    await expect(entry).not.toContainText('PID 00 response bytes');
  });
}

test('an optional digital file is paired only by the actual two lines and valid pin flags', async ({
  page,
}) => {
  await page.context().setOffline(true);
  await page.goto(url);
  const card = page.getByLabel('One-request file review');
  const target = card.getByLabel('PID 00 result file');
  const txt = 'PROBE READY 1 1234ABCD 0\nPROBE RESULT 1 1234ABCD -2 1 0 0 0 0 0 0 1 -\n';
  const [a, b] = txt.trim().split('\n');
  const log = [
    a,
    'PROBE CHECK 1 1234ABCD AAAAAAAA 0',
    b,
    'PROBE TRACE 1 1234ABCD 160 1 0',
    'E 0 80 1',
    'PROBE END 1 1234ABCD 1',
    '',
  ].join('\n');
  const file = (text: string, ext: string) => ({
    name: 'example.probe.' + ext,
    mimeType: 'text/plain',
    buffer: Buffer.from(text),
  });
  await target.setInputFiles(file(log, 'log'));
  await expect(card.getByRole('alert')).toContainText('Open a valid');
  await target.setInputFiles([file(log, 'log'), file(txt, 'txt')]);
  const graph = page.getByLabel('Digital edge comparison');
  await expect(card).toContainText('No electrical echo');
  await expect(graph).toContainText('No complete request established');
  await expect(graph).toContainText('LISTEN · 0 edges');
  for (const [alter, msg] of [
    [log.replace('E 0 80 1', 'E 0 80 4'), 'timer state'],
    [log.replace('ABCD -2', 'ABCD -3'), 'different READY or RESULT'],
  ]) {
    await card.getByLabel('Matching digital trace').setInputFiles(file(alter, 'log'));
    await expect(graph.getByRole('alert')).toContainText(msg);
    await expect(graph.locator('svg[role=img]')).toHaveCount(0);
    expect(await card.getByLabel('Raw PID 00 outcome').textContent()).toBe(txt);
  }
  await card.getByRole('button', { name: 'Show one result' }).click();
  await expect(graph).toHaveCount(0);
});

if (process.env.WRAITH_TRACE_PAIRS) {
  test('all compiled Link digital examples can be reviewed and a disputed response loses its mask', async ({
    page,
  }) => {
    await page.context().setOffline(true);
    await page.goto(url);
    const failed: string[] = [];
    page.on('pageerror', (e) => failed.push(e.message));
    const target = page.getByLabel('PID 00 result file');
    const graph = page.getByLabel('Digital edge comparison');
    const root = process.env.WRAITH_TRACE_PAIRS!;
    const files = (await readdir(root)).filter((f) =>
      /^synthetic-.+\.(probe|fixture)\.txt$/.test(f),
    );
    expect(files.length).toBeGreaterThanOrEqual(18);
    for (const file of files) {
      const name = join(root, file);
      await target.setInputFiles([name, name.replace(/\.txt$/, '.log')]);
      const truth = file.startsWith('synthetic-match.');
      await expect(graph).toContainText('Digital levels only · unverified origin');
      await expect(graph.getByRole('alert')).toHaveCount(0);
      await expect(page.locator('.pid00-source')).toHaveCount(truth ? 1 : 0);
      if (file.includes('-early.')) await expect(graph).toContainText('279.750 µs');
      if (file.includes('-crc.')) await expect(graph).toContainText('CRC failed');
      if (file.includes('-quiet.')) await expect(graph).toContainText('no later edges');
      if (truth) {
        await expect(graph).toContainText('captured response agree');
        await graph.getByRole('button', { name: /Later 1/ }).click();
        await graph.getByRole('button', { name: 'Interval', exact: true }).click();
        await expect(graph).toContainText('1 / 81');
      }
    }
    const good = join(root, 'synthetic-match.probe.txt');
    const bad = join(root, 'synthetic-crc.probe.log');
    const [a, b] = (await readFile(good, 'utf8')).trim().split(/\r?\n/);
    const changed = (await readFile(bad, 'utf8')).split(/\r?\n/);
    changed[0] = a;
    changed[2] = b;
    await target.setInputFiles(good);
    await page.getByLabel('Matching digital trace').setInputFiles({
      name: 'disputed.probe.log',
      mimeType: 'text/plain',
      buffer: Buffer.from(changed.join('\n')),
    });
    await expect(graph).toContainText('Response unconfirmed by the trace');
    await expect(page.locator('.pid00-source')).toHaveCount(0);
    await graph.getByRole('button', { name: 'Clear comparison' }).click();
    await expect(page.locator('.pid00-source')).toHaveCount(1);
    expect(failed).toEqual([]);
  });
}
