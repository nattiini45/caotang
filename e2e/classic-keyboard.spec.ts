import { devices, expect, test, type Page } from '@playwright/test';

import { NO_PIN } from './classic-pin.js';
import { newScene, waitForSaved } from './support.js';

/**
 * Classic's narrow layout with the on-screen keyboard up (docs/architecture/mobile.md §6.5): the visual-keyboard hook the Modern
 * shell has (e2e/modern-mobile-shell.spec.ts, e2e/modern-phone-layout.spec.ts) now watches Classic's narrow frame too, and
 * classic-keyboard.css steps the narrow toolbar and the status line away while a field is being typed in, and brings them back
 * when the field lets go.
 *
 * The tests open their own contexts, as e2e/modern-phone-layout.spec.ts does: the short-window rule is for a touch screen, and the
 * visual-viewport path is WebKit's (the iOS Safari one) and is skipped everywhere else.
 */

/** A project made from the projects screen, Classic's narrow shell showing and the storage notice out of the way. */
async function classicProject(page: Page): Promise<void> {
  await page.addInitScript(() => localStorage.setItem('caotang.interface', 'classic'));
  await page.goto('/');
  await page.getByLabel('Project name').fill('Phone Book');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByTestId('shell')).toHaveAttribute('data-state', 'classic');
  await waitForSaved(page);
  const banner = page.getByTestId('storage-banner');
  if (await banner.isVisible()) await banner.getByRole('button', { name: 'Dismiss' }).click();
}

/** A scene made in Classic's binder drawer, then the drawer closed by choosing it. */
async function sceneInDrawer(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Binder', exact: true }).tap();
  const tree = page.getByRole('tree', { name: 'Binder' });
  await expect(tree).toBeVisible();
  await newScene(page, title);
  await tree.locator('.row-title', { hasText: title }).tap();
  await expect(tree).toBeHidden();
}

test('with the keyboard up (a short window and a field in focus) Classic’s narrow toolbar steps away, and it is back when the field lets go', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName === 'firefox', 'The touch pointer this rule needs is emulated with the Pixel 7 profile, which Firefox does not take.');
  const context = await browser.newContext({ ...devices['Pixel 7'], baseURL, locale: 'en-US', storageState: NO_PIN });
  try {
    const page = await context.newPage();
    await classicProject(page);
    await sceneInDrawer(page, 'Opening');
    const text = page.getByRole('textbox', { name: 'Document text' });
    await text.tap();
    await expect(text).toBeFocused();
    const toolbar = page.locator('.toolbar');
    await expect(toolbar).toBeVisible();
    // The on-screen keyboard, as interactive-widget=resizes-content gives it: the layout viewport shrinks.
    await page.setViewportSize({ width: 390, height: 500 });
    await expect(toolbar).toBeHidden();
    await text.evaluate((element) => (element as HTMLElement).blur());
    await expect(toolbar).toBeVisible();
  } finally {
    await context.close();
  }
});

test('WebKit marks Classic’s narrow frame with data-visual-keyboard when only the visual viewport shrinks for typing', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'webkit', 'The visual-only keyboard resize is the iOS Safari path.');
  const context = await browser.newContext({ ...devices['iPhone 14'], baseURL, locale: 'en-US', storageState: NO_PIN });
  try {
    const page = await context.newPage();
    await classicProject(page);
    await sceneInDrawer(page, 'Opening');
    const text = page.getByRole('textbox', { name: 'Document text' });
    await expect(text).toBeVisible();
    const frame = page.locator('.workspace');
    const toolbar = page.locator('.toolbar');
    const height = await page.evaluate(() => window.innerHeight);
    const viewport = async (visible: number, scale = 1): Promise<void> => {
      await page.evaluate(
        ({ visible, scale }) => {
          Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: visible });
          Object.defineProperty(window.visualViewport, 'scale', { configurable: true, value: scale });
          window.visualViewport!.dispatchEvent(new Event('resize'));
        },
        { visible, scale },
      );
    };
    await text.focus();
    // Too little of the viewport gone for a keyboard, and a pinch zoom, both leave the chrome in place.
    await viewport(height - 60);
    await expect(toolbar).toBeVisible();
    await viewport(500, 1.5);
    await expect(toolbar).toBeVisible();
    await viewport(500);
    await expect(frame).toHaveAttribute('data-visual-keyboard', '');
    await expect(toolbar).toBeHidden();
    expect(await page.evaluate(() => window.innerHeight)).toBe(height);
    await viewport(height);
    await expect(frame).not.toHaveAttribute('data-visual-keyboard');
    await expect(toolbar).toBeVisible();
    await expect(text).toBeFocused();
    await viewport(500);
    await expect(toolbar).toBeHidden();
    await text.evaluate((element) => (element as HTMLElement).blur());
    await expect(toolbar).toBeVisible();
    await expect(frame).not.toHaveAttribute('data-visual-keyboard');
    await viewport(height);
  } finally {
    await context.close();
  }
});
