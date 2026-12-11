/**
 * **Import Obsidian zip…** (issue #281): an Obsidian vault zip chosen in the binder opens in the shared import preview, its
 * wikilinks, comments and highlights resolved and its codex notes as confirmable rows, and Import writes the documents and the
 * codex entry as one `binder.importTree`. Cancel writes nothing.
 */

import type { Page } from '@playwright/test';

import { chaptersOf, chooseFile, expectCancelWritesNothing, expectOneStepImport, scenesOf } from './import-support.js';
import { bodyOf, createProject } from './support.js';
import { expect, test } from './test.js';
import { storedZip } from './zip-entries.js';

const VAULT: Record<string, string> = {
  'One.md': '# Chapter One\n\nThe ferry came at noon. %%a note%% [[Elena|the captain]] ==bright==\n',
  'Two.md': '# Chapter Two\n\nThe letter arrived on a Tuesday.\n',
  'Characters/Elena.md': '---\naliases: [El]\n---\n\nElena is the captain.\n',
};

const choose = (page: Page): Promise<void> => chooseFile(page, 'Obsidian vault zip', { name: 'vault.zip', mimeType: 'application/zip', buffer: storedZip(VAULT) });

test('an Obsidian vault opens with its syntax resolved and a codex row, and Import writes the documents and the codex entry as one step', async ({ page }) => {
  await createProject(page, 'Obsidian Import');
  await choose(page);

  const dialog = page.getByRole('dialog', { name: 'Import “vault.zip”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');
  await expect(dialog.locator('.import-preview-detected')).toContainText('1 codex row');
  // The report counts the resolved Obsidian syntax.
  await expect(dialog.getByRole('list', { name: 'What the import resolved' })).toContainText('1 wikilink became its display text');
  // The codex note is a confirmable row, not silently merged.
  await expect(dialog.getByRole('combobox', { name: 'What to do with Elena', exact: true })).toBeVisible();

  // Cancel writes nothing.
  await expectCancelWritesNothing(page, dialog);

  await choose(page);
  await expect(dialog).toBeVisible();
  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters' });
  expect(chaptersOf(tree)).toEqual(expect.arrayContaining(['Chapter One', 'Chapter Two']));
  const body = await bodyOf(page, scenesOf(tree, 'Chapter One')[0]?.id ?? '');
  // The wikilink became its display text, the highlight kept its text, and the comment left the prose.
  expect(body).toContain('the captain');
  expect(body).toContain('bright');
  expect(body).not.toContain('[[');
  expect(body).not.toContain('%%');
});
