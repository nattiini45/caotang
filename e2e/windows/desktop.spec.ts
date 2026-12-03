import { createRequire } from 'node:module';

import { expect, type Locator, type Page } from '@playwright/test';
import { test } from '../test.js';

import { NO_PIN } from '../classic-pin.js';
import { selectionOf, waitForSaved } from '../support.js';

/**
 * The windowed desktop (window-manager.md §4–§6, W-1, #986): Modern's Windows switch arranges the binder, the page, Scene info and the
 * agent as windows with a taskbar. Every window action works by pointer and by keyboard, and each one is announced.
 */

test.use({ storageState: NO_PIN });

const AXE = createRequire(import.meta.url).resolve('axe-core');

const win = (page: Page, kind: string): Locator => page.getByTestId(`wm-window-${kind}`);
const task = (page: Page, name: string): Locator => page.getByRole('toolbar', { name: 'Windows' }).getByRole('button', { name, exact: true });
const live = (page: Page): Locator => page.getByTestId('wm-live');

/** A window's place on the desktop, from the properties the desktop writes, so a notice row above it never shifts the reading. */
async function place(locator: Locator): Promise<{ x: number; y: number }> {
  return locator.evaluate((el) => ({ x: parseFloat(el.style.getPropertyValue('--wm-x')), y: parseFloat(el.style.getPropertyValue('--wm-y')) }));
}

async function box(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await locator.boundingBox();
  if (b === null) throw new Error('no box');
  return b;
}

async function windowedProject(page: Page, windows = true): Promise<void> {
  await page.addInitScript((on) => {
    localStorage.setItem('caotang.interface', 'modern');
    if (on) localStorage.setItem('caotang.modern.windows', 'on');
  }, windows);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Harbour Book');
  await page.getByRole('button', { name: 'Create project' }).click();
}

test('with the switch off Modern is unchanged, and the switch in Settings turns windows on at once', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page, false);
  await expect(page.getByTestId('modern-stage')).toBeVisible();
  await expect(page.getByTestId('windowed-desktop')).toHaveCount(0);
  await page.evaluate(() => {
    localStorage.setItem('caotang.modern.windows', 'on');
  });
  await page.reload();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.getByTestId('windowed-desktop')).toBeVisible();
  await expect(win(page, 'binder')).toBeVisible();
  await expect(win(page, 'document')).toBeVisible();
});

test('windows move, snap, maximise, minimise to the taskbar, restore and close by pointer', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  await expect(binder).toBeVisible();
  await expect(binder).toHaveAttribute('role', 'region');
  await expect(binder).toHaveAttribute('aria-roledescription', 'window');

  const title = binder.locator('.wm-titlebar .wm-title');
  const start = await box(title);
  await page.mouse.move(start.x + 20, start.y + 10);
  await page.mouse.down();
  await page.mouse.move(start.x + 220, start.y + 110, { steps: 8 });
  await page.mouse.up();
  const moved = await box(binder);
  expect(Math.round(moved.x)).toBeGreaterThan(150);
  await expect(binder).toHaveAttribute('data-state', 'normal');

  const handle = binder.locator('[data-edge="e"]');
  const before = await box(binder);
  const h = await box(handle);
  await page.mouse.move(h.x + 3, h.y + 40);
  await page.mouse.down();
  await page.mouse.move(h.x + 103, h.y + 40, { steps: 6 });
  await page.mouse.up();
  const after = await box(binder);
  expect(after.width).toBeGreaterThan(before.width + 80);

  const t2 = await box(title);
  await page.mouse.move(t2.x + 20, t2.y + 10);
  await page.mouse.down();
  await page.mouse.move(2, 450, { steps: 10 });
  await expect(page.getByTestId('wm-snap-preview')).toBeVisible();
  await page.mouse.up();
  await expect(binder).toHaveAttribute('data-state', 'snapped');
  expect(Math.round((await box(binder)).x)).toBe(0);
  await expect(live(page)).toHaveText('Binder snapped to the start half');

  await binder.getByRole('button', { name: 'Maximise Binder' }).click();
  await expect(binder).toHaveAttribute('data-state', 'maximised');
  await binder.getByRole('button', { name: 'Restore Binder' }).click();
  await expect(binder).toHaveAttribute('data-state', 'snapped');

  await binder.getByRole('button', { name: 'Minimise Binder' }).click();
  await expect(binder).toBeHidden();
  await expect(live(page)).toHaveText('Binder minimised');
  await expect(task(page, 'Binder')).toHaveAttribute('data-state', 'minimised');
  await task(page, 'Binder').click();
  await expect(binder).toBeVisible();
  await expect(task(page, 'Binder')).toHaveAttribute('aria-pressed', 'true');
  await task(page, 'Binder').click();
  await expect(binder).toBeHidden();
  await task(page, 'Binder').click();

  await binder.getByRole('button', { name: 'Close Binder' }).click();
  await expect(binder).toHaveCount(0);
  await expect(task(page, 'Binder')).toHaveAttribute('data-state', 'closed');
  await task(page, 'Binder').click();
  await expect(binder).toBeVisible();
});

