/**
 * **Import Markdown…** and **Import Markdown folder…** (issue #280): a file, folder or zip opens in the shared import
 * preview, split at its headings and file boundaries, and Import writes one `binder.importTree`. Front matter reaches
 * synopsis and SceneMeta; relative pictures import; internet pictures and files outside the import are reported without
 * a network request. Cancel writes nothing.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { ZIP_ENGINE } from '../packages/store/src/index.js';

import { binderTitle, bodyOf, chooseInterfaceLanguage, createProject, freezeClock, traceNames, treeOf, waitForSaved } from './support.js';

const MARKDOWN = [
  '---',
  'title: The Landing',
  'synopsis: Elena comes back.',
  'pov: Elena',
  'day: 3',
  'tags:',
  '  - sea',
  '  - grief',
  '---',
  '',
  '# Chapter One',
  '',
  'The ferry came at noon.',
  '',
  '* * *',
  '',
  'By evening the wind had turned.',
  '',
  '# Chapter Two',
  '',
  'The letter arrived on a Tuesday.',
].join('\n');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const chooseFile = async (page: Page, bytes: string | Uint8Array = MARKDOWN, name = 'novel.md', mimeType = 'text/markdown'): Promise<void> => {
  await page.locator('input[aria-label="Markdown file or zip"]').setInputFiles({ name, mimeType, buffer: Buffer.from(bytes) });
};

async function sceneMetaOf(page: Page): Promise<Record<string, { pov?: string; dayOffset?: number }>> {
  return page.evaluate(() => (globalThis as unknown as { __caotang?: { sceneMeta(): Record<string, never> } }).__caotang?.sceneMeta() ?? {});
}

async function codexCharacter(page: Page, name: string): Promise<void> {
  await page.getByRole('tab', { name: 'Codex' }).click();
  await page.getByRole('button', { name: 'New entry' }).click();
  const field = page.getByRole('textbox', { name: 'Name' });
  await field.fill(name);
  await field.press('Enter');
  await waitForSaved(page);
  await page.getByRole('tab', { name: 'Binder' }).click();
}

async function codexIdOf(page: Page, name: string): Promise<string | undefined> {
  return page.evaluate((wanted) => (globalThis as unknown as { __caotang?: { codex(): { id: string; name: string }[] } }).__caotang?.codex().find((entry) => entry.name === wanted)?.id, name);
}

async function picturesOf(page: Page): Promise<readonly unknown[]> {
  return page.evaluate(() => (globalThis as unknown as { __caotang?: { pictures(): { records: unknown[] } } }).__caotang?.pictures().records ?? []);
}

test('a Markdown file opens split at its headings, keeps front matter, and Import writes one step', async ({ page }) => {
  await createProject(page, 'Markdown Import');
  await codexCharacter(page, 'Elena');
  await chooseFile(page);

  const dialog = page.getByRole('dialog', { name: 'Import “novel.md”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(await traceNames(page)).not.toContain('binder.importTree');

  await chooseFile(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Import 2 chapters' }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);

  expect((await traceNames(page)).filter((name) => name === 'binder.importTree')).toHaveLength(1);
  const tree = await treeOf(page);
  const chapters = tree.filter((node) => node.parentId === 'manuscript' && node.type === 'folder').map((node) => node.title);
  expect(chapters).toEqual(expect.arrayContaining(['Chapter One', 'Chapter Two']));
  const one = tree.find((node) => node.title === 'Chapter One');
  const scenes = tree.filter((node) => node.parentId === one?.id && node.type === 'document');
  expect(scenes).toHaveLength(2);
  expect(scenes[0]).toMatchObject({ synopsis: 'Elena comes back.' });
  expect(await bodyOf(page, scenes[0]?.id ?? '')).toContain('The ferry came at noon.');
  expect(await bodyOf(page, scenes[1]?.id ?? '')).toContain('By evening the wind had turned.');
  expect((await sceneMetaOf(page))[scenes[0]?.id ?? '']).toMatchObject({ pov: await codexIdOf(page, 'Elena'), dayOffset: 3 });
  expect(one).not.toMatchObject({ synopsis: 'Elena comes back.' });
  expect(scenes[1]?.synopsis).not.toBe('Elena comes back.');
  expect((await sceneMetaOf(page))[scenes[1]?.id ?? '']).toBeUndefined();
  const two = tree.find((node) => node.title === 'Chapter Two');
  const later = tree.filter((node) => node.parentId === two?.id && node.type === 'document');
  expect(later[0]?.synopsis).not.toBe('Elena comes back.');

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitForSaved(page);
  expect((await treeOf(page)).some((node) => node.title === 'Chapter One')).toBe(false);
});

test('a stored import activity row renders in German after the interface language switches (#951)', async ({ page }) => {
  await createProject(page, 'Markdown Activity German');
  await chooseFile(page);
  const dialog = page.getByRole('dialog', { name: 'Import “novel.md”' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Import 2 chapters' }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);

  await page.getByTestId('open-settings').click();
  const settings = page.getByTestId('settings');
  await settings.locator('[data-section="appearance"]').click();
  await chooseInterfaceLanguage(page, settings, 'de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: 'Aktivität' }).click();
  const newest = page.getByRole('list', { name: 'Aktivität' }).getByRole('listitem').first();
  await expect(newest).toContainText('3 Dokumente, 2 Ordner importiert');
  await expect(newest.getByRole('button', { name: 'Rückgängig: 3 Dokumente, 2 Ordner importiert' })).toBeVisible();
});


test('foreign Markdown spelling is normalized inside the import’s one undo step (#950)', async ({ page }) => {
  await page.clock.install();
  await createProject(page, 'Markdown Canonical Import');
  await chooseFile(page, '# Chapter One\n\nSee *door* now.\n\n* one\n* two\n\n# Chapter Two\n\nLater.\n');

  const dialog = page.getByRole('dialog', { name: 'Import “novel.md”' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Import 2 chapters' }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);

  const tree = await treeOf(page);
  const chapter = tree.find((node) => node.title === 'Chapter One');
  const scene = tree.find((node) => node.parentId === chapter?.id && node.type === 'document');
  expect(scene).toBeDefined();
  expect(await bodyOf(page, scene?.id ?? '')).toBe('See _door_ now.\n\n- one\n- two\n');

  await freezeClock(page);
  await binderTitle(page, scene?.title ?? '').click();
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await page.clock.runFor(1_000);
  expect((await traceNames(page)).filter((name) => name === 'doc.write')).toEqual([]);
  await page.clock.resume();

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitForSaved(page);
  expect((await treeOf(page)).some((node) => node.title === 'Chapter One')).toBe(false);
});

test('a Markdown folder orders files naturally, imports relative pictures and writes one undo step', async ({ page }, testInfo) => {
  const root = testInfo.outputPath('Book');
  mkdirSync(join(root, '01 Opening'), { recursive: true });
  mkdirSync(join(root, '02 Closing'), { recursive: true });
  writeFileSync(join(root, '01 Opening', '10 - Last.md'), 'The end of the opening.');
  writeFileSync(join(root, '01 Opening', '2 - Middle.md'), 'The middle.');
  writeFileSync(join(root, '01 Opening', '1 - First.md'), [
    '---',
    'pov: Elena',
    'day: 2',
    '---',
    '',
    'The pier stood ahead. ![The pier](../assets/pier.png)',
  ].join('\n'));
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'assets', 'pier.png'), PNG);
  writeFileSync(join(root, '02 Closing', '1 - End.md'), 'The last scene.');

  await createProject(page, 'Markdown Folder');
  await codexCharacter(page, 'Elena');
  await page.locator('input[aria-label="Markdown folder"]').setInputFiles(root);

  const dialog = page.getByRole('dialog', { name: 'Import “Book”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('3 chapters');
  await expect(dialog.locator('.import-preview-textpane')).toContainText('The pier stood ahead. The pier');
  await expect(dialog.locator('.import-preview-textpane')).not.toContainText('import:');
  await dialog.getByRole('button', { name: /Import/ }).last().click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);

  expect((await traceNames(page)).filter((name) => name === 'binder.importTree')).toHaveLength(1);
  const tree = await treeOf(page);
  const book = tree.find((node) => node.title === 'Book');
  const opening = tree.find((node) => node.title === 'Opening');
  const closing = tree.find((node) => node.title === 'Closing');
  expect(opening?.parentId).toBe(book?.id);
  expect(closing?.parentId).toBe(book?.id);
  const scenes = tree.filter((node) => node.parentId === opening?.id).map((node) => node.title);
  expect(scenes).toEqual(['First', 'Middle', 'Last']);
  expect(await picturesOf(page)).toHaveLength(1);
  const first = tree.find((node) => node.title === 'First');
  expect((await sceneMetaOf(page))[first?.id ?? '']).toMatchObject({ pov: await codexIdOf(page, 'Elena'), dayOffset: 2 });

  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  await waitForSaved(page);
  expect((await treeOf(page)).some((node) => node.title === 'First')).toBe(false);
  expect(await picturesOf(page)).toHaveLength(0);
});

test('a Markdown zip reports internet pictures and other files without downloading anything', async ({ page }) => {
  const { zipSync } = await ZIP_ENGINE.load();
  const encode = new TextEncoder();
  const zip = zipSync({
    'Book/chapter/One.md': encode.encode('# One\n\n![Far](https://example.com/far.png)\n\nWords.'),
    'Book/chapter/Two.md': encode.encode('# Two\n\nMore words.'),
    'Book/chapter/Only.md': encode.encode('---\nsynopsis: Only a heading.\n---\n\n# Only'),
    'Book/readme.txt': encode.encode('not imported'),
  });
  const requested: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('https://example.com/')) requested.push(request.url());
  });

  await createProject(page, 'Markdown Zip');
  await chooseFile(page, zip, 'book.zip', 'application/zip');

  const dialog = page.getByRole('dialog', { name: 'Import “book.zip”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('list', { name: 'Named on the internet' })).toContainText('https://example.com/far.png');
  await expect(dialog.getByRole('list', { name: 'Files that are neither Markdown nor pictures' })).toContainText('readme.txt');

  await dialog.getByRole('button', { name: /Import/ }).last().click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  const tree = await treeOf(page);
  expect(tree.map((node) => node.title)).toEqual(expect.arrayContaining(['One', 'Two', 'Only']));
  expect(tree.find((node) => node.title === 'Only')?.synopsis).toBe('Only a heading.');
  expect(requested).toEqual([]);
});
