import { expect, test, type Page } from '@playwright/test';

import { waitForSaved } from './support.js';

/**
 * Files out in the Android app (docs/architecture/mobile.md §6.2, #1194): the host says its WebView saves no download, so an
 * export that used to hand the page a `blob:` download asks `FileOut.save` for the file instead. A host that refuses it
 * leaves nothing announced as saved and says why on the studio's own status line.
 */

const PHONE = { width: 375, height: 812 };
// What `fileNotSaved` says for a save the app could not make (app/bundle-save.ts): the same sentence every file a host saves for the page shows.
const REFUSED = 'The file could not be saved. An incomplete file may be left where you chose, so check that place and delete it before trying again.';
const EXPORTED = 'Exported the activity log as Phone-Files-activity.md.';

interface HostCall {
  readonly plugin: string;
  readonly method: string;
  readonly options: Record<string, unknown>;
}

interface Holder {
  readonly calls: HostCall[];
  readonly answer: 'saved' | 'refused';
}

/** Puts the Capacitor bridge in place before the app's scripts run, as the WebView does. */
async function withHost(page: Page, answer: Holder['answer']): Promise<void> {
  await page.addInitScript((wanted: Holder['answer']) => {
    const holder = { calls: [] as HostCall[], answer: wanted };
    (globalThis as { __caotangHost?: Holder }).__caotangHost = holder;
    (globalThis as { Capacitor?: unknown }).Capacitor = {
      nativePromise: async (plugin: string, method: string, options: Record<string, unknown> = {}) => {
        holder.calls.push({ plugin, method, options });
        if (plugin === 'FileOut' && method === 'save') {
          if (holder.answer === 'saved') return { saved: true };
          throw new Error('no-picker');
        }
        return {};
      },
      addListener: () => ({ remove: async () => undefined }),
    };
  }, answer);
}

/** Installs the host bridge the mobile build's entry installs before the app's own scripts. */
async function installHost(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const path = '/src/mobile/host.ts';
    const { installMobileHost } = await import(/* @vite-ignore */ path) as { installMobileHost(): void };
    installMobileHost();
  });
}

async function hostOf(page: Page): Promise<Holder> {
  return await page.evaluate(() => (globalThis as { __caotangHost?: Holder }).__caotangHost as Holder);
}

/** A project made on the projects screen, then the binder drawer opened on its Activity tab. */
async function openActivity(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Project name').fill('Phone Files');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Binder', exact: true })).toBeVisible();
  await waitForSaved(page);
  await installHost(page);
  await page.getByRole('button', { name: 'Binder', exact: true }).click();
  await page.getByRole('tab', { name: /^Activity/ }).click();
  await expect(page.getByRole('button', { name: 'Export as Markdown', exact: true })).toBeVisible();
}

test.describe('a file the studio would download in the Android app', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
  });

  test('the activity log asks FileOut.save with its name and bytes, and says where it went', async ({ page }) => {
    let downloaded = false;
    page.on('download', () => { downloaded = true; });
    await withHost(page, 'saved');
    await openActivity(page);
    await page.getByRole('button', { name: 'Export as Markdown', exact: true }).click();
    await expect.poll(async () => (await hostOf(page)).calls.filter((call) => call.plugin === 'FileOut' && call.method === 'save').length).toBe(1);
    const call = (await hostOf(page)).calls.find((entry) => entry.plugin === 'FileOut' && entry.method === 'save');
    expect(call?.options['name']).toBe('Phone-Files-activity.md');
    const bytes = Buffer.from(String(call?.options['bytes'] ?? ''), 'base64');
    expect(bytes.toString('utf8')).toContain('# Activity: Phone Files');
    await expect(page.getByRole('status').filter({ hasText: EXPORTED })).toBeVisible();
    // The WebView saves nothing itself, so the page's own download is never started.
    expect(downloaded).toBe(false);
  });

  test('a host that refuses the save announces nothing saved and says why', async ({ page }) => {
    let downloaded = false;
    page.on('download', () => { downloaded = true; });
    await withHost(page, 'refused');
    await openActivity(page);
    await page.getByRole('button', { name: 'Export as Markdown', exact: true }).click();
    await expect.poll(async () => (await hostOf(page)).calls.filter((call) => call.plugin === 'FileOut' && call.method === 'save').length).toBe(1);
    await expect(page.getByRole('alert').filter({ hasText: REFUSED })).toBeVisible();
    await expect(page.getByText(/Exported the activity log/)).toHaveCount(0);
    expect(downloaded).toBe(false);
  });
});
