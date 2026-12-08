import { expect, test } from '@playwright/test';

import { createProject, waitForSaved } from './support.js';

/**
 * The manuscript's Discuss-selection gesture (sources-and-evidence.md §4.1): a selection in the editor opens the agent
 * panel with the passage attached and the document pinned — and nothing is sent until the writer sends it.
 */

test('a selection in the manuscript opens the panel with the passage attached and nothing sent', async ({ page }) => {
  await createProject(page, 'Manuscript Passage Book');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('The Mill');
  await page.keyboard.press('Enter');
  const surface = page.getByRole('textbox', { name: 'Document text' });
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await surface.fill('The mill wheel turned beside the dark water.');
  await waitForSaved(page);

  // The writer selects a passage in the scene and opens its menu with the keyboard.
  await surface.evaluate((element) => {
    const text = element.querySelector('p')?.firstChild;
    if (text === null || text === undefined) return;
    const range = document.createRange();
    range.setStart(text, 4);
    range.setEnd(text, 14);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await surface.evaluate((element) => element.focus());
  await page.keyboard.press('Shift+F10');
  const discussItem = page.getByRole('menuitem', { name: 'Discuss selection' });
  await expect(discussItem).toBeVisible();
  await discussItem.click();

  // Nothing is sent: the passage waits as a chip, its document is pinned, the seed sits editable in the intent box.
  const intent = page.getByRole('combobox', { name: 'Intent' });
  await expect(intent).toHaveValue('What does this passage say, and what supports it? Cite the original passages.');
  const chip = page.getByRole('list', { name: 'Attached passages for the next request' });
  await expect(chip).toContainText('The Mill');
  await expect(chip).toContainText('manuscript');
  // The quote's first words tell two passages of one document apart.
  await expect(chip).toContainText('mill wheel');
  const choices = page.getByRole('list', { name: 'Context choices for the next request' });
  await expect(choices).toContainText('Pinned');
  await expect(choices).toContainText('The Mill');
  await expect(page.locator('.agent-turn')).toHaveCount(0);

  // The chip's own remove button takes the passage back off the request.
  await chip.getByRole('button').first().click();
  await expect(page.getByRole('list', { name: 'Attached passages for the next request' })).toHaveCount(0);
});

test("the selection menu's Copy and Cut run through the editor like the keyboard", async ({ page }) => {
  await createProject(page, 'Passage Clipboard Book');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('The Mill');
  await page.keyboard.press('Enter');
  const surface = page.getByRole('textbox', { name: 'Document text' });
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await surface.fill('The mill wheel turned beside the dark water.');
  await waitForSaved(page);

  const selectPassage = async (): Promise<void> => {
    await surface.evaluate((element) => {
      const text = element.querySelector('p')?.firstChild;
      if (text === null || text === undefined) return;
      const range = document.createRange();
      range.setStart(text, 4);
      range.setEnd(text, 14);
      const selection = globalThis.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await surface.evaluate((element) => element.focus());
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Discuss selection' })).toBeVisible();
  };

  // Copy keeps the passage in the scene, and the clipboard carries it: pasting into the intent box is the round trip.
  await selectPassage();
  await page.getByRole('menuitem', { name: 'Copy' }).click();
  await expect(surface).toContainText('The mill wheel turned beside the dark water.');
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const intent = page.getByRole('combobox', { name: 'Intent' });
  await intent.click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(intent).toHaveValue('mill wheel');

  // Cut takes the passage out of the scene, and the clipboard still carries it.
  await intent.fill('');
  await surface.click();
  await selectPassage();
  await page.getByRole('menuitem', { name: 'Cut' }).click();
  await expect(surface).toContainText('The turned beside the dark water.');
  await expect(surface).not.toContainText('mill wheel');
  await intent.click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(intent).toHaveValue('mill wheel');
});
