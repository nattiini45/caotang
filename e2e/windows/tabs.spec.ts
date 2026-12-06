import { expect, type Locator, type Page } from '@playwright/test';
import { test } from '../test.js';

import { NO_PIN } from '../classic-pin.js';
import { waitForSaved } from '../support.js';

/**
 * Tabbed document windows (window-manager.md §3.3 rule 1a, W-3, #988): binder opens go into tabs, a tab drags out into its own window
 * or onto another window's strip, the keyboard does the same, presets arrange the windows, and each window keeps its own editor, so
 * two scenes are written side by side and each saves to its own file.
 */

test.use({ storageState: NO_PIN });

const docs = (page: Page): Locator => page.getByTestId('wm-window-document');
const docWith = (page: Page, title: string): Locator => docs(page).filter({ has: page.getByRole('tab', { name: title, exact: true }) });
const live = (page: Page): Locator => page.getByTestId('wm-live');
const text = (w: Locator): Locator => w.getByRole('textbox', { name: 'Document text' });

async function project(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('caotang.interface', 'modern');
    localStorage.setItem('caotang.modern.windows', 'on');
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Harbour Book');
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByTestId('wm-window-binder').getByRole('button', { name: 'Create Chapter 1' }).click();
}

async function scene(page: Page, title: string): Promise<void> {
  const binder = page.getByTestId('wm-window-binder');
  await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await binder.getByRole('textbox', { name: 'Rename Untitled' }).fill(title);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: title, exact: true })).toHaveAttribute('aria-selected', 'true');
}

async function drag(page: Page, from: Locator, to: { x: number; y: number }): Promise<void> {
  const b = await from.boundingBox();
  if (b === null) throw new Error('no box');
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  const b = await locator.boundingBox();
  if (b === null) throw new Error('no box');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

test('the open chord guard keeps a repeated Enter out of the editor', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page, 'One');

  const row = page.getByTestId('wm-window-binder').locator('.row', { hasText: 'One' }).first();
  await row.focus();
  await expect(row).toBeFocused();
  await page.keyboard.down('Control');
  await page.keyboard.down('Enter');

  await expect(docs(page)).toHaveCount(1);
  const opened = docWith(page, 'One');
  await expect(text(opened)).toBeFocused();
  const repeat = await text(opened).evaluate((element) => {
    let seen = false;
    element.addEventListener('keydown', () => { seen = true; }, { once: true });
    const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, repeat: true, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return { seen, defaultPrevented: event.defaultPrevented };
  });
  await page.keyboard.up('Enter');
  await page.keyboard.up('Control');
  expect(repeat).toEqual({ seen: false, defaultPrevented: true });
});


test('Ctrl+Enter in the binder rename field stays text entry', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page, 'One');

  const row = page.getByTestId('wm-window-binder').locator('.row', { hasText: 'One' }).first();
  await row.focus();
  await page.keyboard.press('F2');
  const rename = page.getByRole('textbox', { name: 'Rename One' });
  await expect(rename).toBeFocused();
  await page.keyboard.press('Control+Enter');

  await expect(rename).toHaveCount(0);
  await expect(text(docWith(page, 'One'))).not.toBeFocused();
  await expect(docs(page)).toHaveCount(1);
});

test('three scenes open as three tabs in one window, and a tab dragged out gets its own window', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page, 'One');
  await scene(page, 'Two');
  await scene(page, 'Three');
  await expect(docs(page)).toHaveCount(1);
  await expect(docs(page).getByRole('tab')).toHaveText(['One', 'Two', 'Three']);
  await expect(docs(page).locator('.wm-title')).toHaveText('Three');

  await page.getByRole('tab', { name: 'One', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'One', exact: true })).toHaveAttribute('aria-selected', 'true');

  await drag(page, page.getByRole('tab', { name: 'Two', exact: true }), { x: 900, y: 600 });
  await expect(docs(page)).toHaveCount(2);
  await expect(docWith(page, 'Two').getByRole('tab')).toHaveText(['Two']);
  await expect(docWith(page, 'One').getByRole('tab')).toHaveText(['One', 'Three']);
  await expect(live(page)).toHaveText('Two moved to a new window');

  await page.getByRole('tab', { name: 'One', exact: true }).click();
  await page.getByRole('tab', { name: 'One', exact: true }).click({ button: 'middle' });
  await expect(docWith(page, 'Three').getByRole('tab')).toHaveText(['Three']);
});