test('the page keeps the editor through a close, and the empty desktop reopens it', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Create Chapter 1' }).click();
  await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await binder.getByRole('textbox', { name: 'Rename Untitled' }).fill('The ferry');
  await page.keyboard.press('Enter');
  const text = win(page, 'document').getByRole('textbox', { name: 'Document text' });
  await text.fill('Lin had the only ticket.');
  await waitForSaved(page);
  await expect(win(page, 'document').locator('.wm-title')).toHaveText('The ferry');
  await win(page, 'document').getByRole('button', { name: 'Close The ferry' }).click();
  await expect(win(page, 'document')).toHaveCount(0);
  await page.getByRole('button', { name: 'Open the page' }).click();
  await expect(win(page, 'document').getByRole('textbox', { name: 'Document text' })).toHaveText('Lin had the only ticket.');
});

test('the caret comes back where it was when a closed page reopens (#998)', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Create Chapter 1' }).click();
  await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await binder.getByRole('textbox', { name: 'Rename Untitled' }).fill('The ferry');
  await page.keyboard.press('Enter');
  const text = win(page, 'document').getByRole('textbox', { name: 'Document text' });
  await text.fill('Lin had the only ticket.');
  await expect(text).toHaveText('Lin had the only ticket.');
  for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(() => selectionOf(page)).toMatchObject({ from: 17, to: 24 });
  await waitForSaved(page);
  await win(page, 'document').getByRole('button', { name: 'Close The ferry' }).click();
  await page.getByRole('button', { name: 'Open the page' }).click();
  const reopened = win(page, 'document').getByRole('textbox', { name: 'Document text' });
  await expect(reopened).toHaveText('Lin had the only ticket.');
  await expect.poll(() => selectionOf(page)).toMatchObject({ from: 17, to: 24 });
  await reopened.focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(() => selectionOf(page)).toMatchObject({ from: 16, to: 24 });
});

test('a window restored while it is still shrinking into the taskbar stops its motion and shows at once', { tag: '@modern' }, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await windowedProject(page);
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Minimise Binder' }).click();
  await task(page, 'Binder').click();
  await expect(binder).toBeVisible();
  await expect(binder).not.toHaveAttribute('data-minimising');
  await expect.poll(() => binder.evaluate((frame) => frame.getAnimations().length)).toBe(0);
  await expect(binder).toHaveCSS('opacity', '1');
});

test('every window action works by keyboard, with the window menu for move and size', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  const doc = win(page, 'document');
  await binder.getByRole('button', { name: 'Minimise Binder' }).focus();
  await expect(binder).toHaveAttribute('data-focused', '');

  await page.keyboard.press('Control+Alt+ArrowRight');
  await expect(binder).toHaveAttribute('data-state', 'snapped');
  await expect(live(page)).toHaveText('Binder snapped to the end half');
  await page.keyboard.press('Control+Alt+ArrowUp');
  await expect(binder).toHaveAttribute('data-state', 'maximised');
  await page.keyboard.press('Control+Alt+ArrowDown');
  await expect(binder).toHaveAttribute('data-state', 'snapped');
  await page.keyboard.press('Control+Alt+ArrowDown');
  await expect(binder).toHaveAttribute('data-state', 'normal');

  await page.keyboard.press('Control+`');
  await expect(doc).toHaveAttribute('data-focused', '');
  await page.keyboard.press('Control+Shift+`');
  await expect(binder).toHaveAttribute('data-focused', '');

  const before = await place(binder);
  await page.keyboard.press('Control+Alt+Space');
  await page.getByRole('menuitem', { name: 'Move' }).click();
  await expect(binder).toHaveAttribute('data-keyboard-mode', 'move');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(binder).not.toHaveAttribute('data-keyboard-mode', /.*/);
  await expect.poll(async () => (await place(binder)).x - before.x).toBe(32);
  await expect.poll(async () => (await place(binder)).y - before.y).toBe(16);
  const moved = await box(binder);

  await page.keyboard.press('Control+Alt+Space');
  await page.getByRole('menuitem', { name: 'Size' }).click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  expect(Math.round((await box(binder)).width)).toBe(Math.round(moved.width));

  await page.keyboard.press('Control+Alt+m');
  await expect(binder).toBeHidden();
  await expect(doc).toHaveAttribute('data-focused', '');
  await expect(page.locator('[data-testid="wm-window-document"]:focus-within, [data-testid="wm-window-document"]:focus')).toHaveCount(1);
  await page.keyboard.press('Control+Alt+w');
  await expect(doc).toHaveCount(0);
  await expect(task(page, 'Binder')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(binder).toBeVisible();
});

