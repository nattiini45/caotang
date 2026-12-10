import { expect, test, type Page } from '@playwright/test';

import { NO_PIN } from '../classic-pin.js';
import { blur, dismissBanner, landing, shot, still } from './still.js';

/**
 * Modern's bare page (modern-interface.md §15.4, M4 #305): the stage, the wallpaper and the page of paper with one scene on it, at
 * 1,440 by 900, light and dark, with glass and with Reduce transparency. Later Modern issues add their surfaces beside these.
 *
 * As with the Classic snapshots (classic.spec.ts), these run only in the `visual` project in CI's pinned Playwright image, with time
 * fixed and masked, animations off and the caret hidden. They start without the Classic pin and choose Modern themselves.
 */

// A step that cannot happen fails in 15 s, not at the 90 s test timeout: twelve snapshots with two retries each would otherwise wait out
// the job's 20 minutes and be cancelled with no failure to read.
test.use({ storageState: NO_PIN, actionTimeout: 15_000 });

async function start(page: Page, scheme: 'light' | 'dark', solid: boolean): Promise<void> {
  await still(page, { scheme, shell: 'modern', theme: true, solid });
  await page.goto('/');
  await page.getByLabel('Project name').fill('The Lighthouse Keeper');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByTestId('modern-stage')).toBeVisible();
  // The binder is in the sidebar (#307), inert while closed: open it from the tab bar, make the chapter and the scene, and let it close
  // as the pointer leaves.
  await page.getByRole('navigation', { name: 'Binder' }).getByRole('button', { name: 'Binder', exact: true }).click();
  await expect(page.getByTestId('modern-binder')).toHaveAttribute('data-state', 'open');
  await landing(page);
  // The storage notice floats over the page's top until #311 makes notices toasts; dismissed so the baseline shows the bare page.
  await dismissBanner(page);
  await page.mouse.move(1300, 450);
  await expect(page.getByTestId('modern-binder')).toHaveAttribute('data-state', 'closed');
  await blur(page);
}

for (const scheme of ['light', 'dark'] as const) {
  for (const solid of [false, true]) {
    const name = `modern-${scheme}-${solid ? 'solid' : 'glass'}-page`;
    test(`Modern's bare page, ${scheme}, ${solid ? 'reduced transparency' : 'glass'}`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await start(page, scheme, solid);
      await shot(page, name);
    });
  }
}

// The binder sidebar (#307): open from the tab bar on the Binder tab, and pinned with the page moved over, light and dark, glass and solid.
for (const scheme of ['light', 'dark'] as const) {
  for (const solid of [false, true]) {
    for (const pinned of [false, true]) {
      const name = `modern-${scheme}-${solid ? 'solid' : 'glass'}-sidebar-${pinned ? 'pinned' : 'open'}`;
      test(`Modern's binder sidebar, ${scheme}, ${solid ? 'reduced transparency' : 'glass'}, ${pinned ? 'pinned' : 'open'}`, async ({ page }) => {
        test.setTimeout(90_000);
        await page.setViewportSize({ width: 1440, height: 900 });
        await start(page, scheme, solid);
        const binder = page.getByRole('navigation', { name: 'Binder' });
        await binder.getByRole('button', { name: 'Binder', exact: true }).click();
        if (pinned) {
          await binder.getByRole('button', { name: 'Keep open' }).click();
          await page.mouse.move(1300, 450);
          await page.getByRole('textbox', { name: 'Document text' }).click();
        }
        await expect(binder).toHaveAttribute('data-state', 'open');
        await blur(page);
        await shot(page, name);
      });
    }
  }
}

// The ornaments' surfaces (#306): Board, Codex and the open ⋯ menu, light and dark, on glass.
for (const scheme of ['light', 'dark'] as const) {
  for (const surface of ['board', 'codex', 'more'] as const) {
    test(`Modern's ${surface === 'more' ? '⋯ menu' : surface} view, ${scheme}`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await start(page, scheme, false);
      const views = page.getByRole('navigation', { name: 'Views and tools' });
      if (surface === 'board') await views.getByRole('radio', { name: 'Board' }).click();
      if (surface === 'codex') {
        await views.getByRole('radio', { name: 'Codex' }).click();
        // Its views are lazy chunks: the shot waits for the search box, not the "Loading the codex…" line.
        await expect(page.getByRole('searchbox', { name: 'Search the codex' })).toBeVisible();
      }
      if (surface === 'more') {
        await page.getByRole('toolbar', { name: 'Scene' }).getByRole('button', { name: 'More', exact: true }).click();
        await expect(page.getByRole('menu', { name: 'More' })).toBeVisible();
      }
      await blur(page);
      await shot(page, `modern-${scheme}-glass-${surface}`);
    });
  }
}
