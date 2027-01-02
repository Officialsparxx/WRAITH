import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import examples from '../../src/diagnostics/examples.json' with { type: 'json' };
import fixture from '../../src/diagnostics/table.json' with { type: 'json' };
import { createDemoProject } from '../../src/domain';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const nav = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('button', { name, exact: true });
const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const failures: string[] = [];
  errors.set(page, failures);
  page.on('pageerror', (e) => failures.push(e.message));
});
test.afterEach(async ({ page }) => {
  expect(errors.get(page)).toEqual([]);
});

async function download(page: Page, name: string) {
  const [result] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
  return readFile(await result.path(), 'utf8');
}

async function noOverflow(page: Page) {
  const widths = await page.evaluate(() =>
    [
      document.body,
      ...document.querySelectorAll(
        '.view-scroll,.view-inner,.diag-panel,.diag-session,.diag-chart-row',
      ),
    ]
      .filter((node) => node.scrollWidth > node.clientWidth + 2)
      .map((node) => [node.className, node.clientWidth, node.scrollWidth]),
  );
  expect(widths).toEqual([]);
}

test('ID rehearsal distinguishes unavailable support, silence and a truncated reply', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'Vehicle').click();
  const panel = page.getByRole('region', { name: 'Calibration ID rehearsal' });
  await button(page, 'Try ID check').click();
  await expect(panel.getByRole('status')).toContainText('WRAITH-DEMO-0001');
  await expect(panel.getByRole('status')).toContainText('0900 · 0903 · 0904');
  for (const [value, expected] of [
    ['vpw-unadvertised', 'Required fields not advertised'],
    ['vpw-silent', 'No reply'],
  ]) {
    await page.getByLabel('Calibration example').selectOption(value);
    await button(page, 'Try ID check').click();
    await expect(panel.getByRole('status')).toContainText(expected);
    await expect(panel.getByRole('status')).not.toContainText('0903');
    await expect(panel.getByRole('status')).not.toContainText('WRAITH-DEMO-0001');
  }
  await page.getByLabel('Calibration example').selectOption('vpw-truncated');
  await button(page, 'Try ID check').click();
  await expect(panel.getByRole('status')).toHaveCount(0);
  await expect(panel.getByRole('alert')).toContainText('counts differ');
});

test('key-on rehearsal keeps zeros and shows only measured RPM and pressure pairs', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'Vehicle').click();
  await page.getByLabel('Scenario').selectOption('vpw-key-on');
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText('48 valid · 12 missing')).toBeVisible();
  await expect(page.locator('.diag-tile').first().locator('strong')).toHaveText('0 rpm');
  const table = page.getByRole('table', { name: /Cycles by engine speed/ });
  await expect(table.locator('button')).toHaveCount(1);
  await expect(table.locator('button')).toHaveText('12');
  await page.getByLabel('Show full range').check();
  await expect(table.locator('tbody td')).toHaveCount(196);
  const report = JSON.parse(await download(page, 'Review JSON'));
  expect(report.coverage.occupied[0].rpmLower).toBe(0);
  expect(report.channels.find((c: { pid: number }) => c.pid === 6).mean).toBeNull();
  await page.getByLabel('Scenario').selectOption('vpw-missing');
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText('3 missing pairs')).toBeVisible();
  const bins = await table.locator('button').allTextContents();
  expect(bins.reduce((n, c) => n + Number(c), 0)).toBe(9);
  await table.locator('button').last().click();
  await expect(table.locator('button').last()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.coverage-readout')).toContainText('Largest separation');
  await noOverflow(page);
});

test('offline preview keeps scripted measurements, exports and map simulation separate', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'Vehicle').click();
  await expect(button(page, 'Scan for adapters')).toHaveCount(0);
  await expect(page.getByText(/check-obd\.ps1/)).toHaveCount(0);
  await expect(page.getByText(/CmeRto USB/)).toBeVisible();
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText('60 valid · 0 missing')).toBeVisible();
  await expect(page.getByText(/Skipped unsupported channels/)).toContainText(
    'Control module voltage',
  );
  await expect(page.getByRole('img', { name: /Engine speed, 12 valid readings/ })).toBeVisible();
  expect(JSON.parse(await download(page, 'Log JSON'))).toEqual(examples.vpw.log);
  expect(JSON.parse(await download(page, 'Review JSON'))).toEqual(examples.vpw.report);
  const csv = await download(page, 'CSV');
  expect(csv.trim().split(/\r?\n/)).toHaveLength(61);
  const stream = (await download(page, 'NDJSON'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).event);
  expect(stream).toHaveLength(62);
  expect(stream.at(-1).type).toBe('session_end');
  await page.screenshot({ path: 'artifacts/browser/live.png' });
  await button(page, 'Map simulation').click();
  await button(page, 'Run simulation').click();
  await expect(button(page, 'Pause simulation')).toBeVisible();
  await button(page, 'Diagnostics').click();
  await expect(page.getByText('60 valid · 0 missing')).toBeVisible();
  await button(page, 'Map simulation').click();
  await expect(button(page, 'Run simulation')).toBeVisible();
  await button(page, 'Diagnostics').click();
  await page.getByLabel('Scenario').selectOption('vpw-missing');
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText(/valid · [1-9]\d* missing/)).toBeVisible();
  const missing = examples['vpw-missing'].log.observations.find((o) => o.value === null)!;
  await page.locator('.diag-tile').filter({ hasText: missing.name }).click();
  await expect(page.getByText(/Dashed markers/)).toBeVisible();
  const gapCount = examples['vpw-missing'].log.observations.filter(
    (o) => o.pid === missing.pid && o.value === null,
  ).length;
  await expect(page.locator('.diag-chart line[stroke-dasharray]')).toHaveCount(gapCount);
  await expect(page.locator('.diag-chart polyline')).toHaveCount(2);
  await page.getByLabel('Recent sessions').selectOption('0');
  await expect(page.getByText('60 valid · 0 missing')).toBeVisible();
  await noOverflow(page);
});

