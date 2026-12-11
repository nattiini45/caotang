/**
 * **Import HTML…** (issue #299): a Google Docs web-page zip chosen in the binder opens in the shared import preview, its headings
 * split into chapters, its script removed and its remote picture listed, and Import writes the documents as one `binder.importTree`.
 * Cancel writes nothing.
 */

import type { Page } from '@playwright/test';

import { chaptersOf, chooseFile, expectCancelWritesNothing, expectOneStepImport, scenesOf } from './import-support.js';
import { bodyOf, createProject } from './support.js';
import { expect, test } from './test.js';
import { storedZip } from './zip-entries.js';

/** A 1×1 PNG, so the picture pipeline accepts the resolved image. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const EXPORT: Record<string, string | Buffer> = {
  'page.html':
    '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>The Landing</title></head><body>' +
    '<h1>Chapter One</h1><p>The ferry came at noon.</p>' +
    '<h1>Chapter Two</h1><p>The letter arrived on a Tuesday.</p>' +
    '<script>alert(1)</script>' +
    '<p><img src="images/cover.png" alt="cover"/><img src="https://example.com/x.png" alt="remote"/></p>' +
    '<p>The lamp stood by the door. <img src="images/lamp.png" alt="the lamp"/></p>' +
    '<p>The chart was lost. <img src="images/not-carried.png" alt="the chart"/></p>' +
    '</body></html>',
  'images/cover.png': PNG,
  'images/lamp.png': PNG,
};

const choose = (page: Page): Promise<void> => chooseFile(page, 'HTML file', { name: 'page.zip', mimeType: 'application/zip', buffer: storedZip(EXPORT) });

test('a web-page zip opens with its script removed and remote picture listed, and Import writes the documents as one step', async ({ page }) => {
  await createProject(page, 'HTML Import');
  await choose(page);

  const dialog = page.getByRole('dialog', { name: 'Import “page.zip”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');
  // The report names the removed script and the remote picture that was not downloaded.
  await expect(dialog.getByRole('list', { name: 'What the import removed' })).toContainText('1 script removed');
  await expect(dialog.getByRole('list', { name: 'What was not downloaded' })).toContainText('1 picture on the internet not downloaded');

  // Cancel writes nothing.
  await expectCancelWritesNothing(page, dialog);

  await choose(page);
  await expect(dialog).toBeVisible();
  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters' });
  expect(chaptersOf(tree)).toEqual(expect.arrayContaining(['Chapter One', 'Chapter Two']));
  const body = await bodyOf(page, scenesOf(tree, 'Chapter One')[0]?.id ?? '');
  expect(body).toContain('The ferry came at noon.');
  expect(body).not.toContain('alert');
  // A picture the page names but the zip does not carry keeps its words, and no ref that resolves to nothing is written.
  const later = scenesOf(tree, 'Chapter Two');
  const last = await bodyOf(page, later[later.length - 1]?.id ?? '');
  expect(last).toContain('The chart was lost. the chart');
  expect(last).not.toContain('import:html-image-');
});

test('unticking Import pictures leaves no picture reference in the manuscript, an inline one included', async ({ page }) => {
  await createProject(page, 'HTML Without Pictures');
  await choose(page);

  const dialog = page.getByRole('dialog', { name: 'Import “page.zip”' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('checkbox', { name: /Import \d+ picture/ }).uncheck();
  await expect(dialog.getByRole('list', { name: 'What the import cannot keep' })).toContainText('Pictures are left out: Import pictures is off.');
  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters' });
  const body = await bodyOf(page, scenesOf(tree, 'Chapter Two')[0]?.id ?? '');
  // The inline picture's words stay and its ref goes; the picture that was a paragraph of its own leaves whole.
  expect(body).toContain('The lamp stood by the door. the lamp');
  expect(body).toContain('The chart was lost. the chart');
  expect(body).not.toContain('import:');
  expect(body).not.toContain('![cover]');
});
