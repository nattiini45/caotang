import { chooseInterfaceLanguage, openSettings } from '../support.js';
import { expect, test } from '@playwright/test';
import { stopHeldReview } from '../findings-review.js';

test('the Findings review shows a stopped outcome', async ({ page }) => {
  const outcome = await stopHeldReview(page);
  await expect(outcome).toHaveScreenshot('findings-review-stopped.png');
  const settings = await openSettings(page, { via: 'testid', tab: 'appearance' });
  await chooseInterfaceLanguage(page, settings, 'de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await page.keyboard.press('Escape');
  await expect(outcome).toHaveScreenshot('findings-review-stopped-de.png');
});
