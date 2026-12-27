import { expect, test, type Locator, type Page } from '@playwright/test';

import { createProject, hook, newScene, waitForSaved } from './support.js';

/**
 * The manuscript's Discuss-selection gesture (sources-and-evidence.md §4.1): a selection in the editor opens the agent
 * panel with the passage attached and the document pinned — and nothing is sent until the writer sends it.
 */

/** A new project `name` with the scene The Mill open in the editor, its one sentence typed and saved; resolves to the editor. */
async function millScene(page: Page, name: string): Promise<Locator> {
  await createProject(page, name);
  await newScene(page, 'The Mill');
  const surface = page.getByRole('textbox', { name: 'Document text' });
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await surface.fill('The mill wheel turned beside the dark water.');
  await waitForSaved(page);
  return surface;
}

/** Selects "mill wheel" in the scene and opens the selection menu with the keyboard. */
async function selectPassage(page: Page, surface: Locator): Promise<void> {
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
  // The editor learns of a selection a moment after the page holds it, and the menu opens only on a selection the editor has.
  await expect.poll(() => hook(page, 'selection')).not.toBeNull();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Discuss selection' })).toBeVisible();
}

test('a selection in the manuscript opens the panel with the passage attached and nothing sent', async ({ page }) => {
  const surface = await millScene(page, 'Manuscript Passage Book');
  await selectPassage(page, surface);
  await page.getByRole('menuitem', { name: 'Discuss selection' }).click();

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
  const surface = await millScene(page, 'Passage Clipboard Book');

  // Copy keeps the passage in the scene, and the clipboard carries it: pasting into the intent box is the round trip.
  await selectPassage(page, surface);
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
  await selectPassage(page, surface);
  await page.getByRole('menuitem', { name: 'Cut' }).click();
  await expect(surface).toContainText('The turned beside the dark water.');
  await expect(surface).not.toContainText('mill wheel');
  await intent.click();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(intent).toHaveValue('mill wheel');
});

test('a menu opened from the keyboard stays under the pointer until the click lands', async ({ page }) => {
  const surface = await millScene(page, 'Passage Pointer Book');
  await selectPassage(page, surface);
  // A press takes the selection away, and a person holds the button a moment before letting go.
  await page.getByRole('menuitem', { name: 'Discuss selection' }).click({ delay: 200 });
  await expect(page.getByRole('list', { name: 'Attached passages for the next request' })).toContainText('mill wheel');
});
