import { expect, test, type Locator, type Page } from '@playwright/test';

import { createProject, newScene } from './support.js';

/**
 * project-format §2 and ui-modules §2.2: a status or label is the writer's to add. A project starts with no label, so the
 * picker's "+ Add" entry is how the first one is made, and the vocabulary editor is where it is renamed or removed.
 */

/** A new project with a chapter holding one scene, saved: a document the inspector shows, and a status and label can be set on. */
async function sceneInChapter(page: Page, project: string): Promise<void> {
  await createProject(page, project);
  await newScene(page, 'The Landing', { text: 'The boat came in with the tide.' });
}

/** The label chip of the open scene, naming `label` (or no label). */
function labelChip(page: Page, label = 'No label'): Locator {
  return page.getByRole('button', { name: new RegExp(`^Label: ${label}\\. Change label`) });
}

/** Opens the vocabulary editor from the label picker's "+ Add label…" entry, opening the picker from `chip`. */
async function openVocabulary(page: Page, chip: Locator = labelChip(page)): Promise<Locator> {
  await chip.click();
  await page.getByRole('menuitem', { name: '+ Add label…' }).click();
  return page.getByRole('dialog', { name: 'Statuses and labels' });
}

/** Adds the label `name` on the editor's Labels tab. */
async function addLabel(editor: Locator, name: string): Promise<void> {
  await editor.getByRole('button', { name: 'Labels', exact: true }).click();
  await editor.getByRole('textbox', { name: 'New label' }).fill(name);
  await editor.getByRole('button', { name: 'Add label' }).click();
}

/** Sets the label `name` on the scene from the picker, and expects the chip to name it. */
async function chooseLabel(page: Page, name: string): Promise<void> {
  await labelChip(page).click();
  // A term the picker lists is a checkable item, so it is a menuitemradio, not a menuitem.
  await page.getByRole('menuitemradio', { name }).click();
  await expect(labelChip(page, name)).toBeVisible();
}

test('Done and Escape return focus to the label picker the editor was opened from', async ({ page }) => {
  await sceneInChapter(page, 'Focus Vocabulary');
  const chip = labelChip(page);

  const editor = await openVocabulary(page, chip);
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(editor).toHaveCount(0);
  await expect(chip).toBeFocused();

  await openVocabulary(page, chip);
  await expect(editor).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(chip).toBeFocused();
});

test('the first label is added from the inspector picker, and it is set on the scene', async ({ page }) => {
  await sceneInChapter(page, 'Label Book');

  const editor = await openVocabulary(page);
  await expect(editor).toBeVisible();
  await addLabel(editor, 'Act 1');
  await expect(editor.getByRole('textbox', { name: 'Name of Act 1' })).toBeVisible();
  await editor.getByRole('button', { name: 'Done' }).click();
  await chooseLabel(page, 'Act 1');
});

test('a label removed in the editor is taken off the scene that held it, and the undo puts it back', async ({ page }) => {
  await sceneInChapter(page, 'Remove Label');

  // Make a label, and set it on the scene, through the same picker a writer uses.
  const editor = await openVocabulary(page);
  await addLabel(editor, 'Draft pass');
  await editor.getByRole('button', { name: 'Done' }).click();
  await chooseLabel(page, 'Draft pass');

  // Remove it in the editor: the scene loses it, and the activity row says so.
  const again = await openVocabulary(page, labelChip(page, 'Draft pass'));
  await again.getByRole('button', { name: 'Labels', exact: true }).click();
  await again.getByRole('button', { name: 'Remove' }).first().click();
  await again.getByRole('button', { name: 'Done' }).click();
  await expect(labelChip(page)).toBeVisible();

  await page.getByRole('tab', { name: 'Activity' }).click();
  const latest = page.getByRole('list', { name: 'Activity' }).getByRole('listitem').first();
  await expect(latest.locator('.activity-title')).toHaveText('Status or label removed');
  await expect(latest.getByRole('button', { name: 'Undo' })).toBeVisible();
  await latest.getByRole('button', { name: 'Undo' }).click();

  // The undo restored the term and the scene's label together, so the chip shows the label again.
  await expect(labelChip(page, 'Draft pass')).toBeVisible();
});
