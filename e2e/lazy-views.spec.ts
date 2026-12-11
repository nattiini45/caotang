/**
 * The views that load when they are first opened (lazy-view.tsx): the storyboard, the dialogue container and Settings. The Ink compiler is
 * a download of its own (ink-compiler.ts): the dialogue view and the Inspector wait for it with a status line, and say so when it fails. A writer sees a
 * status line while the code arrives, and a sentence with Try again and Reload when it does not, never a blank pane. The dev server
 * serves each view as its own module, so a request for one can be held or refused here; prod-smoke.spec.ts checks the same on the
 * built app, where the pieces are hashed chunks.
 */

import { expect, test, type Locator, type Page } from '@playwright/test';

import { binderTitle, createProject, firstChapter, makeUnder, openSettings, waitForSaved } from './support.js';
import type * as InterfaceModule from '../apps/desktop/src/app/interface.js';

const STORYBOARD_MODULE = '**/src/media/StoryboardView.tsx*';
const PROMPT_PACK_MODULE = '**/src/media/PromptPackPanel.tsx*';
/** The Ink compiler (inkjs), which the dev server serves as one pre-bundled module. */
const INK_COMPILER_MODULE = '**/.vite/deps/inkjs_full*';

test('a failed Modern load is named beside the interface choice and Classic remains selectable', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const path = '/src/app/interface.ts';
    const { setModernShellLoader } = await import(path) as typeof InterfaceModule;
    setModernShellLoader(() => Promise.reject(new Error('Simulated offline chunk.')));
  });
  const settings = await openSettings(page, { tab: 'appearance' });
  await settings.locator('input[name="shell"]').nth(1).check();
  await expect(settings.getByTestId('interface-choice')).toHaveAttribute('data-state', 'failed');
  await expect(settings.getByRole('alert')).toContainText('Modern could not load. The current interface is still in use. Try again or choose Classic.');
  await settings.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(settings.getByTestId('interface-choice')).toHaveAttribute('data-state', 'failed');
  await settings.locator('input[name="shell"]').nth(0).check();
  await expect(settings.getByTestId('interface-choice')).toHaveAttribute('data-state', 'ready');
  await expect(settings.getByRole('alert')).toHaveCount(0);
});

