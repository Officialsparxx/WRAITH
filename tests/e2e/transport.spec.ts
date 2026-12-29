import { test, expect, type Page } from '@playwright/test';
import statuses from '../../src/diagnostics/status.json' with { type: 'json' };
import examples from '../../src/diagnostics/examples.json' with { type: 'json' };

// This mock exists only in Playwright's page, with no path to the Tauri
// executable or serial library. Reuse the measured shapes from the CLI.
async function prepare(
  page: Page,
  fault:
    | 'none'
    | 'lost'
    | 'cancel'
    | 'bad-source'
    | 'swapped'
    | 'drift'
    | 'reassigned'
    | 'reset'
    | 'busy' = 'none',
) {
  await page.addInitScript(
    ({ sample, fault, emissions }) => {
      const win = window as any;
      win.isTauri = true;
      win.calls = [];
      const callbacks = new Map<number, (event: unknown) => void>();
      let counter = 0;
      let stop: undefined | (() => void);
      const discovery = {
        ...sample.log.header.connection,
        port: 'COM_FAKE',
        adapterIdentity: 'Test ELM',
        responders: ['10', '18'],
      };
      let closeHandler: number | undefined;
      win.requestClose = () =>
        callbacks.get(closeHandler!)?.({ event: 'tauri://close-requested', id: 1 });
      win.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      win.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback(cb: (event: unknown) => void) {
          callbacks.set(++counter, cb);
          return counter;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        async invoke(name: string, args: any) {
          if (name === 'plugin:event|listen') {
            if (args.event !== 'tauri://close-requested')
              throw new Error('Unexpected listener ' + args.event);
            closeHandler = args.handler;
            return 1;
          }
          if (name === 'plugin:event|unlisten') return;
          win.calls.push(name);
          if (name === 'plugin:window|destroy') return;
          if (name === 'save_artifact') {
            if (win.failSave) throw new Error('Disk full');
            if (['adapter', 'discovery', 'emissions'].includes(args.kind)) {
              win.savedReport = { kind: args.kind, data: JSON.parse(args.text) };
              return 'Downloads/WRAITH/' + args.kind + '.json';
            }
            return (
              'Downloads/WRAITH/simulated-test.' + (args.kind === 'stream' ? 'ndjson' : 'json')
            );
          }
          if (name === 'list_adapters')
            return [
              {
                name: 'COM_FAKE',
                portFingerprint: 'a'.repeat(64),
                kind: 'usb',
                usbVid: '0000',
                usbPid: '0000',
                product: 'Virtual device',
              },
            ];
          if (args?.connection?.port && args.connection.expectedPortFingerprint !== 'a'.repeat(64))
            throw new Error('Missing port fingerprint');
          if (name === 'obd_adapter' && fault === 'reassigned')
            throw { code: 'port_changed', message: 'Metadata changed' };
          if (name === 'obd_adapter')
            return {
              port: 'COM_FAKE',
              adapterIdentity: 'Test ELM',
              vehicleQueriesSent: 0,
              resetBanner: 'Test ELM',
              notes: ['Scripted test only'],
              hardwareVerified: false,
              baudRate: 38400,
            };
          if (name === 'obd_probe') {
            if (args.expectedAdapterIdentity !== 'Test ELM')
              throw new Error('Adapter expectation missing');
            if (fault === 'swapped')
              throw {
                code: 'adapter_changed',
                message: 'Adapter changed',
                details: { adapterCommand: 'ATI' },
              };
            if (!args.connection.ecuSource)
              throw {
                code: 'ambiguous_ecu',
                message: 'Two modules',
                details: { responders: ['10', '18'] },
              };
            return discovery;
          }
          if (['obd_read', 'obd_log', 'obd_calibration_ids', 'obd_status'].includes(name)) {
            if (JSON.stringify(args.expectedDiscovery) !== JSON.stringify(discovery))
              throw new Error('Expected discovery missing');
            if (fault === 'drift')
              throw { code: 'discovery_changed', message: 'Discovery changed' };
            if (fault === 'busy')
              throw {
                code: 'adapter_status',
                message: 'Example fault · PRIVATE',
                details: { adapterCommand: '0100', adapterAlert: 'bus_busy' },
              };
          }
          if (name === 'obd_status')
            return { ...emissions, connection: discovery, provenance: 'vehicle-diagnostic' };
          if (name === 'obd_calibration_ids')
            return {
              connection: discovery,
              schemaVersion: 1,
              provenance: 'vehicle-diagnostic',
              status: 'reported',
              requests: ['0900', '0903', '0904'],
              supportedInfoTypes: [3, 4],
              messageCount: 4,
              calibrationIds: ['TEST-ONLY-001'],
              controllerIdentified: false,
              firmwareReadSupported: false,
              notes: ['Fixture identifier'],
            };
          if (name === 'obd_cancel') {
            stop?.();
            return true;
          }
          if (name === 'obd_review') {
            const log = JSON.parse(args.text);
            return [
              log,
              {
                ...sample.report,
                channels: sample.report.channels.filter((c) =>
                  log.header.activePids.includes(c.pid),
                ),
                warnings: ['UI test fixture only'],
              },
            ];
          }
          if (name === 'obd_log' || name === 'obd_read') {
            const config = args.config ?? {
              pids: args.pids,
              cycles: 1,
              intervalMs: 1000,
              maxDurationMs: 30000,
            };
            const header = {
              ...sample.log.header,
              provenance: 'vehicle-diagnostic',
              connection: discovery,
              config,
              activePids: config.pids,
              unsupportedPids: [],
            };
            const observations = sample.log.observations
              .filter((o) => o.cycle <= config.cycles && config.pids.includes(o.pid))
              .map((o, i) => ({ ...o, seq: i + 1 }));
            const summary = {
              ...sample.log.summary,
              completedCycles: config.cycles,
              observations: observations.length,
              elapsedMs: observations.at(-1)!.elapsedMs,
            };
            if (name === 'obd_read') return { header, observations, summary };
            const cb = callbacks.get(args.events.id)!;
            let index = 0;
            const send = (type: string, data: any) =>
              cb({ index: index++, message: { type, data } });
            send('session_start', header);
            send('observation', observations[0]);
            if (fault === 'reset') {
              const failed = {
                ...summary,
                complete: false,
                status: 'failed',
                observations: 1,
                completedCycles: 0,
                issue: {
                  code: 'adapter_status',
                  message: 'LV RESET',
                  adapterAlert: 'low_voltage_reset',
                },
              };
              send('session_end', failed);
              return failed;
            }
            if (fault === 'lost')
              throw { code: 'transport_closed', message: 'Test channel disconnected' };
            if (fault === 'bad-source') {
              send('observation', { ...observations[1], source: '18' });
              return summary;
            }
            if (fault === 'cancel') {
              await new Promise<void>((resolve) => {
                stop = resolve;
              });
              const partial = {
                ...summary,
                complete: false,
                status: 'cancelled',
                observations: 1,
                completedCycles: 0,
              };
              send('session_end', partial);
              return partial;
            }
            // The worker returns before the final channel delivery.
            setTimeout(() => {
              for (const o of observations.slice(1)) send('observation', o);
              send('session_end', summary);
            }, 150);
            return summary;
          }
          throw new Error('Unexpected operation ' + name);
        },
      };
    },
    { sample: examples.vpw, fault, emissions: statuses['vpw-codes'] },
  );
  await page.goto('/');
  await page.getByRole('navigation').getByRole('button', { name: 'Vehicle' }).click();
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function discover(page: Page) {
  await expect(button(page, 'Check adapter')).toBeDisabled();
  await button(page, 'Scan for adapters').click();
  await expect(button(page, 'Discover ECU')).toBeDisabled();
  await page.getByLabel('Serial port').selectOption('COM_FAKE');
  await expect(button(page, 'Discover ECU')).toBeDisabled();
  await button(page, 'Check adapter').click();
  await expect(page.getByText(/0 vehicle queries/)).toBeVisible();
  expect(await page.evaluate(() => (window as any).calls)).toEqual([
    'list_adapters',
    'obd_adapter',
  ]);
  await button(page, 'Discover ECU').click();
  await expect(page.getByRole('alert')).toContainText('Two modules');
  await expect(button(page, 'Discover ECU')).toBeDisabled();
  await page.getByLabel('Responding ECU').selectOption('10');
  await button(page, 'Discover ECU').click();
  await expect(page.getByText(/Last discovery/)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Control module voltage/ })).toBeDisabled();
  await expect(page.getByRole('checkbox', { name: /Engine speed/ })).toBeChecked();
}

