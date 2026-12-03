/**
 * **Import Scrivener project…** (#275): a zipped `.scriv` opens in the shared preview with its binder tree, compile
 * exclusions, Research and media stubs, and Import writes one undoable `binder.importTree`.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { ZIP_ENGINE } from '../packages/store/src/index.js';

import { bodyOf, createProject, traceNames, treeOf, waitForSaved } from './support.js';

async function scrivenerZip(): Promise<Buffer> {
  const root = 'packages/import-scrivener/test/fixtures/ScrivenerTesting.scriv';
  const entries: Record<string, Uint8Array> = {};
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path, rel);
      else entries[`ScrivenerTesting.scriv/${rel}`] = new Uint8Array(readFileSync(path));
    }
  };
  walk(root, '');
  const { zipSync } = await ZIP_ENGINE.load();
  return Buffer.from(zipSync(entries));
}

test('a Scrivener zip keeps its nested binder, compile exclusion, Research and media stubs in one undo step', async ({ page }) => {
  await createProject(page, 'Scrivener Import');
  await page.locator('input[aria-label="Scrivener project zip"]').setInputFiles({ name: 'ScrivenerTesting.zip', mimeType: 'application/zip', buffer: await scrivenerZip() });

  const dialog = page.getByRole('dialog', { name: 'Import “ScrivenerTesting.zip”' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Volume 1');
  await expect(dialog).toContainText('Chapter 1: Departure');
  await expect(dialog).toContainText('compile formats');
  await expect(dialog).toContainText('Standard Manuscript');
  await expect(dialog.getByLabel('“Characters” folder')).toHaveValue('character');
  await expect(dialog.getByLabel('“Places” folder')).toHaveValue('place');
  await expect(dialog).toContainText('writing history stays out');
  await expect(dialog).toContainText('8 Scrivener snapshots become Research documents');
    await expect(dialog).toContainText('Import 8 snapshots 515 words.');
  await expect(dialog.getByLabel('Snapshots per document')).toHaveValue('all');

  await dialog.getByRole('button', { name: /^Import \d/ }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);

  expect((await traceNames(page)).filter((name) => name === 'binder.importTree')).toHaveLength(1);
  const tree = await treeOf(page);
  const volume = tree.find((node) => node.title === 'Volume 1');
  const part = tree.find((node) => node.title === 'Part One: The Salt Road');
  const chapter = tree.find((node) => node.title === 'Chapter 1: Departure');
  const opening = tree.find((node) => node.title === '01 - Opening');
  expect(volume?.parentId).toBe('manuscript');
  expect(part?.parentId).toBe(volume?.id);
  expect(chapter?.parentId).toBe(part?.id);
  expect(opening?.parentId).toBe(chapter?.id);
  expect(opening?.synopsis).toContain('Nec dubitamus');
  expect(opening?.keywords).toContain('POV: Alice');
  expect(await bodyOf(page, opening?.id ?? '')).toContain('Ullamco laboris nisi ut aliquid');
  expect(await bodyOf(page, opening?.id ?? '')).toContain('dictum.[^1]');
  expect(await bodyOf(page, opening?.id ?? '')).toContain('[^1]: This is the first footnote. Yay!');
  expect(tree.find((node) => node.title === "Scene that's excluded")?.excludeFromCompile).toBe(true);
  expect(tree.find((node) => node.title === 'Research' && node.id !== 'research')?.parentId).toBe('research');
  expect(tree.find((node) => node.title === 'Standard Manuscript')?.parentId).toBe('research');
  const snapshots = tree.find((node) => node.title === 'Snapshots');
  expect(snapshots?.parentId).toBe('research');
  const openingSnapshots = tree.find((node) => node.title === '01 - Opening' && node.parentId === snapshots?.id);
  const workshop = tree.find((node) => node.title === 'Workshop draft — 2026-05-08 16:04:16 -0700');
  const third = tree.find((node) => node.title === 'Third snapshot — 2026-05-08 16:06:22 -0700');
  expect(workshop?.parentId).toBe(openingSnapshots?.id);
  expect(third?.parentId).toBe(openingSnapshots?.id);
  expect(await bodyOf(page, workshop?.id ?? '')).toContain('Ullamco laboris nisi ut aliquid');
  expect(await bodyOf(page, workshop?.id ?? '')).not.toContain('Changes after a snapshot');
  expect(await bodyOf(page, third?.id ?? '')).toContain('More changes after a second snapshot');
  expect(tree.some((node) => node.title === 'Novel Format')).toBe(false);
  expect(tree.some((node) => node.title === 'Character Sketch')).toBe(false);

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitForSaved(page);
  expect((await treeOf(page)).some((node) => node.title === 'Volume 1')).toBe(false);
});
