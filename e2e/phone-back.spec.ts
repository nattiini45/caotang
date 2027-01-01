import { expect, test, type Locator, type Page } from '@playwright/test';
import type * as SessionModule from '../apps/desktop/src/app/session.js';

import { NO_PIN } from './classic-pin.js';
import { dismissStorageNotice } from './modern-support.js';
import { waitForSaved } from './support.js';

/**
 * Back on the phone (docs/architecture/mobile.md §6.1): the browser's Back and the Android hardware back button pop what is open —
 * a narrow panel, a dialog — before they leave the project, and with nothing open the hardware back button asks before leaving a
 * project with unsent edits. The coordinator (app/back-coordinator.ts) keeps one guard entry while anything is open, so a browser tab
 * gets the same behaviour; the hardware button is driven here through the bridge the Android app injects (mobile/capacitor.ts,
 * mobile/host.ts), faked on the page as a Capacitor WebView would provide it.
 *
 * Both shells are the narrow layout of a phone. Each test sets its own viewport and shell, so the file runs in the desktop
 * Chromium project; the `mobile` projects run e2e/mobile-shell.spec.ts only.
 */

test.use({ storageState: NO_PIN });

const PHONE = { width: 390, height: 844 };

type Shell = 'classic' | 'modern';

const tree = (page: Page): Locator => page.getByRole('tree', { name: 'Binder' });
const settingsDialog = (page: Page): Locator => page.getByTestId('settings');
const home = (page: Page): Locator => page.getByRole('heading', { name: 'Caotang', exact: true });
const question = (page: Page): Locator => page.getByTestId('leave-unsaved');

/**
 * The hardware back button's bridge, installed before the page loads: `addListener('AppNav', 'back', ...)` holds the listeners the
 * app registers, `__hardwareBack` presses the button, and `nativePromise` records the calls the app makes on the platform.
 */
async function installHardwareBack(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const listeners: ((data: unknown) => void)[] = [];
    const calls: { plugin: string; method: string }[] = [];
    Object.assign(window, {
      Capacitor: {
        nativePromise: (plugin: string, method: string) => {
          calls.push({ plugin, method });
          return Promise.resolve({});
        },
        addListener: (plugin: string, event: string, listener: (data: unknown) => void) => {
          if (plugin === 'AppNav' && event === 'back') listeners.push(listener);
          return {
            remove: async () => {
              const at = listeners.indexOf(listener);
              if (at !== -1) listeners.splice(at, 1);
            },
          };
        },
      },
      __hardwareBack: () => {
        for (const listener of [...listeners]) listener({});
      },
      __backCalls: calls,
    });
  });
}

const pressHardwareBack = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as { __hardwareBack(): void }).__hardwareBack());

const historyState = (page: Page): Promise<unknown> => page.evaluate(() => window.history.state);

/** A project made from the projects screen in the phone's narrow layout, with no history entry pushed yet. */
async function newProject(page: Page, shell: Shell, name = 'Phone Book'): Promise<void> {
  await page.setViewportSize(PHONE);
  await page.addInitScript((chosen) => localStorage.setItem('caotang.interface', chosen), shell);
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByTestId('shell')).toHaveAttribute('data-state', shell);
  await waitForSaved(page);
  if (shell === 'modern') await dismissStorageNotice(page);
  expect(await historyState(page)).toBeNull();
}

async function openDrawer(page: Page, shell: Shell): Promise<void> {
  if (shell === 'classic') {
    await page.getByRole('button', { name: 'Binder', exact: true }).click();
    await expect(tree(page)).toBeVisible();
  } else {
    await page.getByTestId('modern-narrow-binder').click();
    await expect(page.getByTestId('modern-drawer')).toHaveAttribute('data-state', 'open');
  }
}

async function expectDrawerClosed(page: Page, shell: Shell): Promise<void> {
  if (shell === 'classic') await expect(tree(page)).toBeHidden();
  else await expect(page.getByTestId('modern-drawer')).toHaveAttribute('data-state', 'closed');
}

/** The Settings dialog, from Classic's More menu or Modern's ⋯ menu. */
async function openSettings(page: Page, shell: Shell): Promise<void> {
  if (shell === 'classic') await page.getByRole('button', { name: 'More', exact: true }).click();
  else await page.getByTestId('modern-more').click();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await expect(settingsDialog(page)).toBeVisible();
}

for (const shell of ['classic', 'modern'] as const) {
  test.describe(`${shell}: back on a phone`, () => {
    test('a back closes the open binder drawer and leaves the project open', async ({ page }) => {
      await newProject(page, shell);
      await openDrawer(page, shell);
      expect(await historyState(page)).toMatchObject({ caotangBack: 'guard' });
      await page.evaluate(() => history.back());
      await expectDrawerClosed(page, shell);
      await expect.poll(() => historyState(page)).toBeNull();
      await expect(page.getByTestId('shell')).toHaveAttribute('data-state', shell);
      await expect(home(page)).toHaveCount(0);
    });

    test('a back closes the open dialog and changes nothing else', async ({ page }) => {
      await newProject(page, shell);
      await openSettings(page, shell);
      expect(await historyState(page)).toMatchObject({ caotangBack: 'guard' });
      await page.evaluate(() => history.back());
      await expect(settingsDialog(page)).toBeHidden();
      await expect.poll(() => historyState(page)).toBeNull();
      await expect(page.getByTestId('shell')).toHaveAttribute('data-state', shell);
      await expect(home(page)).toHaveCount(0);
      await expectDrawerClosed(page, shell);
      await expect(page.locator('dialog[open]')).toHaveCount(0);
    });

    test('a dialog closed by its own button leaves no history entry, so the next hardware back leaves the project', async ({ page }) => {
      await installHardwareBack(page);
      await newProject(page, shell);
      await openSettings(page, shell);
      await settingsDialog(page).getByRole('button', { name: 'Close', exact: true }).first().click();
      await expect(settingsDialog(page)).toBeHidden();
      await expect.poll(() => historyState(page)).toBeNull();
      await pressHardwareBack(page);
      await expect(home(page)).toBeVisible();
    });

    test('the hardware back button with unsent edits asks first, and only leaving leaves the project', async ({ page }) => {
      await installHardwareBack(page);
      await newProject(page, shell);
      // Unsent edits: the session reports 'saving' until the test lets go of it — the state the app's own leave guard reads
      // (Workspace's beforeunload and the hardware back's question both use saveState() !== 'saved'). The session class is the
      // dev server's module, patched for this page as e2e/save-channel-fixture.ts patches dispatch.
      await page.evaluate(async () => {
        const path = '/src/app/session.ts';
        const { ProjectSession } = (await import(path)) as typeof SessionModule;
        ProjectSession.prototype.saveState = () => 'saving';
      });
      await pressHardwareBack(page);
      await expect(question(page)).toBeVisible();
      await expect(question(page)).toContainText('Your latest changes are not saved yet.');
      // Declining keeps the project.
      await question(page).getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(question(page)).toBeHidden();
      await expect(page.getByTestId('shell')).toHaveAttribute('data-state', shell);
      await expect(home(page)).toHaveCount(0);
      await expect.poll(() => historyState(page)).toBeNull();
      // Asking again and accepting leaves for Home.
      await pressHardwareBack(page);
      await expect(question(page)).toBeVisible();
      await question(page).getByRole('button', { name: 'Leave the project', exact: true }).click();
      await expect(home(page)).toBeVisible();
      await expect(page.getByTestId('shell')).toHaveCount(0);
    });
  });
}