test('explicit port and ECU choice, discovery invalidation and an independent single read', async ({
  page,
}) => {
  await prepare(page);
  await discover(page);
  await page.screenshot({ path: 'artifacts/browser/discovery.png' });
  expect(await page.evaluate(() => (window as any).calls)).not.toContain('obd_calibration_ids');
  expect(await page.evaluate(() => (window as any).calls)).not.toContain('obd_status');
  await page.getByText('Check engine light & readiness').click();
  await button(page, 'Read emissions status').click();
  await expect(page.getByText('P0133')).toBeVisible();
  await expect(page.getByText('Vehicle query')).toBeVisible();
  await expect(button(page, 'Save emissions status')).toBeVisible();
  await page.getByText('Optional calibration ID check').click();
  await button(page, 'Check calibration IDs').click();
  await expect(page.getByText('TEST-ONLY-001')).toBeVisible();
  await page.getByLabel('Cycles').fill('0');
  await expect(button(page, 'Start log')).toBeDisabled();
  await button(page, 'Read once').click();
  await expect(page.getByText('2 valid · 0 missing')).toBeVisible();
  await button(page, 'Set up diagnostics').click();
  await page.getByLabel('Baud rate').fill('9600');
  await expect(button(page, 'Discover ECU')).toBeDisabled();
  await expect(button(page, 'Read once')).toBeDisabled();
  await expect(page.getByText(/Last discovery/)).toHaveCount(0);
  await expect(page.getByText(/0 vehicle queries/)).toHaveCount(0);
  await expect(page.getByText('TEST-ONLY-001')).toHaveCount(0);
  await expect(page.getByText('P0133')).toHaveCount(0);
});

