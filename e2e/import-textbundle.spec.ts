/**
 * **Import TextPack…** (issue #282): a TextPack (a zipped TextBundle) chosen in the binder opens in the shared import preview,
 * its `text.md` split at `#` headings and `* * *` breaks, and Import writes it as one `binder.importTree` whose documents are in
 * the binder. Cancel writes nothing. The Ulysses app is named from `info.json`, and its `%%` comment is reported as kept as a note.
 */

import type { Page } from '@playwright/test';

import { chaptersOf, chooseFile, expectCancelWritesNothing, expectOneStepImport, scenesOf } from './import-support.js';
import { bodyOf, createProject, traceNames, treeOf, waitForSaved, type TreeNode } from './support.js';
import { expect, test } from './test.js';
import { storedZip } from './zip-entries.js';

/** Chooses a zip of `entries`, named `name`, on the binder's TextPack input. */
const choosePack = (page: Page, name: string, entries: Record<string, string | Uint8Array>): Promise<void> =>
  chooseFile(page, 'TextPack file', { name, mimeType: 'application/zip', buffer: storedZip(entries) });

/** The first document in the chapter titled `chapter`. */
const firstScene = (tree: readonly TreeNode[], chapter: string): TreeNode | undefined => scenesOf(tree, chapter)[0];

const TEXT_MD = [
  '# Chapter One',
  '',
  'The ferry came at noon. %% remember the tide',
  '',
  '* * *',
  '',
  'By evening the wind had turned.',
  '',
  '# Chapter Two',
  '',
  'The letter arrived on a Tuesday.',
].join('\n');

const INFO_JSON = JSON.stringify({ creatorIdentifier: 'com.ulyssesapp.mac', title: 'The Landing' });

const choose = (page: Page): Promise<void> =>
  choosePack(page, 'novel.textpack', { 'The Landing.textbundle/info.json': INFO_JSON, 'The Landing.textbundle/text.md': TEXT_MD });

