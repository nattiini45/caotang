import { expect, type Locator, type Page } from '@playwright/test';
import { test } from '../test.js';

import { NO_PIN } from '../classic-pin.js';
import { waitForSaved } from '../support.js';

/**
 * Every view a window (window-manager.md §3.1, §4, W-4, #989): Start opens each surface as a window of its own and a second open brings
 * it forward; the palette lists the window commands; the layout keeps the new windows across a reload; Scene info's requests open its
 * window (#998).
 */

test.use({ storageState: NO_PIN });

const win = (page: Page, kind: string): Locator => page.getByTestId(`wm-window-${kind}`);
const taskbar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Windows' });
const live = (page: Page): Locator => page.getByTestId('wm-live');

/** Start's entries in order, with the window kind each opens. */
const START = [
  ['Write', 'document'],
  ['Board', 'board'],
  ['Timeline', 'timeline'],
  ['Codex', 'codex'],
  ['Pictures', 'pictures'],
  ['Sources', 'sources'],
  ['Binder', 'binder'],
  ['Scene info', 'inspector'],
  ['Findings', 'findings'],
  ['Activity', 'activity'],
  ['Trace', 'trace'],
  ['Agent', 'agent'],
] as const;

async function project(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('caotang.interface', 'modern');
    localStorage.setItem('caotang.modern.windows', 'on');
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Harbour Book');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(win(page, 'binder')).toBeVisible();
}

/** A chapter with one scene, written in, open in the page. */
async function scene(page: Page): Promise<void> {
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Create Chapter 1' }).click();
  await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('The Landing');
  await page.keyboard.press('Enter');
  await win(page, 'document').getByRole('textbox', { name: 'Document text' }).fill('The boat came in with the tide.');
  await waitForSaved(page);
}

async function start(page: Page, item: string): Promise<void> {
  await page.getByTestId('wm-start').click();
  const menu = page.getByRole('menu', { name: 'Start' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: item, exact: true }).click();
}

/**
 * Start by keyboard: a desktop with every window open paints slowly in WebKit, so the pointer's stability check may never settle there;
 * the keys reach the same items.
 */
async function startByKeys(page: Page, item: string): Promise<void> {
  await page.getByTestId('wm-start').press('Enter');
  const entry = page.getByRole('menu', { name: 'Start' }).getByRole('menuitem', { name: item, exact: true });
  await entry.focus();
  await entry.press('Enter');
}

async function palette(page: Page, query: string, label: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k');
  const dialog = page.getByRole('dialog', { name: 'Search and commands' });
  await dialog.getByRole('combobox', { name: 'Search scenes, codex and commands' }).fill(query);
  await dialog.getByRole('option').filter({ has: page.locator('.modern-palette-label', { hasText: new RegExp(`^${label}$`) }) }).first().click();
  await expect(dialog).toHaveCount(0);
}

test('Start opens every surface as a window of its own, and a second open brings it forward', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await page.getByTestId('wm-start').click();
  const menu = page.getByRole('menu', { name: 'Start' });
  await expect(menu.getByRole('menuitem')).toHaveText([...START.map(([label]) => label), 'Arrange side by side', 'Arrange in three columns', 'Arrange in a grid', 'Arrange beside the agent', 'Search…', 'Projects', 'Settings']);
  await page.keyboard.press('Escape');

  for (const [label, kind] of START) {
    await startByKeys(page, label);
    await expect(win(page, kind)).toHaveCount(1);
    await expect(win(page, kind)).toBeVisible();
    await expect(win(page, kind)).toHaveAttribute('data-focused', '');
  }
  await expect(win(page, 'board').locator('.corkboard')).toBeVisible();
  await expect(win(page, 'codex').getByRole('searchbox', { name: 'Search the codex' })).toBeVisible();
  // Each window has its own taskbar button, after the four that are always there.
  await expect(taskbar(page).getByRole('button')).toHaveText(['Binder', 'Harbour Book', 'Scene info', 'Agent', 'Board', 'Timeline', 'Codex', 'Pictures', 'Sources', 'Findings', 'Activity', 'Trace']);

  // A second open brings the window forward instead of opening another.
  await startByKeys(page, 'Board');
  await expect(win(page, 'board')).toHaveCount(1);
  await expect(win(page, 'board')).toHaveAttribute('data-focused', '');
  await expect(live(page)).toHaveText('Board focused');

  // A minimised window comes back from Start (the taskbar button of the window in front minimises it).
  const codex = taskbar(page).getByRole('button', { name: 'Codex', exact: true });
  await codex.press('Enter');
  await expect(win(page, 'codex')).toHaveAttribute('data-focused', '');
  await codex.press('Enter');
  await expect(win(page, 'codex')).toBeHidden();
  await startByKeys(page, 'Codex');
  await expect(win(page, 'codex')).toBeVisible();
  await expect(live(page)).toHaveText('Codex restored');
});