test('report saves are bound to the complete current snapshot and surface write errors', async ({
  page,
}) => {
  await prepare(page);
  await discover(page);
  await button(page, 'Save adapter check').click();
  await expect(page.getByText('Saved to Downloads/WRAITH/adapter.json')).toBeVisible();
  await button(page, 'Save discovery').click();
  await expect(page.getByText('Saved to Downloads/WRAITH/discovery.json')).toBeVisible();
  const saved = await page.evaluate(() => (window as any).savedReport);
  expect(saved.kind).toBe('discovery');
  expect(saved.data.schemaVersion).toBe(2);
  expect(saved.data.adapter.vehicleQueriesSent).toBe(0);
  expect(saved.data.discovery.rawSupportPayloads).toHaveLength(1);
  expect(JSON.stringify(saved.data)).not.toContain('expectedPortFingerprint');
  expect(saved.data.emissions).toBeNull();
  await page.getByText('Check engine light & readiness').click();
  await button(page, 'Read emissions status').click();
  await expect(page.getByText('Report changed. Save again to keep this version.')).toBeVisible();
  await expect(page.getByText('Saved to Downloads/WRAITH/discovery.json')).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).failSave = true;
  });
  await button(page, 'Save discovery').click();
  await expect(page.getByRole('alert')).toContainText('Disk full');
  await page.evaluate(() => {
    (window as any).failSave = false;
  });
  await button(page, 'Save discovery').click();
  await expect(page.getByText('Saved to Downloads/WRAITH/discovery.json')).toBeVisible();
  expect(
    (await page.evaluate(() => (window as any).savedReport)).data.emissions.confirmedCount,
  ).toBe(2);
  await button(page, 'Save emissions status').click();
  await expect(page.getByText('Saved to Downloads/WRAITH/emissions.json')).toBeVisible();
});

test('a reassigned COM port requires a fresh scan before any adapter commands', async ({
  page,
}) => {
  await prepare(page, 'reassigned');
  await button(page, 'Scan for adapters').click();
  await page.getByLabel('Serial port').selectOption('COM_FAKE');
  await button(page, 'Check adapter').click();
  await expect(page.getByRole('alert')).toContainText('port changed');
  await expect(page.getByLabel('Serial port')).toBeDisabled();
  await expect(button(page, 'Discover ECU')).toBeDisabled();
  const request = page.waitForEvent('download');
  await button(page, 'Save issue report').click();
  const file = await (await request).path();
  const { readFile } = await import('node:fs/promises');
  const report = await readFile(file, 'utf8');
  expect(report).not.toContain('COM_FAKE');
  expect(report).not.toContain('a'.repeat(64));
});