test('multiple responders require a choice and failure preserves only valid prior observations', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'Live data').click();
  await page.getByLabel('Scenario').selectOption('vpw-multiple');
  await button(page, 'Run rehearsal').click();
  await expect(page.getByRole('alert')).toContainText('ambiguous ecu');
  await expect(button(page, 'Run rehearsal')).toBeDisabled();
  await page.getByLabel('Replay ECU').selectOption('18');
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText('J1850 VPW · ECU 0x18')).toBeVisible();
  await page.getByLabel('Scenario').selectOption('vpw-corrupt');
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText('Failed', { exact: true })).toBeVisible();
  await expect(page.getByText('3 valid · 0 missing')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('checksum');
  expect(JSON.parse(await download(page, 'Log JSON')).summary.complete).toBe(false);
  await page.getByLabel('Scenario').selectOption('vpw-reset');
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText('4 valid · 0 missing')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('low-voltage reset');
  const resetLog = JSON.parse(await download(page, 'Log JSON'));
  expect(resetLog.summary.issue.adapterAlert).toBe('low_voltage_reset');
  const resetReview = JSON.parse(await download(page, 'Review JSON'));
  expect(resetReview.adapterAlert).toBe('low_voltage_reset');
  expect(resetReview.complete).toBe(false);
  await page.getByLabel('Scenario').selectOption('can');
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText(/CAN · 11-bit · 500 kbit\/s · ECU 0x7E8/)).toBeVisible();
});

test('offline status distinguishes a zero count, absent codes and CAN support', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'Vehicle').click();
  const choose = page.getByLabel('Status example');
  const check = button(page, 'Try status check');
  const result = page.getByRole('region', { name: 'Emissions result' });
  await check.click();
  await expect(result).toContainText('P0133');
  await expect(result).toContainText('P0443');
  await expect(result).toContainText('6 / 7');
  const report = JSON.parse(await download(page, 'Save example status'));
  expect(report.codesCleared).toBe(false);
  expect(report.requests).toEqual(['0101', '03']);
  for (const [key, description] of [
    ['vpw-zero', 'Zero confirmed'],
    ['vpw-missing', 'no reply'],
    ['can', 'unavailable on CAN'],
  ]) {
    await choose.selectOption(key);
    await expect(result).toBeHidden();
    await check.click();
    await expect(result).toContainText(description);
    await expect(result).not.toContainText('P0133');
    await expect(result).toContainText('Scripted example');
  }
  await noOverflow(page);
});

test('fingerprint comparison handles damaged files and planning examples stay local', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'Files').click();
  const file = {
    name: 'test.bin',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('abc'),
  };
  const picker = page.locator('input[accept*=".hex"]');
  await picker.setInputFiles(file);
  await expect(page.getByText(/ba7816bf8f01cfea/)).toBeVisible();
  const compare = page.locator('input[aria-label="Compare second image"]');
  await compare.setInputFiles(file);
  await expect(page.getByText('File fingerprints match')).toBeVisible();
  await compare.setInputFiles({ ...file, buffer: Buffer.from('abd') });
  await expect(page.getByText('File fingerprints differ')).toBeVisible();
  await picker.setInputFiles({ ...file, buffer: Buffer.alloc(0) });
  await expect(page.getByRole('alert')).toContainText('nonempty');
  await expect(page.getByText(/ba7816bf8f01cfea/)).toBeVisible();
  await expect(page.getByText('File fingerprints differ')).toBeVisible();
  await nav(page, 'Live data').click();
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText('60 valid · 0 missing')).toBeVisible();
  await page.locator('nav .rail-item').filter({ hasText: /AI/ }).click();
  await page.getByLabel('Request example').selectOption('obd.review');
  const request = JSON.parse(await page.getByLabel('CLI JSON request').inputValue());
  expect(request.command).toBe('obd.review');
  expect(JSON.parse(request.args.text)).toEqual(examples.vpw.log);
  await page.getByLabel('Request example').selectOption('firmware.read_plan');
  expect(JSON.parse(await download(page, 'Download request.json')).args.target).toBe(
    'buick-riviera-1997-l67',
  );
});

