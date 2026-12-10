import { expect, test, type Locator, type Page } from '@playwright/test';

import { NO_PIN } from '../classic-pin.js';
import { settle } from '../a11y-support.js';
import { blur, landing, shot as pageShot, still } from './still.js';

/**
 * Modern's dialogs and projects screen (modern-interface.md §15.4; M10, #311): Home, the Export dialog, Settings › Appearance and a
 * Confirm dialog, at 1,440 by 900, light and dark, in glass. As with Modern's bare page (modern.spec.ts), these run only in the
 * `visual` project in CI's pinned Playwright image, with time fixed and masked, animations off and the caret hidden.
 */

// A missing element fails in 15 s instead of holding the job until it is cancelled (#307's lesson).
test.use({ storageState: NO_PIN, actionTimeout: 15_000 });

async function start(page: Page, scheme: 'light' | 'dark'): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, { scheme, shell: 'modern', theme: true });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Projects in this browser' })).toBeVisible();
}

/**
 * Opens the binder where Modern keeps it in a sidebar (#307's tab bar: the sidebar is closed and inert until **Manuscript** opens it).
 * With the provisional sidebar (before #307) the binder is always shown, so this does nothing.
 */
async function openBinder(page: Page): Promise<void> {
  if ((await page.getByTestId('modern-binder-bar').count()) === 0) return;
  if (await page.getByRole('tree', { name: 'Binder' }).isVisible()) return;
  await page.getByRole('navigation', { name: 'Binder' }).getByRole('button', { name: 'Binder', exact: true }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
}

async function project(page: Page): Promise<void> {
  await page.getByLabel('Project name').fill('The Lighthouse Keeper');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByTestId('modern-stage')).toBeVisible();
  await openBinder(page);
  await landing(page);
}

/** Photographed once nothing is animating. */
async function shot(page: Page, name: string): Promise<void> {
  await settle(page, 'idle');
  await pageShot(page, name);
}

function more(page: Page): Locator {
  return page.getByTestId('modern-stage').getByRole('button', { name: /^(More|⋯)$/ }).first();
}

for (const scheme of ['light', 'dark'] as const) {
  test(`Modern's projects screen, ${scheme}`, async ({ page }) => {
    await start(page, scheme);
    await blur(page);
    await shot(page, `modern-${scheme}-glass-projects`);
  });

  test(`Modern's Settings › Appearance, ${scheme}`, async ({ page }) => {
    await start(page, scheme);
    await page.getByTestId('open-settings').click();
    const settings = page.getByTestId('settings');
    await settings.getByRole('button', { name: 'Appearance', exact: true }).click();
    await expect(settings.getByRole('group', { name: 'Interface', exact: true })).toBeVisible();
    await shot(page, `modern-${scheme}-glass-settings-appearance`);
  });

  test(`Modern's Export dialog, ${scheme}`, async ({ page }) => {
    test.setTimeout(90_000);
    await start(page, scheme);
    await project(page);
    await more(page).click();
    await page.getByRole('menuitem', { name: 'Compile…' }).click();
    await expect(page.locator('dialog.export-dialog')).toBeVisible();
    await shot(page, `modern-${scheme}-glass-export`);
  });

  test(`Modern's Confirm dialog, ${scheme}`, async ({ page }) => {
    test.setTimeout(90_000);
    await start(page, scheme);
    await project(page);
    await openBinder(page);
    // Focused, not clicked: a click chooses the scene, and choosing one closes an unpinned sidebar (#307).
    await page.getByRole('treeitem', { name: /The Landing/ }).focus();
    await page.keyboard.press('Delete');
    await expect(page.getByRole('dialog', { name: 'Delete “The Landing”?' })).toBeVisible();
    await shot(page, `modern-${scheme}-glass-confirm`);
  });
}
