/**
 * The paper sheet in the export dialog (storyboard.md §6, the paper-photo round trip). The contact sheet's own option row holds
 * Paper size and Paper frames; the second is offered for the contact sheet only, is kept in the recipe, and turns the pictures
 * into empty frames. The PDF is read as text for its image objects, as the WebP contact-sheet spec does.
 */

import type { Locator, Page } from '@playwright/test';

import { compileIn, CONTACT_SHEET, exportOnly, PNG_1X1, storyboardWithShot } from './export-support.js';
import { expect, test } from './test.js';

const openSheetDialog = (page: Page): Promise<Locator> => exportOnly(page, 'Storyboard');

test('the Paper frames control is offered for the contact sheet only, is kept, and prints empty frames in place of the pictures', async ({ page }) => {
  await storyboardWithShot(page, 'Picture Book', { picture: { name: 'frame.png', mimeType: 'image/png', buffer: PNG_1X1 } });

  const dialog = await openSheetDialog(page);
  const paper = dialog.getByRole('checkbox', { name: /^Paper frames/ });
  await dialog.getByRole('radio', { name: /^Markdown/ }).check();
  await expect(paper).toHaveCount(0);
  await dialog.getByRole('radio', { name: CONTACT_SHEET }).check();
  await expect(paper).toBeVisible();
  await expect(paper).not.toBeChecked();

  // The picture sheet draws the shot's picture.
  const picture = await compileIn(page, dialog);
  expect(picture.name).toContain('(contact sheet).pdf');
  // The 1×1 PNG has alpha, so its image object comes with a soft mask.
  expect(picture.text('latin1').match(/\/Subtype \/Image/g)?.length).toBeGreaterThan(0);

  // The sheet of frames draws none, and the choice is kept in the recipe: it is still on when the dialog is opened again.
  const second = await exportOnly(page, 'Storyboard', CONTACT_SHEET);
  await second.getByRole('checkbox', { name: /^Paper frames/ }).check();
  const blank = await compileIn(page, second);
  expect(blank.name).toContain('(paper frames).pdf');
  const text = blank.text('latin1');
  expect(text.startsWith('%PDF-')).toBe(true);
  expect(text.match(/\/Subtype \/Image/g)).toBeNull();

  const again = await exportOnly(page, 'Storyboard', CONTACT_SHEET);
  await expect(again.getByRole('checkbox', { name: /^Paper frames/ })).toBeChecked();
});