test('distinguishes setup failures without disrupting a prior session or exporting device details', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'Vehicle').click();
  await button(page, 'Run rehearsal').click();
  await expect(page.getByText('60 valid · 0 missing')).toBeVisible();
  for (const [scenario, command, alert] of [
    ['adapter-silent', 'ATZ', undefined],
    ['vpw-rejected', 'ATTP2', 'unrecognized_command'],
    ['vpw-no-ecu', '0100', undefined],
    ['vpw-bus-busy', '0100', 'bus_busy'],
  ] as const) {
    await page.getByLabel('Scenario').selectOption(scenario);
    await button(page, 'Run rehearsal').click();
    await expect(page.getByRole('alert')).toContainText(command);
    const report = JSON.parse(await download(page, 'Save issue report'));
    expect(report.provenance).toEqual('scripted-replay');
    expect(report.scenario).toEqual(scenario);
    expect(report.adapterCommand).toEqual(command);
    expect(report.adapterAlert).toBe(alert);
    if (alert === 'bus_busy') expect(report.suggestion).toContain('idle bus');
    if (alert === 'unrecognized_command') expect(report.suggestion).toContain('did not understand');
    expect(report.settings).toBeUndefined();
    expect(report.message).toBeUndefined();
    await expect(page.getByText('60 valid · 0 missing')).toBeVisible();
  }
});

test('generates reviewable MCP settings without launching an assistant or selecting log files automatically', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'AI & tests').click();
  const settings = page.getByLabel('MCP settings');
  expect(await settings.inputValue()).toEqual(
    '[mcp_servers.wraith]\ncommand = "wraith"\nargs = ["mcp","--demo-log"]\n',
  );
  await page.getByLabel('Log to share').selectOption('log');
  await expect(button(page, 'Download settings')).toBeDisabled();
  await page.getByLabel('Log file').fill('relative path.json');
  await expect(button(page, 'Download settings')).toBeDisabled();
  const path = 'C:\\Data Folder\\saved session.ndjson';
  const project = 'C:\\Data Folder\\project.wraith.json';
  await page.getByLabel('Log file').fill(path);
  await page.getByLabel('Synthetic project file').fill(project);
  expect((await settings.inputValue()).includes(JSON.stringify(path))).toBe(true);
  await page.getByLabel('Client settings').selectOption('json');
  const config = JSON.parse(await download(page, 'Download settings'));
  expect(config.mcpServers.wraith).toEqual({
    command: 'wraith',
    args: ['mcp', '--log', path, '--project', project],
  });
  await page.getByLabel('Log to share').selectOption('none');
  expect(JSON.parse(await settings.inputValue()).mcpServers.wraith.args).toEqual([
    'mcp',
    '--project',
    project,
  ]);
  const emissions = page.getByLabel('Emissions status JSON');
  await emissions.fill('report.json');
  await expect(button(page, 'Download settings')).toBeDisabled();
  const report = 'C:\\Data Folder\\status.json';
  await emissions.fill(report);
  expect(JSON.parse(await settings.inputValue()).mcpServers.wraith.args).toEqual([
    'mcp',
    '--project',
    project,
    '--status',
    report,
  ]);
  await emissions.fill('');
  const discovery = page.getByLabel('Discovery JSON');
  await discovery.fill('local-report.json');
  await expect(button(page, 'Download settings')).toBeDisabled();
  const saved = 'C:\\Data Folder\\discovery.json';
  await discovery.fill(saved);
  expect(JSON.parse(await settings.inputValue()).mcpServers.wraith.args).toEqual([
    'mcp',
    '--project',
    project,
    '--discovery',
    saved,
  ]);
  await discovery.fill('');
  await page.getByLabel('Log to share').selectOption('demo');
  expect(JSON.parse(await settings.inputValue()).mcpServers.wraith.args).toEqual([
    'mcp',
    '--demo-log',
    '--project',
    project,
  ]);
  await noOverflow(page);
});

