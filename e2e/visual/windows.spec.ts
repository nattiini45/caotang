import { expect, test, type Page } from '@playwright/test';

import { NO_PIN } from '../classic-pin.js';
import { waitForSaved } from '../support.js';
import { win } from '../windows/windows-support.js';
import { blur, dismissBanner, shot, still } from './still.js';

/**
 * The windowed desktop's arrangements (window-manager.md §13, W-6): the no-project desktop, one document, side by side (also right to
 * left), three columns, a grid, a window minimised to the taskbar, and reduced transparency, light and dark, at 1,440 by 900. Like
 * modern.spec.ts, these run only in the `visual` project in CI's pinned image, with time fixed and masked, animations off (reduced
 * motion) and the caret hidden.
 */

test.use({ storageState: NO_PIN, actionTimeout: 15_000 });

type Scheme = 'light' | 'dark';

async function open(page: Page, scheme: Scheme, solid = false): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await still(page, { scheme, shell: 'modern', windows: true, theme: true, solid });
  await page.goto('/');
}

/** A project with three scenes open as three tabs in the page window, the storage banner dismissed. */
async function project(page: Page, scheme: Scheme, solid = false): Promise<void> {
  await open(page, scheme, solid);
  await page.getByLabel('Project name').fill('The Lighthouse Keeper');
  await page.getByRole('button', { name: 'Create project' }).click();
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Create Chapter 1' }).click();
  for (const [name, words] of [
    ['The Landing', 'The boat came in with the tide. Nobody was on it.'],
    ['The Lamp Room', 'Ada climbed the last ninety steps with the oil can.'],
    ['Night Ferry', 'Lin had the only ticket, and the ferry left without him.'],
  ] as const) {
    await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
    await page.getByRole('textbox', { name: 'Rename Untitled' }).fill(name);
    await page.keyboard.press('Enter');
    await win(page, 'document').last().getByRole('textbox', { name: 'Document text' }).fill(words);
  }
  await waitForSaved(page);
  await dismissBanner(page);
}

/** Two more document windows: the first window's active tab moves out twice (Ctrl+Alt+N), so there are three windows of one scene each. */
async function threeWindows(page: Page): Promise<void> {
  for (const count of [2, 3]) {
    await win(page, 'document').first().locator('.wm-title').click();
    await page.keyboard.press('Control+Alt+n');
    await expect(win(page, 'document')).toHaveCount(count);
  }
}

async function shoot(page: Page, name: string): Promise<void> {
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  await page.mouse.move(Math.round(size.width / 2), 4);
  await blur(page);
  await shot(page, name);
}

for (const scheme of ['light', 'dark'] as const) {
  test(`the no-project desktop, ${scheme}`, async ({ page }) => {
    await open(page, scheme);
    await expect(win(page, 'projects')).toBeVisible();
    await expect(win(page, 'agent')).toBeVisible();
    await shoot(page, `windows-${scheme}-home`);
  });

  test(`one document window with tabs, ${scheme}`, async ({ page }) => {
    test.setTimeout(90_000);
    await project(page, scheme);
    await shoot(page, `windows-${scheme}-document`);
  });

  test(`side by side, three columns and a grid, ${scheme}`, async ({ page }) => {
    test.setTimeout(120_000);
    await project(page, scheme);
    await threeWindows(page);
    await page.keyboard.press('Control+Alt+1');
    await shoot(page, `windows-${scheme}-side-by-side`);
    await page.keyboard.press('Control+Alt+2');
    await shoot(page, `windows-${scheme}-three-columns`);
    await page.keyboard.press('Control+Alt+3');
    await shoot(page, `windows-${scheme}-grid`);
  });

  test(`a window minimised to the taskbar, ${scheme}`, async ({ page }) => {
    test.setTimeout(90_000);
    await project(page, scheme);
    await page.getByTestId('wm-taskbar').getByRole('button', { name: 'Binder', exact: true }).click();
    await page.getByTestId('wm-taskbar').getByRole('button', { name: 'Binder', exact: true }).click();
    await expect(win(page, 'binder')).toBeHidden();
    await shoot(page, `windows-${scheme}-minimised`);
  });
}

test('side by side, right to left', async ({ page }) => {
  test.setTimeout(120_000);
  await project(page, 'light');
  await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
  await threeWindows(page);
  await page.keyboard.press('Control+Alt+1');
  await shoot(page, 'windows-light-rtl-side-by-side');
});

test('reduced transparency: every window flat, the taskbar opaque', async ({ page }) => {
  test.setTimeout(90_000);
  await project(page, 'light', true);
  await shoot(page, 'windows-light-solid-document');
});
