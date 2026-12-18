import { expect, type Page } from '@playwright/test';

import { firstChapter, newScene } from '../support.js';
import { masks } from './visual-support.js';

/**
 * What the visual specs share: the fixed moment, a page made ready to photograph, and the still screenshot. Not a spec file. The
 * pictures compare only with ones CI's pinned image takes (modern-interface.md §15.4), so they run in the `visual` project there.
 */

/** The moment every visual spec's clock starts at, so the times shown never change. */
export const NOW = new Date('2026-06-01T09:00:00Z');

/** A still picture: no animation, no caret, and not one pixel of difference allowed. */
export const STILL = { animations: 'disabled', caret: 'hide', maxDiffPixels: 0 } as const;

/** How the page looks before it loads: its colour scheme, and what local storage holds. */
export interface Look {
  readonly scheme: 'light' | 'dark';
  /** `caotang.interface`. */
  readonly shell?: 'classic' | 'modern';
  /** The scheme kept as the app's own choice too (`caotang.theme`). */
  readonly theme?: boolean;
  /** Reduce transparency (`caotang.modern.transparency`). */
  readonly solid?: boolean;
  /** Modern's Windows switch (`caotang.modern.windows`). */
  readonly windows?: boolean;
}

/** Reduced motion, the look's scheme and storage, and the clock at NOW, all set before the page loads. */
export async function still(page: Page, look: Look): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: look.scheme });
  await page.clock.install({ time: NOW });
  const stored: [string, string][] = [];
  if (look.shell !== undefined) stored.push(['caotang.interface', look.shell]);
  if (look.windows === true) stored.push(['caotang.modern.windows', 'on']);
  if (look.theme === true) stored.push(['caotang.theme', look.scheme]);
  if (look.solid === true) stored.push(['caotang.modern.transparency', 'reduced']);
  if (stored.length > 0) {
    await page.addInitScript((entries) => {
      for (const [key, value] of entries) localStorage.setItem(key, value);
    }, stored);
  }
}

/** Nothing focused, so no focus ring is in the picture. */
export async function blur(page: Page): Promise<void> {
  await page.evaluate(() => (globalThis as unknown as { document: { activeElement: { blur?: () => void } | null } }).document.activeElement?.blur?.());
}

/** The whole page photographed as `name`.png, still, with the times and the save state masked. */
export async function shot(page: Page, name: string): Promise<void> {
  await expect(page).toHaveScreenshot(`${name}.png`, { ...STILL, mask: masks(page) });
}

/** A new project, The Lighthouse Keeper, made from the projects screen and open on Modern's stage. */
export async function lighthouse(page: Page): Promise<void> {
  await page.getByLabel('Project name').fill('The Lighthouse Keeper');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByTestId('modern-stage')).toBeVisible();
}

/** Chapter 1 holding one scene, The Landing, written in and saved; call it once the binder is shown. */
export async function landing(page: Page): Promise<void> {
  await firstChapter(page);
  await newScene(page, 'The Landing', { text: 'The boat came in with the tide. Nobody was on it.' });
}

/** The storage notice dismissed (by its English name), so the picture shows what is under it. */
export async function dismissBanner(page: Page): Promise<void> {
  const banner = page.getByTestId('storage-banner');
  await banner.getByRole('button', { name: 'Dismiss' }).click();
  await expect(banner).toBeHidden();
}