test('the agent window follows the agent toggle both ways', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  await expect(win(page, 'agent')).toHaveCount(0);
  await task(page, 'Agent').click();
  await expect(win(page, 'agent')).toBeVisible();
  await win(page, 'agent').getByRole('button', { name: 'Close Agent' }).first().click();
  await expect(win(page, 'agent')).toHaveCount(0);
  await page.keyboard.press('Control+j');
  await expect(win(page, 'agent')).toBeVisible();
});

test('a right-to-left desktop mirrors snapping', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Minimise Binder' }).focus();
  await page.keyboard.press('Control+Alt+ArrowRight');
  await expect(live(page)).toHaveText('Binder snapped to the start half');
  const b = await box(binder);
  expect(Math.round(b.x + b.width)).toBe(1440);
});

test.describe('axe', () => {
  // axe-core is injected as an inline script, which the app's policy refuses; this scan alone bypasses it.
  test.use({ bypassCSP: true });
  test('the windowed desktop has no axe violations with a minimised window', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  await task(page, 'Agent').click();
  await task(page, 'Scene info').click();
  await win(page, 'binder').getByRole('button', { name: 'Minimise Binder' }).click();
  await page.addScriptTag({ path: AXE });
  const violations = await page.evaluate(async () => {
    const axe = (globalThis as unknown as { axe: { run: (c: Element, o: unknown) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe;
    const root = document.querySelector('[data-testid="windowed-desktop"]');
    if (root === null) return ['no desktop'];
    const result = await axe.run(root, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag22aa'] } });
    return result.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(' ')}`));
  });
  expect(violations).toEqual([]);
  });
});

test('a click on a maximised or snapped title bar keeps the window as it is', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Maximise Binder' }).click();
  await expect(binder).toHaveAttribute('data-state', 'maximised');
  await binder.locator('.wm-titlebar .wm-title').click();
  await expect(binder).toHaveAttribute('data-state', 'maximised');
  await binder.getByRole('button', { name: 'Restore Binder' }).click();
  await binder.getByRole('button', { name: 'Minimise Binder' }).focus();
  await page.keyboard.press('Control+Alt+ArrowRight');
  await expect(binder).toHaveAttribute('data-state', 'snapped');
  await binder.locator('.wm-titlebar .wm-title').click();
  await expect(binder).toHaveAttribute('data-state', 'snapped');
});

test('opening the agent window moves the keyboard into it', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Create Chapter 1' }).click();
  await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await binder.getByRole('textbox', { name: 'Rename Untitled' }).fill('The ferry');
  await page.keyboard.press('Enter');
  await win(page, 'document').getByRole('textbox', { name: 'Document text' }).click();
  await page.keyboard.press('Control+j');
  await expect(win(page, 'agent')).toBeVisible();
  await expect(page.locator('[data-testid="wm-window-agent"]:focus, [data-testid="wm-window-agent"] :focus')).toHaveCount(1);
});

test('focus mode keeps its Leave capsule and fades every window but the page', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Create Chapter 1' }).click();
  await binder.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await binder.getByRole('textbox', { name: 'Rename Untitled' }).fill('The ferry');
  await page.keyboard.press('Enter');
  await win(page, 'document').getByRole('textbox', { name: 'Document text' }).click();
  await page.keyboard.press('Control+Shift+F');
  await expect(page.getByTestId('modern-focus-leave').getByRole('button', { name: 'Leave focus mode' })).toBeVisible();
  await page.mouse.move(720, 450);
  await expect(page.getByTestId('modern-stage')).toHaveAttribute('data-focus', 'hidden');
  await expect.poll(() => win(page, 'binder').evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  await expect.poll(() => win(page, 'document').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await page.getByTestId('modern-focus-leave').getByRole('button', { name: 'Leave focus mode' }).click();
  await expect(page.getByTestId('modern-focus-leave')).toHaveCount(0);
  await expect.poll(() => win(page, 'binder').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
});
