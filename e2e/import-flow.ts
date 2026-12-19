/**
 * The steps the import specs share beyond import-support.ts: the preview of a chosen file, Cancel and choosing again, an import
 * pressed through to the save, Undo, and the switch to German. Not a spec file: it is imported.
 */

import { expect, type Locator, type Page } from '@playwright/test';

import { expectCancelWritesNothing } from './import-support.js';
import { chooseInterfaceLanguage, openSettings, treeOf, waitForSaved, type TreeNode } from './support.js';

/** A 1×1 RGBA PNG, so the picture pipeline accepts it as a real image. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** The preview of the file named `name` (`Import “name”`), once it is shown. */
export async function previewOf(page: Page, name: string): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: `Import “${name}”` });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Cancel writes nothing; then `choose` opens the same preview again. */
export async function cancelThenChooseAgain(page: Page, dialog: Locator, choose: () => Promise<void>): Promise<void> {
  await expectCancelWritesNothing(page, dialog);
  await choose();
  await expect(dialog).toBeVisible();
}

/**
 * Presses the preview's `button` (by default its last Import button, the one the import's own options name), waits until the preview
 * closes and the project is saved, and resolves to the project's tree.
 */
export async function importAndSave(page: Page, dialog: Locator, button?: string | RegExp): Promise<TreeNode[]> {
  await (button === undefined ? dialog.getByRole('button', { name: /Import/ }).last() : dialog.getByRole('button', { name: button })).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  return treeOf(page);
}

/** The header's Undo, and the save after it. */
export async function undoAndSave(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitForSaved(page);
}

/** Undo on the newest row of the Activity tab. */
export async function undoNewestActivity(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Activity' }).click();
  await page.getByRole('list', { name: 'Activity' }).getByRole('listitem').first().getByRole('button', { name: 'Undo' }).click();
}

/** Switches the interface to German in Settings › Appearance, and closes Settings with Escape. */
export async function switchToGerman(page: Page): Promise<void> {
  const settings = await openSettings(page, { via: 'testid', tab: 'appearance' });
  await chooseInterfaceLanguage(page, settings, 'de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await page.keyboard.press('Escape');
}
