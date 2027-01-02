import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const url = pathToFileURL(
  join(process.env.WRAITH_BIN_DIR ?? 'artifacts', 'WRAITH-Diagnostics.html'),
).href;
const read = async (kind: string) =>
  JSON.parse(await readFile('src/diagnostics/synthetic-' + kind + '.json', 'utf8')) as Record<
    string,
    string
  >;
const upload = (name: string, text: string) => ({
  name,
  mimeType: 'text/plain',
  buffer: Buffer.from(text),
});
async function save(page: Page, button: string) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: button, exact: true }).click(),
  ]);
  return {
    name: download.suggestedFilename(),
    text: await readFile(await download.path(), 'utf8'),
  };
}
test('snapshot has one source, distinct states, original units, private exports and an atomic replacement', async ({
  page,
}) => {
  await page.context().setOffline(true);
  await page.goto(url + '#snapshot');
  const samples = await read('snapshots');
  const box = page.locator('#snapshot'),
    input = box.getByLabel('Snapshot TSV file');
  const row = (id: string) => box.locator('[data-pid="' + id + '"]');
  await input.setInputFiles(upload('renamed.snapshot.tsv', samples.all));
  await expect(box).toContainText('Synthetic snapshot · no vehicle');
  await expect(box).toContainText('7 of 7 supported monitors complete');
  await expect(row('10')).toContainText('0 g/s');
  await expect(row('13')).toContainText('B1S1 · B1S2');
  await expect(row('15')).toContainText('Trim unavailable');
  await box.getByRole('button', { name: 'US', exact: true }).click();
  await expect(row('05')).toContainText('69.8 °F');
  await expect(row('0B')).toContainText('14.36 psia');
  await row('05').getByRole('button').click();
  for (const s of ['48 6B 10 41 05 3D 5B', '68 6A F1 01 05 7E', '12816 µs', '21 °C'])
    await expect(row('05')).toContainText(s);
  await box.getByRole('button', { name: 'Exhaust' }).click();
  await expect(box.locator('.snap-row')).toHaveCount(3);
  const csv = await save(page, 'Snapshot CSV');
  expect(csv.name).toContain('synthetic');
  expect(csv.text.trimEnd().split('\n')).toHaveLength(18);
  expect(csv.text).toContain('"21","°C"');
  await input.setInputFiles(upload('synthetic-short.snapshot.tsv', samples.short));
  await expect(box.locator('.snap-row')).toHaveCount(17);
  await expect(box.locator('[data-recorded=false]')).toHaveCount(14);
  await expect(row('01').getByRole('button')).toBeDisabled();
  await expect(box).toContainText('Readiness unavailable');
  const json = await save(page, 'Private snapshot JSON');
  expect(JSON.parse(json.text)).toMatchObject({
    origin: 'synthetic',
    complete: false,
    hardwareVerified: false,
    recorded: 3,
  });
  await input.setInputFiles(upload('broken.snapshot.tsv', samples.all.slice(0, -1)));
  await expect(box.getByRole('alert')).toBeVisible();
  await expect(box.locator('.snap-result')).toHaveCount(0);
  await box.getByLabel('Synthetic rehearsal').selectOption('status');
  await box.getByRole('button', { name: 'Try snapshot' }).click();
  await expect(box).toContainText('7 of 8 supported monitors complete');
  await expect(row('14')).toContainText('Trim 0%');
  await expect(row('15')).toContainText('Trim 25%');
  await expect(row('01')).toContainText('MIL on');
  await box.getByRole('button', { name: 'Clear snapshot' }).click();
  await expect(box.locator('.snap-result')).toHaveCount(0);
});

test('Mode 03 shows one independent fragment and neither imports nor changes a status count', async ({
  page,
}) => {
  await page.context().setOffline(true);
  await page.goto(url + '#codes');
  const samples = await read('codes'),
    s = await read('snapshots');
  const box = page.locator('#codes'),
    input = box.getByLabel('Mode 03 TSV file');
  await page
    .getByLabel('Snapshot TSV file')
    .setInputFiles(upload('synthetic.snapshot.tsv', s.status));
  for (const [key, items] of [
    ['empty', []],
    ['one', ['P0300']],
    ['two', ['P1234', 'U0123']],
    ['three', ['C0002', 'B255A', 'P0026']],
  ] as const) {
    await input.setInputFiles(upload('renamed.codes.tsv', samples[key]));
    await expect(box).toContainText('Synthetic codes · no vehicle');
    await expect(box.getByRole('status')).toContainText(
      items.length ? items.join(' · ') : 'Padding only',
    );
    await expect(page.locator('#snapshot')).toContainText('2 confirmed codes');
    const saved = await save(page, 'Private code JSON');
    expect(saved.name).toContain('synthetic');
    expect(JSON.parse(saved.text)).toMatchObject({
      codes: items,
      hardwareVerified: false,
      completeListVerified: false,
      origin: 'synthetic',
    });
    await expect(box).toContainText('11711 µs');
  }
  await input.setInputFiles(upload('bad.codes.tsv', samples.one.replace('007A', '007B')));
  await expect(box.getByRole('alert')).toContainText('rejected');
  await expect(box.locator('.snap-result')).toHaveCount(0);
  await input.setInputFiles(upload('wrong.codes.tsv', s.status));
  await expect(box.getByRole('alert')).toBeVisible();
  await expect(page.locator('#snapshot')).toContainText('2 confirmed codes');
  await expect(page.getByRole('button', { name: /Send 01 00|Check adapter/ })).toHaveCount(0);
});

test('visit keeps snapshot and code results apart and fields fit small screens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 920 });
  await page.goto(url);
  const samples = await read('codes'),
    s = await read('snapshots');
  await page.getByLabel('Snapshot TSV file').setInputFiles(upload('synthetic.snapshot.tsv', s.all));
  await page.locator('#codes summary').click();
  await page.locator('#codes').getByRole('button', { name: 'Try code sample' }).click();
  await page.locator('.visit-review summary').first().click();
  await page
    .getByLabel('Visit recordings')
    .setInputFiles([
      upload('synthetic.snapshot.tsv', s.short),
      upload('one.codes.tsv', samples.one),
    ]);
  await expect(page.locator('.visit-review')).toContainText('2 files · 2 records · 1 flagged');
  await expect(page.locator('.visit-review')).toContainText('One stored-code reply fragment');
  await expect(page.locator('.visit-review')).toContainText('3 of 17 Mode 01 pairs');
  await expect(page.locator('#codes')).toContainText('P0300');
  for (const width of [320, 390, 760, 1210]) {
    await page.setViewportSize({ width, height: 920 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  }
});
