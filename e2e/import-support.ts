import { expect, type Locator, type Page } from '@playwright/test';

import { traceNames, treeOf, waitForSaved, type TreeNode } from './support.js';

/**
 * What the import specs share: a file chosen on the binder's import input, the plain refusal, the one-step import and the cancel that
 * writes nothing (import-core.md). Not a spec file: it is imported.
 */

export interface ChosenFile {
  readonly name: string;
  readonly mimeType: string;
  readonly buffer: Buffer;
}

/** Sets `file` on the file input labelled `label` (the binder's "Word file", "EPUB file", …), as a writer choosing it does. */
export async function chooseFile(page: Page, label: string, file: ChosenFile): Promise<void> {
  await page.locator(`input[type="file"][aria-label="${label}"]`).setInputFiles(file);
}

/** Chooses `file`, which the import refuses: `message` is shown, and nothing was imported. */
export async function expectRefused(page: Page, label: string, file: ChosenFile, message: string | RegExp): Promise<void> {
  await chooseFile(page, label, file);
  await expect(page.getByText(message)).toBeVisible();
  expect(await traceNames(page)).not.toContain('binder.importTree');
}

/** Cancel in the preview closes it, and nothing was imported. */
export async function expectCancelWritesNothing(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(await traceNames(page)).not.toContain('binder.importTree');
}

/**
 * Presses the preview's import `button`: the preview closes, the project saves, and the import was one `binder.importTree`. With
 * `chapters`, the manuscript's chapters are exactly those titles. Resolves to the project's tree.
 */
export async function expectOneStepImport(page: Page, dialog: Locator, opts: { button: string | RegExp; chapters?: readonly string[] }): Promise<TreeNode[]> {
  await dialog.getByRole('button', { name: opts.button }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  expect((await traceNames(page)).filter((name) => name === 'binder.importTree')).toHaveLength(1);
  const tree = await treeOf(page);
  if (opts.chapters !== undefined) expect(chaptersOf(tree)).toEqual(opts.chapters);
  return tree;
}

/** The titles of the manuscript's chapters (its folders), in order. */
export function chaptersOf(tree: readonly TreeNode[]): string[] {
  return tree.filter((node) => node.parentId === 'manuscript' && node.type === 'folder').map((node) => node.title);
}

/** The documents in the chapter titled `chapter`, in order. */
export function scenesOf(tree: readonly TreeNode[], chapter: string): TreeNode[] {
  const folder = tree.find((node) => node.title === chapter);
  return tree.filter((node) => node.parentId === folder?.id && node.type === 'document');
}
