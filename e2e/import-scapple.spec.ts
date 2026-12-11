/**
 * **Import Scapple…** (issue #295): a `.scap` board opens in the shared preview in its three modes. Import writes one
 * `binder.importTree`; Cancel writes nothing; codex-mode arrows become relations and one Undo removes them.
 */

import { readFileSync } from 'node:fs';

import type { Page } from '@playwright/test';

import { expectCancelWritesNothing, expectOneStepImport } from './import-support.js';
import { bodyOf, codexOf, createProject, traceNames, treeOf, waitForSaved } from './support.js';
import { expect, test } from './test.js';

const SAMPLE = readFileSync('apps/desktop/test/fixtures/scapple-sample.scap');

const chooseBoard = async (page: Page, bytes: Uint8Array | Buffer = SAMPLE, name = 'board.scap'): Promise<void> => {
  await page.locator('input[accept=".scap,text/xml"]').setInputFiles({ name, mimeType: 'text/xml', buffer: Buffer.from(bytes) });
};

/** A new project named `project` with the sample board chosen in it; resolves to its preview, shown. */
async function previewBoard(page: Page, project: string) {
  await createProject(page, project);
  await chooseBoard(page);
  const dialog = page.getByRole('dialog', { name: 'Import “board.scap”' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('the default board mode imports one Research document, its connections and its picture as one undo step', async ({ page }) => {
  const dialog = await previewBoard(page, 'Scapple Board');
  await expect(dialog.getByRole('list', { name: 'What the board carried' })).toContainText('3 notes');
  await expect(dialog.getByRole('list', { name: 'What the board carried' })).toContainText('1 embedded image');
  await expect(dialog.getByText('Positions, colours, borders, fonts and alignment')).toBeVisible();
  await expect(dialog.getByText(/missing notes 99/)).toBeVisible();

  await expectCancelWritesNothing(page, dialog);

  await chooseBoard(page);
  await expect(dialog).toBeVisible();
  const tree = await expectOneStepImport(page, dialog, { button: /Import \d+ document/ });
  const doc = tree.find((node) => node.title === 'Scapple: board');
  expect(doc?.parentId).toBe('research');
  expect(await bodyOf(page, doc?.id ?? '')).toContain('assets/');

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitForSaved(page);
  expect((await treeOf(page)).some((node) => node.title === 'Scapple: board')).toBe(false);
});

test('card mode groups notes by their background shape', async ({ page }) => {
  const dialog = await previewBoard(page, 'Scapple Cards');
  await dialog.locator('label', { hasText: 'Scapple notes become' }).locator('select').selectOption('cards');
  await expect(dialog.getByRole('treeitem', { name: /Scapple group 7/ })).toBeVisible();
  await expect(dialog.getByRole('treeitem', { name: /portrait.png/ })).toBeVisible();
  const tree = await expectOneStepImport(page, dialog, { button: /Import \d+ document/ });
  const group = tree.find((node) => node.title === 'Scapple group 7');
  expect(group?.parentId).toBe('research');
  for (const title of ['Mara Vale', 'Harbour']) expect(tree.find((node) => node.title === title)?.parentId).toBe(group?.id);
});

test('codex mode classifies the chosen style and writes arrows as typed relations', async ({ page }) => {
  const dialog = await previewBoard(page, 'Scapple Codex');
  await dialog.locator('label', { hasText: 'Scapple notes become' }).locator('select').selectOption('codex');
  await dialog.locator('label', { hasText: 'Classify style' }).locator('select').selectOption('Red Text');
  await dialog.locator('label', { hasText: 'As codex type' }).locator('select').selectOption('character');
  const codex = dialog.getByRole('region', { name: 'Codex rows' });
  await expect(codex).toContainText('Mara Vale');
  await expect(codex).toContainText('Harbour');
  await expectOneStepImport(page, dialog, { button: /Import \d+ document/ });

  const rows = await codexOf(page);
  const mara = rows.find((entry) => entry.name === 'Mara Vale');
  const harbour = rows.find((entry) => entry.name === 'Harbour');
  expect(mara?.type).toBe('character');
  expect(mara?.relations?.[0]?.targetId).toBe(harbour?.id);
  expect((await treeOf(page)).some((node) => node.title === 'portrait.png')).toBe(true);

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitForSaved(page);
  expect(await codexOf(page)).toEqual([]);
});

test('another XML file is refused with a plain message', async ({ page }) => {
  await createProject(page, 'Scapple Refusal');
  await chooseBoard(page, Buffer.from('<xml/>'), 'plain.xml');
  await expect(page.getByText('This file is not a Scapple board.')).toBeVisible();
  expect(await traceNames(page)).not.toContain('binder.importTree');
});
