import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';

/**
 * What the Modern specs share about the stage around the page: #307's binder sidebar, closed and inert until **Binder** in its tab bar
 * opens it, the storage notice that floats at the top centre until it is dismissed, and the wallpapers behind the glass.
 */

/** Every colour a scheme's built-in wallpapers draw (their gradient stops, fills and strokes): the backdrop glass is composited over. */
export function wallpaperColours(scheme: 'light' | 'dark'): string[] {
  const colours = ['harbour', 'mountains', 'dunes', 'lake', 'meadow', 'tide'].flatMap((id) => {
    const svg = readFileSync(fileURLToPath(new URL(`../apps/desktop/src/components/shell/modern/wallpapers/${id}-${scheme}.svg`, import.meta.url)), 'utf8');
    return [...svg.matchAll(/#[0-9a-f]{6}\b/gi)].map((match) => match[0].toLowerCase());
  });
  return [...new Set(colours)];
}

/** Opens #307's sidebar with **Binder** in its tab bar, before the empty manuscript's **Create Chapter 1**. */
export async function openBinder(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Binder' }).getByRole('button', { name: 'Binder', exact: true }).click();
  await expect(page.getByTestId('modern-binder')).toHaveAttribute('data-state', 'open');
}

/** Lets #307's sidebar close as the pointer leaves it, so the page and the window are not behind it. */
export async function leaveBinder(page: Page): Promise<void> {
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  await page.mouse.move(size.width - 60, Math.round(size.height / 2));
  await expect(page.getByTestId('modern-binder')).toHaveAttribute('data-state', 'closed');
}

/**
 * The browser's answer, before the app loads, to whether it keeps this origin's storage: kept, the storage banner stays away; not
 * kept, it shows.
 */
export async function storageKept(page: Page, kept: boolean): Promise<void> {
  await page.addInitScript((answer: boolean) => {
    const storage = (globalThis as unknown as { navigator: { storage?: object } }).navigator.storage;
    if (storage === undefined) return;
    const proto = Object.getPrototypeOf(storage) as Record<string, unknown>;
    proto['persisted'] = async () => answer;
    proto['persist'] = async () => answer;
  }, kept);
}

/** Dismisses the storage notice where the browser has not kept the storage (WebKit here), so nothing lies over the title capsule. */
export async function dismissStorageNotice(page: Page): Promise<void> {
  const banner = page.getByTestId('storage-banner');
  if (!(await banner.isVisible())) return;
  await banner.getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner).toBeHidden();
}
