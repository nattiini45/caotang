import { expect, type Page } from '@playwright/test';

import { cancelThenChooseAgain, previewOf } from './import-flow.js';
import { chooseFile, expectOneStepImport, scenesOf, type ChosenFile } from './import-support.js';
import { bodyOf, createProject } from './support.js';

/**
 * The tracked-changes manuscript import the Word and OpenDocument specs share: a zipped file chosen in the binder opens the preview with
 * its two chapters, its insertion, deletion and footnote carried, and its format's own carried lines; rejecting the changes re-reads the
 * file, Cancel writes nothing, and Import writes the documents as one step with the accepted text and the footnote. Not a spec file: it
 * is imported.
 */

/** What one office-manuscript spec feeds the shared import: the project, the chosen file and the carried lines only that format reports. */
export interface OfficeManuscript {
  readonly project: string;
  /** The binder input's label ("Word file", "OpenDocument file"). */
  readonly label: string;
  readonly file: ChosenFile;
  /** The carried lines beyond the shared insertion, deletion and footnote lines, when the format reports any. */
  readonly carried?: readonly string[];
}

/**
 * Imports `manuscript` into a new project named `project`: the preview names the two chapters and the carried insertion, deletion and
 * footnote (plus `carried`), rejecting the tracked changes swaps the deleted text back, Cancel writes nothing, and Import writes the
 * chapters and the accepted text in one step.
 */
export async function importOfficeManuscript(page: Page, manuscript: OfficeManuscript): Promise<void> {
  const choose = (): Promise<void> => chooseFile(page, manuscript.label, manuscript.file);
  await createProject(page, manuscript.project);
  await choose();

  const dialog = await previewOf(page, manuscript.file.name);
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');
  const carried = dialog.getByRole('list', { name: 'What the file carried' });
  await expect(carried).toContainText('1 insertion was read');
  await expect(carried).toContainText('1 deletion was read');
  await expect(carried).toContainText('1 note became a footnote of its scene');
  for (const line of manuscript.carried ?? []) await expect(carried).toContainText(line);
  await expect(dialog).toContainText('came at noon');

  // Rejecting the changes re-reads the file in the Worker and swaps the text.
  await dialog.getByRole('group', { name: 'Rules' }).getByLabel('Tracked changes').selectOption('reject');
  await expect(dialog).toContainText('left at dawn');

  await cancelThenChooseAgain(page, dialog, choose);
  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters', chapters: ['The Landing', 'Salt'] });
  const body = await bodyOf(page, scenesOf(tree, 'The Landing')[0]?.id ?? '');
  expect(body).toContain('The ferry came at noon');
  expect(body).toContain('[^1]: At noon exactly.');
}