test('two windows side by side each keep their own editor and save to their own scene', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page, 'One');
  await scene(page, 'Two');
  await page.keyboard.press('Control+Alt+n');
  await expect(docs(page)).toHaveCount(2);
  await expect(live(page)).toHaveText('Two moved to a new window');

  await page.keyboard.press('Control+Alt+1');
  await expect(docs(page).nth(0)).toHaveAttribute('data-state', 'snapped');
  await expect(docs(page).nth(1)).toHaveAttribute('data-state', 'snapped');
  await expect(live(page)).toHaveText(/^Side by side: /);

  await text(docWith(page, 'One')).click();
  await page.keyboard.type('The tide came in early.');
  await text(docWith(page, 'Two')).click();
  await page.keyboard.type('Nobody waited on the quay.');
  await expect(text(docWith(page, 'One'))).toHaveText('The tide came in early.');
  await waitForSaved(page);
  await expect(page.getByTestId('windowed-desktop')).toHaveAttribute('data-layout-save', 'saved');

  await page.reload();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(docs(page)).toHaveCount(2);
  await expect(text(docWith(page, 'One'))).toHaveText('The tide came in early.');
  await expect(text(docWith(page, 'Two'))).toHaveText('Nobody waited on the quay.');
});

test('a tab dropped on another window joins it, and Ctrl+Alt+PageUp and PageDown switch tabs', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page, 'One');
  await scene(page, 'Two');
  await scene(page, 'Three');
  await page.keyboard.press('Control+Alt+n');
  await expect(docs(page)).toHaveCount(2);
  await page.keyboard.press('Control+Alt+1');
  await expect(docWith(page, 'Three')).toHaveAttribute('data-state', 'snapped');

  const target = await centre(docWith(page, 'Three').getByRole('tablist'));
  await drag(page, page.getByRole('tab', { name: 'One', exact: true }), { x: target.x + 60, y: target.y });
  await expect(docs(page)).toHaveCount(2);
  await expect(docWith(page, 'Three').getByRole('tab')).toHaveText(['Three', 'One']);
  await expect(page.getByRole('tab', { name: 'One', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(live(page)).toHaveText('One moved to another window');

  await page.keyboard.press('Control+Alt+PageUp');
  await expect(page.getByRole('tab', { name: 'Three', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Alt+PageDown');
  await expect(page.getByRole('tab', { name: 'One', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('tab', { name: 'Three', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to new window' }).click();
  await expect(docs(page)).toHaveCount(3);
  await expect(docWith(page, 'Three').getByRole('tab')).toHaveText(['Three']);
});

test('opening a scene that is already open brings its tab forward instead of opening it twice', { tag: '@modern' }, async ({ page }) => {
  await project(page);
  await scene(page, 'One');
  await scene(page, 'Two');
  await page.keyboard.press('Control+Alt+n');
  await expect(docs(page)).toHaveCount(2);
  await page.getByTestId('wm-window-binder').getByRole('treeitem', { name: /One/ }).click();
  await expect(docs(page)).toHaveCount(2);
  await expect(page.getByRole('tab', { name: 'One', exact: true })).toHaveCount(1);
  await expect(docWith(page, 'One')).toHaveAttribute('data-focused', '');

  await page.getByRole('tab', { name: 'One', exact: true }).click({ button: 'middle' });
  await expect(docs(page)).toHaveCount(1);
  await page.getByTestId('wm-window-binder').getByRole('treeitem', { name: /One/ }).focus();
  await page.keyboard.press('Control+Enter');
  await expect(docs(page)).toHaveCount(2);
  await expect(docWith(page, 'One').getByRole('tab')).toHaveText(['One']);
  await expect(docWith(page, 'One')).toHaveAttribute('data-focused', '');
});

test('a seventh editor unloads while minimised and reopens its scene from disk', { tag: '@modern' }, async ({ page }) => {
  test.slow();
  await project(page);
  const names = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'];
  for (const name of names) await scene(page, name);
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('Control+Alt+n');
    await expect(docs(page)).toHaveCount(i + 2);
    await page.keyboard.press('Control+Alt+m');
  }
  await expect(docs(page)).toHaveCount(7);
  await page.keyboard.press('Control+Alt+m');
  for (const name of names) {
    await page.getByRole('toolbar', { name: 'Windows' }).getByRole('button', { name, exact: true }).click();
    await text(docWith(page, name)).click();
    await page.keyboard.type(`Words of ${name}.`);
    await waitForSaved(page);
    await page.keyboard.press('Control+Alt+m');
    await expect(docWith(page, name)).toBeHidden();
  }
  await expect(page.locator('[data-testid="wm-window-document"][data-editor="unloaded"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="wm-window-document"][data-editor="mounted"]')).toHaveCount(6);
  const unloaded = page.locator('[data-testid="wm-window-document"][data-editor="unloaded"]');
  const name = await unloaded.locator('.wm-tab-title').textContent();
  if (name === null) throw new Error('no tab');
  await page.getByRole('toolbar', { name: 'Windows' }).getByRole('button', { name, exact: true }).click();
  const back = docWith(page, name);
  await expect(back).toHaveAttribute('data-editor', 'mounted');
  await expect(text(back)).toHaveText(`Words of ${name}.`);
});