test('an adapter swap invalidates the earlier banner, and keeps an accurate private issue report', async ({
  page,
}) => {
  await prepare(page, 'swapped');
  await button(page, 'Scan for adapters').click();
  await page.getByLabel('Serial port').selectOption('COM_FAKE');
  await button(page, 'Check adapter').click();
  await expect(button(page, 'Save adapter check')).toBeVisible();
  await button(page, 'Discover ECU').click();
  await expect(page.getByRole('alert')).toContainText('adapter changed');
  await expect(button(page, 'Save adapter check')).toHaveCount(0);
  await expect(button(page, 'Discover ECU')).toBeDisabled();
  await expect(button(page, 'Read once')).toBeDisabled();
  await page.getByLabel('Scenario').selectOption('can');
  await expect(page.getByRole('alert')).toContainText('No ECU query');
});

test('changed discovery stops the read and the UI requires fresh module selection', async ({
  page,
}) => {
  await prepare(page, 'drift');
  await discover(page);
  const download = page.waitForEvent('download');
  await button(page, 'CLI request').click();
  const path = await (await download).path();
  const { readFile } = await import('node:fs/promises');
  const args = JSON.parse(await readFile(path, 'utf8')).args;
  expect(args.connection.expectedPortFingerprint).toEqual('a'.repeat(64));
  expect(args.expectedDiscovery.responders).toEqual(['10', '18']);
  expect(args.expectedDiscovery.ecuSource).toBe(args.connection.ecuSource);
  expect(args.expectedDiscovery.supportedPids).toContain(12);
  await button(page, 'Read once').click();
  await expect(page.getByRole('alert')).toContainText('discovery changed');
  await expect(button(page, 'Read once')).toBeDisabled();
  await expect(page.getByLabel('Responding ECU')).toHaveCount(0);
  await expect(page.getByText(/Last discovery/)).toHaveCount(0);
});

test('a reset preserves confirmed samples and invalidates the adapter and module', async ({
  page,
}) => {
  await prepare(page, 'reset');
  await discover(page);
  await button(page, 'Start log').click();
  await expect(page.getByRole('alert')).toContainText('low-voltage reset');
  await expect(page.getByText('1 valid · 0 missing')).toBeVisible();
  await expect(button(page, 'Log JSON')).toBeEnabled();
  await button(page, 'Set up diagnostics').click();
  await expect(button(page, 'Check adapter')).toBeEnabled();
  await expect(button(page, 'Discover ECU')).toBeDisabled();
  await expect(button(page, 'Read once')).toBeDisabled();
  await expect(page.getByLabel('Responding ECU')).toHaveCount(0);
  expect(
    (await page.evaluate(() => (window as any).calls)).filter((name: string) => name === 'obd_log'),
  ).toHaveLength(1);
});

test('a bus alert during rediscovery stops the operation and leaves a redacted report', async ({
  page,
}) => {
  await prepare(page, 'busy');
  await discover(page);
  await button(page, 'Read once').click();
  await expect(page.getByRole('alert')).toContainText('idle bus');
  await expect(button(page, 'Check adapter')).toBeEnabled();
  await expect(button(page, 'Discover ECU')).toBeDisabled();
  await expect(button(page, 'Start log')).toBeDisabled();
  const result = page.waitForEvent('download');
  await button(page, 'Save issue report').click();
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(await (await result).path(), 'utf8');
  expect(text).not.toMatch(/COM_FAKE|PRIVATE|Test ELM|aaaaaaa/);
  expect(JSON.parse(text)).toMatchObject({
    task: 'read',
    adapterCommand: '0100',
    adapterAlert: 'bus_busy',
    hardwareVerified: false,
  });
});

test('an early worker response waits for the channel summary', async ({ page }) => {
  await prepare(page);
  await discover(page);
  await button(page, 'Start log').click();
  await expect(page.getByText('20 valid · 0 missing')).toBeVisible();
  await expect(button(page, 'Review JSON')).toBeEnabled();
  await expect(button(page, 'Adapter idle')).toBeVisible();
});

