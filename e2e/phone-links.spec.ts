import { expect, test, type Locator, type Page } from '@playwright/test';

import { waitForSaved } from './support.js';

/**
 * Links in the Android app (docs/architecture/mobile.md §6.4, #1194): a link asks the host's `ExternalLink` to open the
 * address and the WebView never navigates or calls `window.open`. A refusal is said in the section that holds the link
 * and the page stays where it was.
 */

const PHONE = { width: 375, height: 812 };
const REFUSED = 'Caotang could not open that address.';

interface HostCall {
  readonly plugin: string;
  readonly method: string;
  readonly options: Record<string, unknown>;
}

interface Holder {
  readonly calls: HostCall[];
  readonly answer: 'opened' | 'refused';
  readonly browserOpens: number;
}

/** Puts a Capacitor bridge in place before the app's scripts run, and records any call the page makes to window.open. */
async function withHost(page: Page, answer: Holder['answer']): Promise<void> {
  await page.addInitScript((wanted: Holder['answer']) => {
    const holder = { calls: [] as HostCall[], answer: wanted, browserOpens: 0 };
    (globalThis as { __caotangHost?: Holder }).__caotangHost = holder;
    const open = window.open.bind(window);
    window.open = (...args: Parameters<typeof window.open>): ReturnType<typeof window.open> => {
      holder.browserOpens += 1;
      return open(...args);
    };
    (globalThis as { Capacitor?: unknown }).Capacitor = {
      nativePromise: async (plugin: string, method: string, options: Record<string, unknown> = {}) => {
        holder.calls.push({ plugin, method, options });
        if (plugin === 'ExternalLink' && method === 'open') return { opened: holder.answer === 'opened' };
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

/** A project made from the projects screen, then Settings › Appearance opened from the More menu. */
async function openGuideLink(page: Page): Promise<{ readonly link: Locator; readonly href: string; readonly url: string }> {
  await page.goto('/');
  await page.getByLabel('Project name').fill('Phone Links');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('button', { name: 'Binder', exact: true })).toBeVisible();
  await waitForSaved(page);
  await installHost(page);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('navigation', { name: 'Settings sections', exact: true }).getByRole('button', { name: 'Appearance', exact: true }).click();
  const link = settings.getByRole('link', { name: 'Read the user guide' });
  await expect(link).toBeVisible();
  const href = (await link.getAttribute('href')) ?? '';
  expect(href).toMatch(/^https:\/\//);
  return { link, href, url: page.url() };
}

test.describe('a link in the Android app', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
  });

  test('asks ExternalLink for the address and the page stays where it was', async ({ page }) => {
    await withHost(page, 'opened');
    const { link, href, url } = await openGuideLink(page);
    await link.click();
    await expect.poll(async () => (await hostOf(page)).calls.filter((call) => call.plugin === 'ExternalLink' && call.method === 'open').length).toBe(1);
    const host = await hostOf(page);
    expect(host.calls.find((call) => call.plugin === 'ExternalLink' && call.method === 'open')?.options['url']).toBe(href);
    expect(page.url()).toBe(url);
    expect(page.context().pages()).toHaveLength(1);
    expect(host.browserOpens).toBe(0);
    await expect(page.getByRole('alert').filter({ hasText: REFUSED })).toHaveCount(0);
  });

  test('a refused link is said in the section and leaves the page unchanged', async ({ page }) => {
    await withHost(page, 'refused');
    const { link, href, url } = await openGuideLink(page);
    await link.click();
    await expect(page.getByRole('alert').filter({ hasText: REFUSED })).toBeVisible();
    const host = await hostOf(page);
    expect(host.calls.find((call) => call.plugin === 'ExternalLink' && call.method === 'open')?.options['url']).toBe(href);
    expect(host.browserOpens).toBe(0);
    expect(page.url()).toBe(url);
    await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  });
});
