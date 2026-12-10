import { expect, type Page } from '@playwright/test';

/**
 * What the Modern specs share about the stage around the page: #307's binder sidebar, closed and inert until **Binder** in its tab bar
 * opens it, and the storage notice that floats at the top centre until it is dismissed.
 */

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
