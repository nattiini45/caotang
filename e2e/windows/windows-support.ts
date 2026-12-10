import { expect, type Locator, type Page } from '@playwright/test';

import { waitForSaved } from '../support.js';

/** What the windowed-desktop specs share (window-manager.md): the windows, the taskbar, Start and the layout's save. Not a spec file. */

export const win = (page: Page, kind: string): Locator => page.getByTestId(`wm-window-${kind}`);
export const taskbar = (page: Page): Locator => page.getByRole('toolbar', { name: 'Windows' });
export const task = (page: Page, name: string): Locator => taskbar(page).getByRole('button', { name, exact: true });
export const live = (page: Page): Locator => page.getByTestId('wm-live');

/** The projects screen in Modern, 1440 by 900, with its Windows switch on unless `windows` is false. */
export async function desktop(page: Page, windows = true): Promise<void> {
  await page.addInitScript((on) => {
    localStorage.setItem('caotang.interface', 'modern');
    if (on) localStorage.setItem('caotang.modern.windows', 'on');
  }, windows);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
}

/** A new project, Harbour Book, made on that screen; with windows on, its Binder window is showing. */
export async function windowedProject(page: Page, windows = true): Promise<void> {
  await desktop(page, windows);
  await page.getByLabel('Project name').fill('Harbour Book');
  await page.getByRole('button', { name: 'Create project' }).click();
  if (windows) await expect(win(page, 'binder')).toBeVisible();
}

/**
 * A scene made in the Binder window (under Chapter 1, made first when the manuscript is empty) and named, so its tab is chosen in a
 * document window; with `text`, written in and saved.
 */
export async function windowedScene(page: Page, title: string, text?: string): Promise<void> {
  const binder = win(page, 'binder');
  const create = binder.getByRole('button', { name: 'Create Chapter 1' });
  if ((await create.count()) > 0) await create.click();
  await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await binder.getByRole('textbox', { name: 'Rename Untitled' }).fill(title);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: title, exact: true })).toHaveAttribute('aria-selected', 'true');
  if (text !== undefined) {
    await win(page, 'document').getByRole('textbox', { name: 'Document text' }).fill(text);
    await waitForSaved(page);
  }
}

/**
 * Chooses `item` from Start. `keys` goes by keyboard: a desktop with many glass windows paints slowly in WebKit, so the pointer's
 * stability check may never settle there, and the keys reach the same items.
 */
export async function fromStart(page: Page, item: string, opts: { keys?: boolean } = {}): Promise<void> {
  const menu = page.getByRole('menu', { name: 'Start' });
  const entry = menu.getByRole('menuitem', { name: item, exact: true });
  if (opts.keys === true) {
    await page.getByTestId('wm-start').press('Enter');
    await entry.focus();
    await entry.press('Enter');
    return;
  }
  await page.getByTestId('wm-start').click();
  await expect(menu).toBeVisible();
  await entry.click();
}

/** The desktop says when its debounced layout write has landed (data-layout-save), so a reload never races the save. */
export async function layoutSaved(page: Page): Promise<void> {
  await expect(page.getByTestId('windowed-desktop')).toHaveAttribute('data-layout-save', 'saved');
}

/** Reloads and opens the project from the projects screen (by pointer, or by `keys`), back on the windowed desktop. */
export async function reopen(page: Page, opts: { keys?: boolean } = {}): Promise<void> {
  await page.reload();
  const open = page.getByRole('button', { name: 'Open', exact: true });
  if (opts.keys === true) await open.press('Enter');
  else await open.click();
  await expect(page.getByTestId('windowed-desktop')).toBeVisible();
}

/** A window's place and size on the desktop, from the properties the desktop writes, so a notice row above it never shifts the reading. */
export async function place(locator: Locator): Promise<{ x: number; y: number; w: number; h: number }> {
  return locator.evaluate((el) => {
    const read = (name: string): number => parseFloat(el.style.getPropertyValue(name));
    return { x: read('--wm-x'), y: read('--wm-y'), w: read('--wm-w'), h: read('--wm-h') };
  });
}
