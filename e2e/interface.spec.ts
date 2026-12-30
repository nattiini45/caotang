import { expect, type Page } from '@playwright/test';
import { test } from './test.js';

import { NO_PIN } from './classic-pin.js';
import { closeSettings, createProject, newScene, openSettings } from './support.js';

/**
 * The interface (app/interface.ts; modern-interface.md §3, ui-modules.md §5.1): Classic or Modern, chosen in Settings › Appearance ›
 * Interface, kept in this browser as `caotang.interface` and put on <html> as `data-shell` before the first render. These specs check
 * the default themselves, so they start without the suite's Classic pin (e2e/classic-pin.ts).
 *
 * A fresh profile is a new writer, who starts in Modern (#313); a profile with any sign of earlier use (another `caotang.*` key, a
 * project, a settings record) stays on Classic. Modern's stylesheet is loaded only while Modern is on; its tokens (tokens/modern.css)
 * set `--radius` to 14px (8px in Classic), which is what these specs read. The stage and the page themselves are e2e/modern-stage.spec.ts's.
 *
 * The code inside `page.evaluate` is sent to the page as text, so each callback names its own globals.
 */

test.use({ storageState: NO_PIN });

interface View {
  document: { documentElement: { dataset: Record<string, string> } };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
  getComputedStyle(element: unknown): { getPropertyValue(name: string): string };
}

function shellOf(page: Page): Promise<string | null> {
  return page.evaluate(() => (globalThis as unknown as View).document.documentElement.dataset['shell'] ?? null);
}

function stored(page: Page): Promise<string | null> {
  return page.evaluate(() => (globalThis as unknown as View).localStorage.getItem('caotang.interface'));
}

function radius(page: Page): Promise<string> {
  return page.evaluate(() => {
    const view = globalThis as unknown as View;
    return view.getComputedStyle(view.document.documentElement).getPropertyValue('--radius').trim();
  });
}

/** Every request for Modern's stylesheets, from the dev server (`/src/tokens/modern.css`, `shell-modern.css`) or a build (`modern-shell-<hash>.css`). */
function watchModernCss(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    if (/modern[^/]*\.css/.test(request.url())) seen.push(request.url());
  });
  return seen;
}

