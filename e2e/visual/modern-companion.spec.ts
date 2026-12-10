import { expect, test, type Page } from '@playwright/test';

import { NO_PIN } from '../classic-pin.js';
import { leaveBinder, openBinder } from '../modern-support.js';
import { blur, dismissBanner, landing, shot, still } from './still.js';

/**
 * The agent's companion window (M8, #309; modern-interface.md §15.4): open beside the page at 1,440 by 900 and as a sheet at 1,280 by
 * 800, light and dark, glass and reduced transparency. Like modern.spec.ts, these run only in the `visual` project in CI's pinned
 * image, with time fixed and masked, animations off (reduced motion) and the caret hidden.
 */

// A missing step fails in 15 s instead of holding the job until it is cancelled (#307's finisher).
test.use({ storageState: NO_PIN, actionTimeout: 15_000 });

async function start(page: Page, scheme: 'light' | 'dark', solid: boolean): Promise<void> {
  await still(page, { scheme, shell: 'modern', theme: true, solid });
  await page.goto('/');
  await page.getByLabel('Project name').fill('The Lighthouse Keeper');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByTestId('modern-stage')).toBeVisible();
  await openBinder(page);
  await landing(page);
  await dismissBanner(page);
  await leaveBinder(page);
  // The pointer off every control (it was left on New document), so no hover state is in the picture: the beside shots differed
  // between attempts by the binder buttons' hover border.
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  await page.mouse.move(Math.round(size.width / 2), size.height - 8);
  // The window, opened with its chord, with the panel drawn.
  await page.keyboard.press('ControlOrMeta+j');
  const pane = page.getByRole('complementary', { name: 'Agent' });
  await expect(pane).toBeVisible();
  await expect(pane.getByRole('heading', { name: 'Agent', exact: true })).toBeVisible();
  await blur(page);
}

for (const [width, height, place] of [
  [1440, 900, 'beside'],
  [1280, 800, 'sheet'],
] as const) {
  for (const scheme of ['light', 'dark'] as const) {
    for (const solid of [false, true]) {
      const name = `modern-${scheme}-${solid ? 'solid' : 'glass'}-companion-${place}`;
      test(`Modern's agent window ${place} the page, ${scheme}, ${solid ? 'reduced transparency' : 'glass'}`, async ({ page }) => {
        test.setTimeout(90_000);
        await page.setViewportSize({ width, height });
        await start(page, scheme, solid);
        await shot(page, name);
      });
    }
  }
}