test('a TextPack opens split at its headings, and Import puts its documents in the binder as one step', async ({ page }) => {
  await createProject(page, 'TextBundle Import');
  await choose(page);

  const dialog = page.getByRole('dialog', { name: 'Import “novel.textpack”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');
  // The Ulysses comment is reported as kept as a note, not dropped.
  await expect(dialog).toContainText('1 Ulysses comment kept as a note.');

  // Cancel writes nothing.
  await expectCancelWritesNothing(page, dialog);

  await choose(page);
  await expect(dialog).toBeVisible();
  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters' });
  expect(chaptersOf(tree)).toEqual(expect.arrayContaining(['Chapter One', 'Chapter Two']));
  const scenes = scenesOf(tree, 'Chapter One');
  expect(scenes).toHaveLength(2);
  expect(await bodyOf(page, scenes[0]?.id ?? '')).toContain('The ferry came at noon.');
  expect(await bodyOf(page, scenes[1]?.id ?? '')).toContain('By evening the wind had turned.');
});

const bearInfo = (title: string, created: string): string =>
  JSON.stringify({ version: 2, creatorIdentifier: 'net.shinyfrog.bear', title, 'net.shinyfrog.bear': { creationDate: created, modificationDate: created } });

const BACKUP: Record<string, string> = {
  'Bear Notes/BBB.textbundle/info.json': bearInfo('The Lamp', '2024-05-02T10:00:00Z'),
  'Bear Notes/BBB.textbundle/text.md': 'She lit the lamp. #harbour/night\n',
  'Bear Notes/AAA.textbundle/info.json': bearInfo('The Landing', '2024-05-01T10:00:00Z'),
  'Bear Notes/AAA.textbundle/text.md': 'The ferry came. #sea\n',
};

const chooseBackup = (page: Page): Promise<void> => choosePack(page, 'notes.bear2bk', BACKUP);

test('a Fountain-only TextBundle routes to the screenplay importer without touching the prose preview', async ({ page }) => {
  await createProject(page, 'Fountain TextBundle');
  await choosePack(page, 'script.textpack', {
    'Script.textbundle/info.json': JSON.stringify({ type: 'net.pointlesslyinsane.fountain' }),
    'Script.textbundle/text.fountain': 'INT. HOUSE - DAY\n\nAlice waves.',
  });

  const dialog = page.getByRole('dialog', { name: 'Import “script.textpack”' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Import 1 scene' }).click();
  await waitForSaved(page);
  await expect.poll(() => traceNames(page)).toContain('binder.importTree');
  expect(await traceNames(page)).not.toContain('screenplay.import');
});

test('a mixed archive imports its Markdown notes and Fountain bundle together, in source order', async ({ page }) => {
  await createProject(page, 'Mixed TextBundle');
  await choosePack(page, 'mixed.textpack', {
    'Group/AAA.textbundle/info.json': JSON.stringify({ title: 'First note' }),
    'Group/AAA.textbundle/text.md': 'The first note.',
    'Group/Script.textbundle/info.json': JSON.stringify({ type: 'net.pointlesslyinsane.fountain', title: 'The Script' }),
    'Group/Script.textbundle/text.fountain': 'INT. HOUSE - DAY\n\nAlice waves.',
    'Group/ZZZ.textbundle/info.json': JSON.stringify({ title: 'Last note' }),
    'Group/ZZZ.textbundle/text.md': 'The last note.',
  });

  const dialog = page.getByRole('dialog', { name: 'Import “mixed.textpack”' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('1 Fountain bundle becomes a screenplay document beside the Markdown notes.');
  await expect(dialog).toContainText('2 Markdown notes become prose documents beside the screenplay.');
  expect(await traceNames(page)).not.toContain('screenplay.import');

  await dialog.getByRole('button', { name: /Import/ }).last().click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  expect((await traceNames(page)).filter((name) => name === 'binder.importTree')).toHaveLength(1);

  const tree = await treeOf(page);
  expect(chaptersOf(tree)).toEqual(['First note', 'The Script', 'Last note']);
  const script = firstScene(tree, 'The Script');
  expect(script?.kind).toBe('screenplay');
  const scriptBody = await bodyOf(page, script?.id ?? '');
  expect(scriptBody).toContain('INT. HOUSE - DAY');
  expect(scriptBody).toContain('Alice waves.');
  for (const title of ['First note', 'Last note']) expect(firstScene(tree, title)?.kind).toBeNull();
});

test('a Bear backup imports its notes oldest first into Research, with its dates kept and its tags as keywords', async ({ page }) => {
  await createProject(page, 'Bear Backup');
  await chooseBackup(page);
  const dialog = page.getByRole('dialog', { name: 'Import “notes.bear2bk”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-tree')).toContainText('The Landing');
  await expect(dialog).toContainText('2 Bear tags kept as keywords.');
  await expect(dialog).toContainText('2 notes kept their Bear dates as note lines');
  await expect(dialog.getByRole('combobox', { name: 'Bear tags', exact: true })).toHaveValue('keywords');
  const fixedInto = dialog.getByRole('combobox', { name: 'Into' });
  await expect(fixedInto).toHaveValue('research');
  await expect(fixedInto).toContainText('This project, Research');
  await expect(fixedInto.locator('option', { hasText: 'A new project in this browser' })).toHaveCount(1);

  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters' });
  // Research, not the manuscript: a note app's archive stays beside the book.
  expect(tree.filter((node) => node.parentId === 'manuscript')).toHaveLength(0);
  const notes = tree.filter((node) => node.parentId === 'research' && node.type === 'folder');
  expect(notes.map((node) => node.title)).toEqual(['The Landing', 'The Lamp']);
  const first = tree.find((node) => node.parentId === notes[0]?.id && node.type === 'document');
  expect(await bodyOf(page, first?.id ?? '')).toContain('The ferry came.');
});

test('sorting a Bear backup by tag puts its notes in tag folders in the manuscript', async ({ page }) => {
  await createProject(page, 'Bear Tags');
  await chooseBackup(page);
  const dialog = page.getByRole('dialog', { name: 'Import “notes.bear2bk”' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Bear tags', exact: true }).selectOption('folders');
  await expect(dialog.getByRole('combobox', { name: 'Into' })).toHaveValue('manuscript');
  await expect(dialog.locator('.import-preview-tree')).toContainText('harbour');
  await expect(dialog.locator('.import-preview-tree')).toContainText('night');

  await dialog.getByRole('button', { name: /Import/ }).last().click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  const tree = await treeOf(page);
  expect(tree.filter((node) => node.parentId === 'research')).toHaveLength(0);
  const top = tree.filter((node) => node.parentId === 'manuscript' && node.type === 'folder').map((node) => node.title);
  expect(top).toEqual(['sea', 'harbour']);
  const harbour = tree.find((node) => node.title === 'harbour');
  const night = tree.find((node) => node.parentId === harbour?.id && node.type === 'folder');
  expect(night?.title).toBe('night');
  const lamp = tree.find((node) => node.parentId === night?.id && node.type === 'folder');
  expect(lamp?.title).toBe('The Lamp');
});

test('an iA Writer project takes its Content Blocks in index order and names the CSV as an approximation', async ({ page }) => {
  await createProject(page, 'iA Project');
  await choosePack(page, 'Book.textpack', {
    'Book.textbundle/info.json': JSON.stringify({ creatorIdentifier: 'pro.writer.mac', title: 'The Book' }),
    'Book.textbundle/text.md': ['/Chapter 2.md', '/images/lamp.png "The lamp"', '/data.csv', '/Chapter 1.md', '', '---', 'author: Jane', '...'].join('\n'),
    'Book.textbundle/Chapter 1.md': '# Chapter One\n\nThe ferry came.',
    'Book.textbundle/Chapter 2.md': '# Chapter Two\n\nThe letter arrived.',
    'Book.textbundle/data.csv': 'Name,Place\nAda,The Rock',
    // A real 1×1 PNG: the picture pipeline reads the bytes, so a fake would be refused.
    'Book.textbundle/images/lamp.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64'),
  });
  const dialog = page.getByRole('dialog', { name: 'Import “Book.textpack”' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('The iA Writer Authorship block was kept out of the body.');
  await expect(dialog).toContainText('3 iA Writer Content Blocks came in where the index lists them.');
  await expect(dialog).toContainText('1 CSV file became paragraphs');
  // Index order: Chapter Two before Chapter One.
  const tree = dialog.locator('.import-preview-tree');
  await expect(tree).toContainText('Chapter Two');
  await expect(tree).toContainText('Chapter One');

  await dialog.getByRole('button', { name: /Import/ }).last().click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);
  const nodes = await treeOf(page);
  expect(chaptersOf(nodes)).toEqual(['Chapter Two', 'Chapter One']);
  const body = await bodyOf(page, firstScene(nodes, 'Chapter Two')?.id ?? '');
  expect(body).toContain('The letter arrived.');
  expect(body).toContain('Name, Place\n\nAda, The Rock');
  expect(body).not.toContain('author: Jane');
  // The Content Block's picture came in with its caption, its ref rewritten to the project's assets path.
  expect(body).toContain('![The lamp](../assets/');
});

