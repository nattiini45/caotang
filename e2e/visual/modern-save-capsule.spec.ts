import { expect, test } from '@playwright/test';
import { showAutosaveConflict } from '../autosave-conflict-support.js';
import { STILL, still } from './still.js';

for (const scheme of ['light', 'dark'] as const) {
  test(`Modern's German failed-save capsule at 1280 px, ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await still(page, { scheme, theme: true });
    await showAutosaveConflict(page, 'modern', 'de');
    const banner = page.getByTestId('storage-banner');
    if (await banner.isVisible()) await banner.getByRole('button', { name: 'Zurückweisen', exact: true }).click();
    await expect(banner).toBeHidden();
    await page.mouse.move(700, 450);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(page).toHaveScreenshot(`modern-${scheme}-glass-save-conflict-de-1280.png`, { ...STILL, mask: [page.locator('time')] });
  });
}
