import { expect } from '@playwright/test';
import { test } from '../test.js';

import { NO_PIN } from '../classic-pin.js';
import { layoutSaved, place, reopen, task, win, windowedProject } from './windows-support.js';

/**
 * The windowed desktop remembers its layout per project on this device (window-manager.md §8, W-2, #987): a reload brings back each
 * window's place, size, state and the window in front; a smaller browser window scales and clamps it; a record that cannot be read
 * falls back to the first arrangement.
 */

test.use({ storageState: NO_PIN });

/** Places match within a few pixels: the notice row above the desktop can differ by a line between two loads, and a restore scales. */
function expectNear(actual: { x: number; y: number; w: number; h: number }, expected: { x: number; y: number; w: number; h: number }): void {
  for (const key of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(actual[key] - expected[key])).toBeLessThanOrEqual(6);
}

test('a reload brings back every window where it was, as it was', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  await binder.getByRole('button', { name: 'Minimise Binder' }).focus();
  await page.keyboard.press('Control+Alt+ArrowRight');
  await expect(binder).toHaveAttribute('data-state', 'snapped');
  await task(page, 'Agent').click();
  await expect(win(page, 'agent')).toBeVisible();
  await task(page, 'Scene info').click();
  await win(page, 'inspector').getByRole('button', { name: 'Minimise Scene info' }).click();
  await expect(win(page, 'inspector')).toBeHidden();
  const binderPlace = await place(binder);
  const agentPlace = await place(win(page, 'agent'));
  await layoutSaved(page);

  await reopen(page);
  await expect(win(page, 'binder')).toHaveAttribute('data-state', 'snapped');
  expectNear(await place(win(page, 'binder')), binderPlace);
  await expect(win(page, 'agent')).toBeVisible();
  expectNear(await place(win(page, 'agent')), agentPlace);
  await expect(win(page, 'inspector')).toHaveAttribute('data-state', 'minimised');
  await expect(task(page, 'Scene info')).toHaveAttribute('data-state', 'minimised');
});

test('a smaller browser window scales the saved layout and keeps every title bar reachable', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  const binder = win(page, 'binder');
  const title = await binder.locator('.wm-title').boundingBox();
  if (title === null) throw new Error('no title');
  await page.mouse.move(title.x + 20, title.y + 10);
  await page.mouse.down();
  await page.mouse.move(title.x + 900, title.y + 300, { steps: 8 });
  await page.mouse.up();
  const before = await place(binder);
  await layoutSaved(page);

  await page.setViewportSize({ width: 1000, height: 700 });
  await reopen(page);
  const after = await place(win(page, 'binder'));
  expect(after.x).toBeLessThan(before.x);
  const desktop = await page.getByTestId('wm-desktop').boundingBox();
  if (desktop === null) throw new Error('no desktop');
  expect(after.x).toBeLessThanOrEqual(desktop.width - 48);
  expect(after.y).toBeLessThanOrEqual(desktop.height - 32);
});

test('a saved layout that cannot be read falls back to the first arrangement', { tag: '@modern' }, async ({ page }) => {
  await windowedProject(page);
  await layoutSaved(page);
  await page.evaluate(async () => {
    const names = (await indexedDB.databases()).map((d) => d.name ?? '').filter((n) => n.startsWith('caotang-app'));
    for (const name of names) {
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('kv', 'readwrite');
          const store = tx.objectStore('kv');
          const all = store.getAllKeys();
          all.onsuccess = () => {
            for (const key of all.result) if (String(key).startsWith('windows.layout:')) store.put({ key, value: { layout: '{"version":99}', desktop: { w: 1, h: 1 } } });
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      });
    }
  });
  await reopen(page);
  await expect(win(page, 'binder')).toBeVisible();
  await expect(win(page, 'document')).toBeVisible();
  await expect(page.getByTestId('wm-dropped')).toHaveCount(0);
});