/** Holds every request for `module` until the returned release is called, so the view's loading line can be seen. */
async function holdModule(page: Page, module: string): Promise<() => void> {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(module, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

/** Answers every request for `module` with code that throws; returns whether a request has been answered so. */
async function failModule(page: Page, module: string): Promise<() => boolean> {
  let intercepted = false;
  await page.route(module, async (route) => {
    intercepted = true;
    await route.fulfill({ status: 200, contentType: 'text/javascript', body: 'throw new Error("simulated module load failure");' });
  });
  return () => intercepted;
}

/** Expects the failure to offer Try again and Reload. */
async function expectRecoverable(failure: Locator): Promise<void> {
  await expect(failure.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(failure.getByRole('button', { name: 'Reload' })).toBeVisible();
}

/** After a retry the view opens, or says it `still` could not load, and its Reload then opens the project again at `row`. */
async function openOrReload(page: Page, view: Locator, still: Locator, project: string, row: string): Promise<void> {
  await expect(view.or(still)).toBeVisible();
  if (await still.isVisible()) {
    await still.getByRole('button', { name: 'Reload' }).click();
    await page.getByRole('listitem').filter({ hasText: project }).getByRole('button', { name: 'Open' }).click();
    await binderTitle(page, row).click();
  }
  await expect(view).toBeVisible();
}

test('a view says it is loading while its code arrives, then opens', async ({ page }) => {
  await createProject(page, 'Loading Lines');
  const release = await holdModule(page, STORYBOARD_MODULE);
  await makeUnder(page, 'Manuscript', 'New storyboard here');
  await expect(page.getByRole('status').filter({ hasText: 'Loading Storyboard' })).toBeVisible();
  release();
  await expect(page.getByRole('region', { name: 'Storyboard: Storyboard' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Loading Storyboard' })).toHaveCount(0);
});

test('a view whose module fails to load says so, leaves the rest of the app working, and opens again after Reload', async ({ page }) => {
  const intercepted = await failModule(page, STORYBOARD_MODULE);
  await createProject(page, 'Offline Board');
  await makeUnder(page, 'Manuscript', 'New storyboard here');
  await expect.poll(intercepted).toBe(true);

  const failure = page.getByRole('alert').filter({ hasText: 'Storyboard could not be loaded' });
  await expect(failure).toBeVisible();
  await expectRecoverable(failure);
  // The binder still answers, so the writer can leave the item.
  await binderTitle(page, await firstChapter(page)).click();
  await expect(failure).toHaveCount(0);

  // The code is reachable again. Some browsers retry a failed import and open the board; Chromium keeps the failure for the life of
  // the page and says so. Either way the pane is never blank, and Reload gets the board.
  await page.unroute(STORYBOARD_MODULE);
  await binderTitle(page, 'Storyboard').click();
  const board = page.getByRole('region', { name: 'Storyboard: Storyboard' });
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(board.or(retry)).toBeVisible();
  if (await retry.isVisible()) await retry.click();
  const still = page.getByRole('alert').filter({ hasText: 'Storyboard still could not be loaded' });
  await openOrReload(page, board, still, 'Offline Board', 'Storyboard');
});

test('the prompt pack tab fails on its own without taking the board with it', async ({ page }) => {
  const intercepted = await failModule(page, PROMPT_PACK_MODULE);
  await createProject(page, 'Pack Tab');
  await makeUnder(page, 'Manuscript', 'New storyboard here');
  await expect(page.getByRole('region', { name: 'Storyboard: Storyboard' })).toBeVisible();

  await page.getByRole('radio', { name: 'Prompt pack' }).click();
  await expect.poll(intercepted).toBe(true);
  const failure = page.getByRole('alert').filter({ hasText: 'The prompt pack could not be loaded' });
  await expect(failure).toBeVisible();
  // The board's header and its tabs are still there: only the tab's body failed.
  await expect(page.getByRole('region', { name: 'Storyboard: Storyboard' })).toBeVisible();
  await page.getByRole('radio', { name: 'Board', exact: true }).click();
  await expect(failure).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Board', exact: true })).toBeChecked();
});

test('the dialogue view says the Ink compiler is loading while it arrives, then opens and checks the Ink', async ({ page }) => {
  await createProject(page, 'Compiler Wait');
  const release = await holdModule(page, INK_COMPILER_MODULE);
  await makeUnder(page, 'Manuscript', 'New dialogue here');
  await expect(page.getByRole('status').filter({ hasText: 'Loading the Ink compiler' }).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Dialogue: Untitled dialogue' })).toHaveCount(0);
  release();
  await expect(page.getByRole('region', { name: 'Dialogue: Untitled dialogue' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Loading the Ink compiler' })).toHaveCount(0);
  // The compiler answers: the Inspector's counts are read from it.
  await expect(page.getByLabel('Structure of the container')).toBeVisible();
});

test('a compiler that cannot be fetched says so, offers Try again and Reload, and leaves the rest of the app working', async ({ page }) => {
  await createProject(page, 'Compiler Offline');
  await page.route(INK_COMPILER_MODULE, (route) => route.abort());
  await makeUnder(page, 'Manuscript', 'New dialogue here');

  const failure = page.getByRole('alert').filter({ hasText: 'The Ink compiler could not be loaded' }).first();
  await expect(failure).toBeVisible();
  await expectRecoverable(failure);
  // The container's settings do not need the compiler, and the binder still answers.
  await expect(page.getByTestId('dialogue-meta')).toBeVisible();
  await binderTitle(page, await firstChapter(page)).click();
  await expect(page.getByRole('region', { name: 'Dialogue: Untitled dialogue' })).toHaveCount(0);

  // The network is back. Some browsers retry a failed import; Chromium keeps the failure for the life of the page and says so, with
  // Reload as the main button. Either way the writer is never left with a blank pane.
  await page.unroute(INK_COMPILER_MODULE);
  await binderTitle(page, 'Untitled dialogue').click();
  await page.getByRole('button', { name: 'Try again' }).first().click();
  const region = page.getByRole('region', { name: 'Dialogue: Untitled dialogue' });
  const still = page.getByRole('alert').filter({ hasText: 'The Ink compiler still could not be loaded' }).first();
  await openOrReload(page, region, still, 'Compiler Offline', 'Untitled dialogue');
});

test('a project with no dialogue never fetches the Ink compiler', async ({ page }) => {
  const requested: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('inkjs')) requested.push(request.url());
  });
  await createProject(page, 'Plain Prose');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await waitForSaved(page);
  expect(requested).toEqual([]);
});