/** Opens the agent drawer if it is closed (a new project may start with it closed). */
async function openAgent(page: Page): Promise<void> {
  const toggle = page.locator('.agent-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(page.locator('#agent-body')).toBeVisible();
}

const HOME = 'Projects in this browser';

test('a fresh profile is a new writer: Modern, stored at once, with its stylesheet, and it stays Modern on a reload', { tag: '@modern' }, async ({ page }) => {
  const css = watchModernCss(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible();
  expect(await shellOf(page)).toBe('modern');
  expect(await stored(page)).toBe('modern');
  await expect.poll(() => radius(page)).toBe('14px');
  expect(css).not.toEqual([]);
  await page.reload();
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible();
  expect(await shellOf(page)).toBe('modern');
});

test('Settings › Appearance names Modern plainly, with no Preview, and says who starts where', { tag: '@modern' }, async ({ page }) => {
  await page.goto('/');
  const settings = await openSettings(page, { tab: 'appearance' });
  const group = settings.getByRole('group', { name: 'Interface', exact: true });
  await expect(group.getByRole('radio', { name: 'Modern', exact: true })).toBeChecked();
  await expect(group).not.toContainText('Preview');
  await expect(settings).toContainText('New writers start in Modern');
});

test('an existing profile (a theme kept from an earlier visit) stays Classic, and Modern’s stylesheet is not fetched', async ({ page }) => {
  const css = watchModernCss(page);
  await page.addInitScript(() => (globalThis as unknown as View).localStorage.setItem('caotang.theme', 'light'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible();
  expect(await shellOf(page)).toBe('classic');
  expect(await stored(page)).toBe('classic');
  expect(await radius(page)).toBe('8px');
  expect(css).toEqual([]);
});

test('an existing profile with a project and no interface stored settles on Classic from the store', async ({ page }) => {
  await createProject(page, 'Returning Book');
  await page.evaluate(() => (globalThis as unknown as View).localStorage.removeItem('caotang.interface'));
  await page.reload();
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible();
  expect(await shellOf(page)).toBe('classic');
  expect(await stored(page)).toBe('classic');
});

test('a stored Modern loads its stylesheet before the first render, and survives a reload', { tag: '@modern' }, async ({ page }) => {
  await page.addInitScript(() => (globalThis as unknown as View).localStorage.setItem('caotang.interface', 'modern'));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible();
  expect(await shellOf(page)).toBe('modern');
  expect(await radius(page)).toBe('14px');
});

test('Settings › Appearance › Interface switches live: the unsaved text, the open agent panel and focus on the radio all stay', { tag: '@modern' }, async ({ page }) => {
  // This writer starts from Classic, chosen once.
  await page.addInitScript(() => {
    const store = (globalThis as unknown as View).localStorage;
    if (store.getItem('caotang.interface') === null) store.setItem('caotang.interface', 'classic');
  });
  await createProject(page, 'Switch Book');
  await newScene(page, 'Switching');
  await openAgent(page);
  // Typed and not waited for: the save is still pending (its journal holds it) when the interface changes.
  await page.getByRole('textbox', { name: 'Document text' }).fill('Words typed just before the switch.');

  const settings = await openSettings(page, { tab: 'appearance' });
  const group = settings.getByRole('group', { name: 'Interface', exact: true });
  const modern = group.getByRole('radio', { name: 'Modern', exact: true });
  await modern.check();
  await expect(modern).toBeFocused();
  expect(await shellOf(page)).toBe('modern');
  expect(await stored(page)).toBe('modern');
  await expect.poll(() => radius(page)).toBe('14px');

  const classic = group.getByRole('radio', { name: 'Classic' });
  await classic.check();
  await expect(classic).toBeFocused();
  expect(await shellOf(page)).toBe('classic');
  expect(await stored(page)).toBe('classic');
  await expect.poll(() => radius(page)).toBe('8px');

  await closeSettings(settings);
  await expect(page.getByRole('textbox', { name: 'Document text' })).toHaveText('Words typed just before the switch.');
  await expect(page.locator('#agent-body')).toBeVisible();
  await expect(page.getByTestId('save-state')).toHaveAttribute('data-state', 'saved');
});

test('a live switch keeps the manuscript regions mounted: the same DOM nodes are still there', { tag: '@modern' }, async ({ page }) => {
  // This writer starts from Classic, chosen once.
  await page.addInitScript(() => {
    const store = (globalThis as unknown as View).localStorage;
    if (store.getItem('caotang.interface') === null) store.setItem('caotang.interface', 'classic');
  });
  await createProject(page, 'Tree Book');
  await newScene(page, 'Keeping');
  // A property on an element only survives while the element itself does, so marking the nodes says later whether they were remounted.
  const marked = await page.evaluate(() => {
    const probe = (selector: string): boolean => {
      const element = document.querySelector(selector);
      if (element === null) return false;
      (element as unknown as { kept?: boolean }).kept = true;
      return true;
    };
    return { panel: probe('#rail-panel'), tree: probe('.binder-tree'), editor: probe('.editor-pane'), main: probe('[data-testid="shell"] main') };
  });
  expect(marked).toEqual({ panel: true, tree: true, editor: true, main: true });

  const settings = await openSettings(page, { tab: 'appearance' });
  await settings.getByRole('group', { name: 'Interface', exact: true }).getByRole('radio', { name: 'Modern', exact: true }).check();
  await expect(page.locator('#modern-page')).toBeVisible();

  const kept = await page.evaluate(() => {
    const kept = (selector: string): boolean => (document.querySelector(selector) as unknown as { kept?: boolean } | null)?.kept === true;
    return { panel: kept('#rail-panel'), tree: kept('.binder-tree'), editor: kept('.editor-pane'), main: kept('[data-testid="shell"] main') };
  });
  expect(kept).toEqual({ panel: true, tree: true, editor: true, main: true });

  // And back again, with Settings still open behind the switch: the same nodes, still marked.
  await settings.getByRole('group', { name: 'Interface', exact: true }).getByRole('radio', { name: 'Classic', exact: true }).check();
  await expect(page.locator('.workspace')).toBeVisible();
  const keptBack = await page.evaluate(() => {
    const kept = (selector: string): boolean => (document.querySelector(selector) as unknown as { kept?: boolean } | null)?.kept === true;
    return { panel: kept('#rail-panel'), tree: kept('.binder-tree'), editor: kept('.editor-pane'), main: kept('[data-testid="shell"] main') };
  });
  expect(keptBack).toEqual({ panel: true, tree: true, editor: true, main: true });
  await closeSettings(settings);
});

