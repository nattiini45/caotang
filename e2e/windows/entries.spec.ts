import { expect, type Locator, type Page } from '@playwright/test';
import { test } from '../test.js';

import { NO_PIN } from '../classic-pin.js';

/**
 * A window per codex entry and per board folder (window-manager.md §5.10, #1011): the Codex and Board windows follow the selection, and
 * their window menu opens what they show in a window of its own. A second open of the same entry or folder brings its window forward; a
 * reload keeps the pinned windows; an entry that is gone takes its window with it.
 */

test.use({ storageState: NO_PIN });

const byId = (page: Page, id: string): Locator => page.locator(`[data-window="${id}"]`);
const pinned = (page: Page, kind: 'codex' | 'board'): Locator => page.locator(`[data-window^="${kind}:"]:not([data-window="${kind}:main"])`);
const live = (page: Page): Locator => page.getByTestId('wm-live');
const taskbar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Windows' });

async function project(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('caotang.interface', 'modern');
    localStorage.setItem('caotang.modern.windows', 'on');
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Harbour Book');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByTestId('wm-window-binder')).toBeVisible();
}

/**
 * Menus by keyboard: a desktop with several glass windows paints slowly in WebKit, so the pointer's stability check may never settle
 * there (as in views.spec.ts); the keys reach the same items.
 */
async function choose(page: Page, trigger: Locator, item: string): Promise<void> {
  await trigger.press('Enter');
  const entry = page.getByRole('menuitem', { name: item, exact: true });
  await entry.focus();
  await entry.press('Enter');
}

async function start(page: Page, item: string): Promise<void> {
  await choose(page, page.getByTestId('wm-start'), item);
}

/** The window menu of the window that follows the selection: **Open in a window of its own**. */
async function pin(page: Page, id: 'codex:main' | 'board:main', title: string): Promise<void> {
  await choose(page, byId(page, id).getByRole('button', { name: `Window menu for ${title}` }), 'Open in a window of its own');
}

/** A new codex entry, open in the Codex window; its name as the codex gave it. */
async function newEntry(page: Page): Promise<string> {
  const codex = byId(page, 'codex:main');
  // A pinned window opens over the Codex window; its taskbar button brings the Codex window forward again.
  if ((await codex.getAttribute('data-focused')) === null) await taskbar(page).getByRole('button', { name: 'Codex', exact: true }).press('Enter');
  await expect(codex).toHaveAttribute('data-focused', '');
  const back = codex.getByRole('button', { name: /All entries$/ });
  if ((await back.count()) > 0) await back.press('Enter');
  await codex.getByRole('button', { name: 'New entry' }).press('Enter');
  const name = codex.getByRole('textbox', { name: 'Name', exact: true });
  await expect(name).toBeVisible();
  return name.inputValue();
}

async function reopen(page: Page): Promise<void> {
  await expect(page.getByTestId('windowed-desktop')).toHaveAttribute('data-layout-save', 'saved');
  await page.reload();
  await page.getByRole('button', { name: 'Open', exact: true }).press('Enter');
  await expect(page.getByTestId('windowed-desktop')).toBeVisible();
}

test('codex entries and board folders open in windows of their own, once each, and come back after a reload', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  const binder = page.getByTestId('wm-window-binder');
  await binder.getByRole('button', { name: 'Create Chapter 1' }).click();
  await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New folder' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('The Crossing');
  await page.keyboard.press('Enter');
  const [first, second] = ['Chapter 1', 'The Crossing'];
  const folder = (title: string): Locator => binder.getByRole('treeitem', { level: 2 }).filter({ hasText: title }).first();
  await expect(folder(second)).toBeVisible();
  /** Chooses a folder. A pinned window may open over the binder; focus inside the binder brings its window forward first. */
  const choose = async (title: string): Promise<void> => {
    await folder(title).focus();
    await expect(binder).toHaveAttribute('data-focused', '');
    await folder(title).getByText(title, { exact: true }).first().click();
    await expect(folder(title)).toHaveAttribute('aria-selected', 'true');
  };

  await start(page, 'Board');
  await choose(first);
  await pin(page, 'board:main', 'Board');
  await expect(pinned(page, 'board')).toHaveCount(1);
  await expect(live(page)).toHaveText(`${first} opened in a window of its own`);
  await choose(second);
  await pin(page, 'board:main', 'Board');
  await expect(pinned(page, 'board').locator('.wm-title')).toHaveText([first, second]);

  // A second open of the same folder brings its window forward instead of opening another.
  await choose(first);
  await pin(page, 'board:main', 'Board');
  await expect(pinned(page, 'board')).toHaveCount(2);
  await expect(pinned(page, 'board').first()).toHaveAttribute('data-focused', '');
  await expect(live(page)).toHaveText(`${first} focused`);

  await start(page, 'Codex');
  const a = await newEntry(page);
  await pin(page, 'codex:main', 'Codex');
  const b = await newEntry(page);
  await pin(page, 'codex:main', 'Codex');
  await expect(pinned(page, 'codex').locator('.wm-title')).toHaveText([a, b]);
  await expect(pinned(page, 'codex').nth(0).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(a);
  await expect(pinned(page, 'codex').nth(1).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(b);
  await expect(taskbar(page).getByRole('button', { name: a, exact: true })).toBeVisible();

  await reopen(page);
  await expect(pinned(page, 'board').locator('.wm-title')).toHaveText([first, second]);
  await expect(pinned(page, 'codex').locator('.wm-title')).toHaveText([a, b]);
  await expect(pinned(page, 'codex').nth(1).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(b);
  await expect(page.getByTestId('wm-dropped')).toHaveCount(0);
});

test('an entry that is gone closes its window, and a reload does not bring it back', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await start(page, 'Codex');
  const kept = await newEntry(page);
  await pin(page, 'codex:main', 'Codex');
  const gone = await newEntry(page);
  await pin(page, 'codex:main', 'Codex');
  await expect(pinned(page, 'codex')).toHaveCount(2);

  // The project's undo takes back the newest entry, as a delete would.
  await taskbar(page).getByRole('button', { name: 'Binder', exact: true }).focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(pinned(page, 'codex').locator('.wm-title')).toHaveText([kept]);
  await expect(taskbar(page).getByRole('button', { name: gone, exact: true })).toHaveCount(0);

  await reopen(page);
  await expect(pinned(page, 'codex').locator('.wm-title')).toHaveText([kept]);
});
