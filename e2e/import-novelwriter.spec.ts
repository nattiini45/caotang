/**
 * **Import novelWriter zip…** and **Import novelWriter folder…** (issue #294): a project opens in the shared import
 * preview with heading structure, tagged notes as codex rows and scene references as declarations. Import writes one
 * `binder.importTree`; Cancel writes nothing; Archive and Trash need the explicit choice.
 */

import { readFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { chooseInterfaceLanguage, createProject, traceNames, treeOf, waitForSaved } from './support.js';

const SAMPLE = Buffer.from(readFileSync('apps/desktop/test/fixtures/novelwriter-sample.zip.base64', 'utf8'), 'base64');
const EMPTY = Buffer.from(readFileSync('apps/desktop/test/fixtures/novelwriter-empty.zip.base64', 'utf8'), 'base64');

async function codexOf(page: Page): Promise<{ id: string; name: string; type: string; attachments: string[] }[]> {
  return page.evaluate(() => (globalThis as unknown as { __caotang?: { codex(): { id: string; name: string; type: string; attachments: string[] }[] } }).__caotang?.codex() ?? []);
}

async function sceneMetaOf(page: Page): Promise<Record<string, { pov?: string; expectedPresent?: string[] }>> {
  return page.evaluate(() => (globalThis as unknown as { __caotang?: { sceneMeta(): Record<string, never> } }).__caotang?.sceneMeta() ?? {});
}

const chooseZip = async (page: Page, bytes: Uint8Array = SAMPLE, name = 'sample.zip'): Promise<void> => {
  await page.locator('input[accept=".zip,application/zip"]').setInputFiles({ name, mimeType: 'application/zip', buffer: Buffer.from(bytes) });
};

test('a novelWriter zip offers its structure and tagged notes, and Import writes them as one step', async ({ page }) => {
  await createProject(page, 'novelWriter Import');
  await chooseZip(page);

  const dialog = page.getByRole('dialog', { name: 'Import “sample.zip”' });
  await expect(dialog).toBeVisible();
  const carried = dialog.getByRole('list', { name: 'What the project carried' });
  await expect(carried).toContainText('1 scene');
  await expect(carried).toContainText('2 tagged notes are offered as codex entries with their own pages');
  await expect(carried).toContainText('1 Archive or Trash document stays out unless the option is chosen');
  const codex = dialog.getByRole('region', { name: 'Codex rows' });
  await expect(codex).toContainText('Mara Vale');
  await expect(codex).toContainText('Harbour');
  await expect(dialog.getByText('Archive and Trash stay out unless you choose them below.')).toBeVisible();

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(await traceNames(page)).not.toContain('binder.importTree');

  await chooseZip(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /Import \d+ document/ }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);

  expect((await traceNames(page)).filter((name) => name === 'binder.importTree')).toHaveLength(1);
  const tree = await treeOf(page);
  expect(tree.map((node) => node.title)).toEqual(expect.arrayContaining(['Chapter One', 'Arrival']));
  expect(tree.some((node) => node.title === 'Old note')).toBe(false);

  await page.getByRole('tab', { name: 'Codex' }).click();
  const entries = page.getByRole('region', { name: 'Codex entries' });
  await expect(entries).toContainText('Mara Vale');
  await expect(entries).toContainText('Harbour');

  const arrival = tree.find((node) => node.title === 'Arrival');
  const rows = await codexOf(page);
  const mara = rows.find((entry) => entry.name === 'Mara Vale');
  const harbour = rows.find((entry) => entry.name === 'Harbour');
  expect(mara?.type).toBe('character');
  expect(harbour?.type).toBe('location');
  expect(harbour?.attachments).toContain(arrival?.id);
  const meta = await sceneMetaOf(page);
  expect(meta[arrival?.id ?? '']).toMatchObject({ pov: mara?.id, expectedPresent: [mara?.id] });

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitForSaved(page);
  expect((await treeOf(page)).some((node) => node.title === 'Arrival')).toBe(false);
  expect(await sceneMetaOf(page)).toEqual({});
});

test('Archive and Trash import only after the explicit choice', async ({ page }) => {
  await createProject(page, 'novelWriter Archive');
  await chooseZip(page);
  const dialog = page.getByRole('dialog', { name: 'Import “sample.zip”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('treeitem', { name: /Old note/ })).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: /Import Archive and Trash/ }).check();
  await expect(dialog.getByRole('treeitem', { name: /Old note/ })).toBeVisible();
  await dialog.getByRole('button', { name: /Import \d+ document/ }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  const tree = await treeOf(page);
  expect(tree.some((node) => node.title === 'Old note' && node.parentId === 'research')).toBe(true);
});

test('a zip without nwProject.nwx is refused with a plain message', async ({ page }) => {
  await createProject(page, 'novelWriter Refusal');
  await chooseZip(page, EMPTY, 'empty.zip');
  await expect(page.getByText('This folder or zip does not hold a novelWriter project.')).toBeVisible();
  expect(await traceNames(page)).not.toContain('binder.importTree');
});

test('the novelWriter preview speaks German', async ({ page }) => {
  await createProject(page, 'novelWriter Deutsch');
  await page.getByTestId('open-settings').click();
  const settings = page.getByTestId('settings');
  await settings.locator('[data-section="appearance"]').click();
  await chooseInterfaceLanguage(page, settings, 'de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await page.keyboard.press('Escape');

  await chooseZip(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const carried = dialog.getByRole('list', { name: 'Was das Projekt mitbringt' });
  await expect(carried).toContainText('1 Szene');
  await expect(carried).toContainText('2 markierte Notizen werden als Kodex-Einträge mit eigenen Seiten angeboten');
  await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeVisible();
});
