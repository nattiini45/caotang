import { expect, test } from '@playwright/test';

import { holdFolderSave, releaseFolderPicker } from '../folder-save-support.js';
import { createProject, waitForSaved, chooseInterfaceLanguage} from '../support.js';
import { masks } from './visual-support.js';
import { STILL, still } from './still.js';

for (const locale of ['en', 'de'] as const) {
  for (const shell of ['classic', 'modern'] as const) {
    test(`${shell}: saving a folder in ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await still(page, { scheme: 'light', shell });
      await holdFolderSave(page);
      await createProject(page, 'The Lighthouse Keeper');
      if (locale === 'de') {
        if (shell === 'modern') {
          await page.getByRole('toolbar', { name: 'Scene' }).getByRole('button', { name: 'More', exact: true }).click();
          await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
        } else {
          await page.getByRole('button', { name: 'Settings', exact: true }).click();
        }
        const settings = page.getByTestId('settings');
        await settings.locator('[data-section="appearance"]').click();
        await chooseInterfaceLanguage(page, settings, 'de');
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
        await page.keyboard.press('Escape');
        await expect(settings).toBeHidden();
        await waitForSaved(page);
      }
      if (shell === 'modern') {
        await page.getByRole('toolbar', { name: locale === 'de' ? 'Szene' : 'Scene' }).getByRole('button', { name: locale === 'de' ? 'Mehr' : 'More', exact: true }).click();
        await page.getByRole('menuitem', { name: locale === 'de' ? 'In Ordner speichern' : 'Save to folder', exact: true }).click();
        await expect(page.getByTestId('modern-more-popover')).toBeHidden();
      } else {
        await expect(page.getByTestId('agent-mode')).toBeVisible();
        await page.getByRole('button', { name: locale === 'de' ? 'In Ordner speichern' : 'Save to folder', exact: true }).click();
      }
      await releaseFolderPicker(page);
      await expect(page.getByTestId('folder-save')).toHaveAttribute('data-state', 'saving');
      await expect(page.getByRole('status').filter({ hasText: locale === 'de' ? 'Das Projekt wird im Ordner gespeichert…' : 'Saving to the folder…' })).toBeInViewport();
      await expect(page).toHaveScreenshot(`${shell === 'modern' ? 'modern-light-glass' : 'classic-light'}-folder-saving-${locale}.png`, { ...STILL, mask: masks(page) });
    });
  }
}