test('Start is reachable by keyboard, and the taskbar buttons have a context menu', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await page.getByTestId('wm-start').focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Start' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Write', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(win(page, 'board')).toBeVisible();

  const button = taskbar(page).getByRole('button', { name: 'Board', exact: true });
  await button.click({ button: 'right' });
  const context = page.getByRole('menu', { name: 'Window' });
  await expect(context.getByRole('menuitem')).toHaveText(['Minimise', 'Maximise', 'Snap to the start half', 'Snap to the end half', 'Close', 'Close the others']);
  await context.getByRole('menuitem', { name: 'Maximise' }).click();
  await expect(win(page, 'board')).toHaveAttribute('data-state', 'maximised');

  await button.focus();
  await page.keyboard.press('Shift+F10');
  await expect(context.getByRole('menuitem', { name: 'Restore' })).toBeVisible();
  await context.getByRole('menuitem', { name: 'Close the others' }).click();
  await expect(win(page, 'board')).toBeVisible();
  await expect(win(page, 'binder')).toHaveCount(0);
  await expect(win(page, 'document')).toHaveCount(0);

  await taskbar(page).getByRole('button', { name: 'Binder', exact: true }).click({ button: 'right' });
  await context.getByRole('menuitem', { name: 'Open' }).click();
  await expect(win(page, 'binder')).toBeVisible();
});

test('the views leave the document window: choosing one in the palette or the binder opens its window', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page);
  await palette(page, 'Board', 'Board');
  await expect(win(page, 'board').locator('.corkboard')).toBeVisible();
  // The page keeps its scene.
  await expect(win(page, 'document').getByRole('textbox', { name: 'Document text' })).toBeVisible();
  await expect(win(page, 'document').locator('.corkboard')).toHaveCount(0);
  // Closed, a second choice opens it again.
  await win(page, 'board').getByRole('button', { name: 'Close Board' }).click();
  await expect(win(page, 'board')).toHaveCount(0);
  await palette(page, 'Board', 'Board');
  await expect(win(page, 'board')).toBeVisible();
  // A chapter chosen in the binder brings an open Board forward, and never opens one over the page.
  await win(page, 'document').locator('.wm-title').click();
  await win(page, 'binder').locator('.row-title', { hasText: /^Chapter 1$/ }).click();
  await expect(win(page, 'board')).toHaveAttribute('data-focused', '');
  await win(page, 'board').getByRole('button', { name: 'Close Board' }).click();
  await win(page, 'binder').locator('.row-title', { hasText: /^Chapter 1$/ }).click();
  await expect(win(page, 'board')).toHaveCount(0);
  await palette(page, 'Findings', 'Findings');
  await expect(win(page, 'findings')).toBeVisible();
});

test('the palette opens a window by name and applies an arrangement', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page);
  await palette(page, 'timeline window', 'Timeline window');
  await expect(win(page, 'timeline')).toBeVisible();
  await expect(win(page, 'timeline')).toHaveAttribute('data-focused', '');
  await palette(page, 'side by side', 'Arrange side by side');
  await expect(live(page)).toHaveText(/^Side by side: /);
  await expect(page.locator('.wm-window[data-state="snapped"]')).toHaveCount(2);
  await palette(page, 'close the window in front', 'Close the window in front');
  await expect(page.locator('.wm-window[data-state="snapped"]')).toHaveCount(1);
});

test('Scene info from the palette and Edit synopsis from the binder open the Scene info window (#998)', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page);
  await expect(win(page, 'inspector')).toHaveCount(0);
  await palette(page, 'Scene info', 'Scene info');
  await expect(win(page, 'inspector')).toBeVisible();
  await expect(win(page, 'inspector').locator('#inspector-synopsis')).toBeFocused();

  await win(page, 'inspector').getByRole('button', { name: 'Close Scene info' }).click();
  await expect(win(page, 'inspector')).toHaveCount(0);
  await win(page, 'binder').locator('.row-title', { hasText: /^The Landing$/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit synopsis' }).click();
  await expect(win(page, 'inspector').locator('#inspector-synopsis')).toBeFocused();
});

test('a reload keeps the Board and Codex windows where they were', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await start(page, 'Board');
  await start(page, 'Codex');
  await win(page, 'codex').getByRole('button', { name: 'Minimise Codex' }).click();
  await expect(win(page, 'codex')).toBeHidden();
  await expect(page.getByTestId('windowed-desktop')).toHaveAttribute('data-layout-save', 'saved');
  await page.reload();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(win(page, 'board')).toBeVisible();
  await expect(win(page, 'board')).toHaveAttribute('data-focused', '');
  await expect(win(page, 'codex')).toHaveAttribute('data-state', 'minimised');
  await expect(page.getByTestId('wm-dropped')).toHaveCount(0);
});
