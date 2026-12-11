/**
 * **Import NovelCrafter zip…** (issue #292): a NovelCrafter export zip chosen in the binder opens in the shared import preview,
 * its manuscript split into chapters and its codex entries as confirmable rows with their relations and losses reported, and Import
 * writes the documents and the codex entry as one `binder.importTree`. Cancel writes nothing.
 */

import type { Page } from '@playwright/test';

import { chaptersOf, chooseFile, expectCancelWritesNothing, expectOneStepImport, scenesOf } from './import-support.js';
import { bodyByTitle, bodyOf, createProject, treeOf, waitForSaved } from './support.js';
import { expect, test } from './test.js';
import { storedZip } from './zip-entries.js';

const LABEL = 'NovelCrafter export zip';
const zip = (name: string, entries: Record<string, string>) => ({ name, mimeType: 'application/zip', buffer: storedZip(entries) });
const markdown = (text: string) => ({ name: 'novel.md', mimeType: 'text/markdown', buffer: Buffer.from(text) });

const EXPORT: Record<string, string> = {
  'novel.md': '# Chapter One\n\nThe ferry came at noon.\n\n# Chapter Two\n\nThe letter arrived on a Tuesday.\n',
  'characters/Elena/entry.md': '---\nname: Elena\naliases: [El]\ntags: [captain]\nrole: protagonist\n---\nElena is the ferry captain.\n',
  'characters/Elena/metadata.json': '{"relations":[{"name":"Mara","type":"first mate"}]}',
  'characters/Elena/notes.md': 'She keeps the ledger.\n',
};

const choose = (page: Page): Promise<void> => chooseFile(page, LABEL, zip('export.zip', EXPORT));

test('a NovelCrafter export opens with its manuscript and a codex row, and Import writes the documents and the codex entry as one step', async ({ page }) => {
  await createProject(page, 'NovelCrafter Import');
  await choose(page);

  const dialog = page.getByRole('dialog', { name: 'Import “export.zip”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');
  await expect(dialog.locator('.import-preview-detected')).toContainText('1 codex row');
  // The report keeps the relations and lists what stays in NovelCrafter.
  await expect(dialog.getByRole('list', { name: 'What the import kept' })).toContainText('1 relation listed as a Connection');
  await expect(dialog.getByRole('list', { name: 'What stays in NovelCrafter' })).toContainText('Chats, snippets and prompts are not part of the export.');
  // The codex entry is a confirmable row, not silently merged.
  await expect(dialog.getByRole('combobox', { name: 'What to do with Elena', exact: true })).toBeVisible();

  // Cancel writes nothing.
  await expectCancelWritesNothing(page, dialog);

  await choose(page);
  await expect(dialog).toBeVisible();
  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters' });
  expect(chaptersOf(tree)).toEqual(expect.arrayContaining(['Chapter One', 'Chapter Two']));
  const body = await bodyOf(page, scenesOf(tree, 'Chapter One')[0]?.id ?? '');
  expect(body).toContain('The ferry came at noon.');
  // The codex entry the manuscript does not name is kept as a research page of its own.
  expect(tree.some((node) => node.type === 'document' && node.title === 'Elena')).toBe(true);
});

test('a codex-only export commits its entries as Research pages without a manuscript placeholder', async ({ page }) => {
  await createProject(page, 'NovelCrafter Codex');
  const codexOnly: Record<string, string> = {
    'characters/Elena/entry.md': '---\nname: Elena\naliases: [El]\n---\nElena is the ferry captain.\n',
    'places/The Rock/entry.md': '---\nname: The Rock\n---\nGrey stone above the harbour.\n',
  };
  await chooseFile(page, LABEL, zip('codex.zip', codexOnly));

  const dialog = page.getByRole('dialog', { name: 'Import “codex.zip”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 codex rows');
  await expect(dialog.getByRole('combobox', { name: 'What to do with Elena', exact: true })).toBeVisible();

  // The entries land as Research pages; the shared commit takes codex pages with no document nodes (import-preview.md §5).
  const tree = await expectOneStepImport(page, dialog, { button: /^Import$/, chapters: [] });
  expect(tree.filter((node) => node.parentId === 'research' && node.type === 'document').map((node) => node.title)).toEqual(['Elena', 'The Rock']);
  expect(await bodyByTitle(page, 'Elena')).toContain('Elena is the ferry captain.');
});

test('one Undo takes back the whole export, its codex entry and its research page included', async ({ page }) => {
  await createProject(page, 'NovelCrafter Undo');
  const before = await treeOf(page);
  await choose(page);
  const dialog = page.getByRole('dialog', { name: 'Import “export.zip”' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Import 2 chapters' }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  const after = await treeOf(page);
  expect(after.length).toBeGreaterThan(before.length);

  await page.getByRole('tab', { name: 'Activity' }).click();
  const newest = page.getByRole('list', { name: 'Activity' }).getByRole('listitem').first();
  await newest.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await treeOf(page)).map((node) => node.id).sort()).toEqual(before.map((node) => node.id).sort());
});

test('a manuscript picked beside the codex zip imports with it, in one step', async ({ page }) => {
  await createProject(page, 'NovelCrafter Pair');
  const codexOnly: Record<string, string> = {
    'characters/Elena/entry.md': '---\nname: Elena\naliases: [El]\n---\nElena is the ferry captain.\n',
  };
  const novel = '# Chapter One\n\nThe ferry came at noon.\n\n# Chapter Two\n\nThe letter arrived on a Tuesday.\n';
  await page.locator(`input[type="file"][aria-label="${LABEL}"]`).setInputFiles([zip('codex.zip', codexOnly), markdown(novel)]);

  const dialog = page.getByRole('dialog', { name: 'Import “codex.zip”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');
  await expect(dialog.locator('.import-preview-detected')).toContainText('1 codex row');

  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters', chapters: ['Chapter One', 'Chapter Two'] });
  expect(await bodyOf(page, scenesOf(tree, 'Chapter One')[0]?.id ?? '')).toContain('The ferry came at noon.');
  expect(await bodyByTitle(page, 'Elena')).toContain('Elena is the ferry captain.');
});

test('the export’s own manuscript is named when a file is picked beside it', async ({ page }) => {
  await createProject(page, 'NovelCrafter Both');
  const withBoth: Record<string, string> = {
    'characters/Elena/entry.md': '---\nname: Elena\n---\nElena is the ferry captain.\n',
    'old-novel.md': '# An Earlier Draft\n\nThis one is not the manuscript.\n',
  };
  const novel = '# Chapter One\n\nThe ferry came at noon.\n';
  await page.locator(`input[type="file"][aria-label="${LABEL}"]`).setInputFiles([zip('codex.zip', withBoth), markdown(novel)]);

  const dialog = page.getByRole('dialog', { name: 'Import “codex.zip”' });
  await expect(dialog).toBeVisible();
  const leftOut = dialog.getByRole('list', { name: 'Left out for the manuscript you chose' });
  await expect(leftOut).toContainText('old-novel.md');

  await dialog.getByRole('button', { name: /Import/ }).last().click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  const tree = await treeOf(page);
  expect(tree.some((node) => node.title === 'An Earlier Draft')).toBe(false);
  const bodies: string[] = [];
  for (const node of tree.filter((held) => held.type === 'document')) bodies.push((await bodyOf(page, node.id)) ?? '');
  expect(bodies.join('\n')).toContain('The ferry came at noon.');
  expect(bodies.join('\n')).not.toContain('This one is not the manuscript.');
});
