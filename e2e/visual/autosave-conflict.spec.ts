import { expect, test } from '@playwright/test';
import { showAutosaveConflict } from '../autosave-conflict-support.js';
import { STILL, still } from './still.js';

for (const shell of ['classic', 'modern'] as const) {
  for (const locale of ['en', 'de'] as const) {
    test(`${shell}: the document conflict in ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await still(page, { scheme: 'light' });
      await showAutosaveConflict(page, shell, locale);
      const status = page.getByTestId('document-save-state');
      await status.scrollIntoViewIfNeeded();
      await expect(page.locator('.editor-status')).toHaveScreenshot(`${shell === 'classic' ? 'classic-light' : 'modern-light-glass'}-autosave-conflict-${locale}.png`, STILL);
    });
  }
}