test('Stop remains reachable on a scrolled small laptop after leaving the logging view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 440 });
  await prepare(page, 'cancel');
  await discover(page);
  await button(page, 'Start log').click();
  await expect(page.getByText('1 valid · 0 missing')).toBeVisible();
  await page.getByRole('navigation').getByRole('button', { name: 'Files' }).click();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(button(page, 'Stop logging')).toBeInViewport({ ratio: 0.99 });
  await expect(page.getByRole('navigation')).toBeInViewport({ ratio: 0.99 });
  await button(page, 'Stop logging').click();
  await page.getByRole('navigation').getByRole('button', { name: 'Live data' }).click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
});

test('stop stays available through navigation and retains confirmed partial results', async ({
  page,
}) => {
  await prepare(page, 'cancel');
  await discover(page);
  await button(page, 'Start log').click();
  await expect(page.getByText('1 valid · 0 missing')).toBeVisible();
  await expect(button(page, 'Map simulation')).toBeDisabled();
  await page.getByRole('navigation').getByRole('button', { name: 'Files' }).click();
  await button(page, 'Stop logging').click();
  await page.getByRole('navigation').getByRole('button', { name: 'Live data' }).click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(button(page, 'Log JSON')).toBeEnabled();
});

test('close requests stop the worker, retain the log and warn through a failed save', async ({
  page,
}) => {
  await prepare(page, 'cancel');
  await discover(page);
  await button(page, 'Start log').click();
  await expect(page.getByText('1 valid · 0 missing')).toBeVisible();
  const close = () => page.evaluate(() => (window as any).requestClose());
  await close();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(page.getByText(/Only in memory/)).toBeVisible();
  await button(page, 'Review JSON').click();
  await page.getByRole('navigation').getByRole('button', { name: 'Vehicle' }).click();
  await close();
  await expect(page.getByRole('dialog')).toContainText('1 vehicle session');
  await button(page, 'View logs').click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  expect(await page.evaluate(() => (window as any).calls)).not.toContain('plugin:window|destroy');
  await page.evaluate(() => ((window as any).failSave = true));
  await button(page, 'NDJSON').click();
  await expect(page.getByRole('alert')).toContainText('Disk full');
  await close();
  await expect(page.getByRole('dialog')).toContainText('1 vehicle session');
  await button(page, 'Keep working').click();
  await page.evaluate(() => ((window as any).failSave = false));
  await button(page, 'NDJSON').click();
  await expect(page.getByText(/Saved to .*simulated-test.ndjson/)).toBeVisible();
  await close();
  expect(await page.evaluate(() => (window as any).calls)).toContain('plugin:window|destroy');
});

test('a sixth read warns before replacing a vehicle log and cancellation sends nothing', async ({
  page,
}) => {
  await prepare(page);
  await discover(page);
  for (let i = 0; i < 5; i++) {
    await button(page, 'Read once').click();
    await expect(page.getByText('2 valid · 0 missing')).toBeVisible();
    await button(page, 'Set up diagnostics').click();
  }
  let question = '';
  page.once('dialog', async (dialog) => {
    question = dialog.message();
    await dialog.dismiss();
  });
  await button(page, 'Read once').click();
  expect(question).toContain('All five diagnostic sessions');
  expect(
    await page.evaluate(() => (window as any).calls.filter((v: string) => v === 'obd_read')),
  ).toHaveLength(5);
  await page.getByRole('navigation').getByRole('button', { name: 'Live data' }).click();
  await button(page, 'Log JSON').click();
  await button(page, 'Set up diagnostics').click();
  await button(page, 'Read once').click();
  await expect(page.getByText('2 valid · 0 missing')).toBeVisible();
  await expect(page.getByLabel(/Recent sessions/).locator('option')).toHaveCount(5);
});

for (const fault of ['lost', 'bad-source'] as const) {
  test(
    'unconfirmed evidence after ' + fault + ' cannot export a completed session',
    async ({ page }) => {
      await prepare(page, fault);
      await discover(page);
      await button(page, 'Start log').click();
      await expect(page.getByText('Interrupted', { exact: true })).toBeVisible();
      await expect(page.getByText('1 valid · 0 missing')).toBeVisible();
      await expect(button(page, 'Partial NDJSON')).toBeEnabled();
      await expect(button(page, 'Log JSON')).toHaveCount(0);
      await button(page, 'Set up diagnostics').click();
      await expect(button(page, 'Start log')).toBeDisabled();
    },
  );
}