test('table preview has exact source bytes and linked values without changing the editor', async ({
  page,
}) => {
  await page.goto('/');
  await nav(page, 'Files').click();
  await button(page, 'Try example table').click();
  await expect(page.locator('.decoded-scroll td button')).toHaveCount(108);
  await expect(page.locator('.decoded-values [role=status]')).toContainText('8.75 index');
  await page.locator('.decoded-scroll td button').nth(14).click();
  await expect(page.locator('.decoded-values [role=status]')).toContainText(
    '0x26 · C8 FF → 53 index',
  );
  await expect(
    page.locator('.decoded-grid canvas,.decoded-grid .surface-unavailable').first(),
  ).toBeVisible();
  expect(JSON.parse(await download(page, 'Preview JSON'))).toEqual(fixture.preview);
  expect(JSON.parse(await download(page, 'Example definition'))).toEqual(fixture.args.definition);
  await noOverflow(page);
  await nav(page, 'Calibrate').click();
  await expect(page.locator('.unsaved')).toHaveCount(0);
});

test('rejects misaligned comparisons and restores the correct baseline on undo', async ({
  page,
}) => {
  await page.goto('/');
  const project = createDemoProject();
  project.maps[0].id = '__proto__';
  project.name = 'Imported table';
  const file = (name: string) => ({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(project)),
  });
  const inputs = page.locator('input[accept=".json,application/json"].visually-hidden');
  await inputs.first().setInputFiles(file('valid.json'));
  await expect(page.locator('.project-text strong')).toHaveText('Imported table');
  const cell = page.getByRole('gridcell').first();
  await cell.dblclick();
  await page.getByLabel(/New value for/).fill('77.25');
  await page.getByLabel(/New value for/).press('Enter');
  await expect(page.locator('.unsaved')).toBeVisible();
  await expect(page.locator('.status-edits')).toContainText('1 changed');
  for (const map of project.maps) map.xAxis.values[0] -= 1;
  await inputs.nth(1).setInputFiles(file('other.json'));
  await expect(page.getByRole('alert')).toContainText('No compatible tables');
  await button(page, 'Undo').click();
  await expect(page.locator('.unsaved')).toHaveCount(0);
  await button(page, 'Undo').click();
  await expect(page.locator('.project-text strong')).toHaveText(createDemoProject().name);
  await expect(page.locator('.unsaved')).toHaveCount(0);
  await expect(page.locator('.status-edits')).toContainText('0 changed');
  await button(page, 'Redo').click();
  await expect(page.locator('.project-text strong')).toHaveText('Imported table');
  await expect(page.locator('.status-edits')).toContainText('0 changed');
});

test('short laptop layouts keep both panes visible and the selected cell clear of sticky headers', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1092, height: 520 });
  await page.goto('/');
  const grid = page.getByRole('grid');
  const surface = page.locator('.workbench .surface-pane');
  await expect(surface.locator('canvas')).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [
    [1092, 520],
    [900, 440],
    [1024, 600],
    [1280, 620],
    [1366, 658],
    [1000, 740],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(surface).toBeInViewport({ ratio: 0.99 });
    await expect(grid).toBeInViewport({ ratio: 0.99 });
    const area = await surface.boundingBox();
    expect(area?.width).toBeGreaterThan(240);
    expect(area?.height).toBeGreaterThanOrEqual(180);
    await expect(page.locator('.workbench-foot')).toBeInViewport({ ratio: 0.99 });
    expect(
      await page.locator('.workbench').evaluate((el) => el.scrollHeight - el.clientHeight),
    ).toBeLessThanOrEqual(1);
    for (const key of ['Control+End', 'Control+Home']) {
      await grid.press(key);
      await expect
        .poll(() =>
          grid.evaluate((el) => {
            const active = document.getElementById(el.getAttribute('aria-activedescendant')!)!;
            const rect = active.getBoundingClientRect();
            const corner = el.querySelector('th.corner')!.getBoundingClientRect();
            const bounds = el.getBoundingClientRect();
            return (
              rect.top >= corner.bottom - 1 &&
              rect.left >= corner.right - 1 &&
              rect.bottom <= bounds.top + el.clientHeight + 1 &&
              rect.right <= bounds.left + el.clientWidth + 1
            );
          }),
        )
        .toBe(true);
    }
    await noOverflow(page);
  }
  await page.setViewportSize({ width: 800, height: 440 });
  await button(page, 'Table').click();
  await expect(grid).toBeVisible();
  await button(page, '3D').click();
  await expect(surface).toBeVisible();
  await button(page, 'Split').click();
  await expect(grid).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await nav(page, 'Files').click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await nav(page, 'Calibrate').click();
  await expect(page.locator('.workbench-title h1')).toBeInViewport();
  await noOverflow(page);
});

for (const [width, height] of [
  [1000, 700],
  [390, 844],
]) {
  test('diagnostics layout ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await nav(page, 'Vehicle').click();
    await noOverflow(page);
    await button(page, 'Run rehearsal').click();
    await expect(page.getByText('60 valid · 0 missing')).toBeVisible();
    await noOverflow(page);
    await page.screenshot({ path: 'artifacts/browser/live-' + width + '.png' });
  });
}
