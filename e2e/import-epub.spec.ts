/**
 * **Import EPUB…** (issue #296): an EPUB chosen in the binder opens in the shared import preview, its chapters named from the
 * book's own contents, its title page offered as Research and its script removed, and Import writes the documents as one
 * `binder.importTree`. Cancel writes nothing.
 */

import type { Page } from '@playwright/test';

import { chooseFile, expectCancelWritesNothing, expectOneStepImport, scenesOf } from './import-support.js';
import { bodyOf, createProject } from './support.js';
import { expect, test } from './test.js';
import { storedZip } from './zip-entries.js';

/** A 1×1 PNG, so the picture pipeline accepts the cover. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

const page = (body: string): string =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`;

const BOOK: Record<string, string | Buffer> = {
  mimetype: 'application/epub+zip',
  'META-INF/container.xml':
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  'OEBPS/content.opf':
    '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">' +
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Lighthouse Keeper</dc:title><dc:creator>Mara Vale</dc:creator><dc:language>en</dc:language></metadata>' +
    '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
    '<item id="cover" href="images/cover.png" media-type="image/png" properties="cover-image"/>' +
    '<item id="tp" href="text/title.xhtml" media-type="application/xhtml+xml"/>' +
    '<item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>' +
    '<item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/></manifest>' +
    '<spine><itemref idref="tp"/><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
  'OEBPS/nav.xhtml': page(
    '<nav epub:type="toc"><ol><li><a href="text/ch1.xhtml">Chapter One: The Landing</a></li><li><a href="text/ch2.xhtml">Chapter Two: Salt</a></li></ol></nav>' +
      '<nav epub:type="landmarks"><ol><li><a epub:type="titlepage" href="text/title.xhtml">Title page</a></li></ol></nav>',
  ),
  'OEBPS/images/cover.png': PNG,
  'OEBPS/text/title.xhtml': page('<p>The Lighthouse Keeper, by Mara Vale.</p>'),
  'OEBPS/text/ch1.xhtml': page('<h1>The Landing</h1><p>The ferry came at noon.</p><hr/><p>By evening the wind had turned.</p><script>alert(1)</script>'),
  'OEBPS/text/ch2.xhtml': page('<h1>Salt</h1><p>The letter arrived on a Tuesday.</p>'),
};

const choose = (page: Page): Promise<void> => chooseFile(page, 'EPUB file', { name: 'keeper.epub', mimeType: 'application/epub+zip', buffer: storedZip(BOOK) });

test('an EPUB opens named from its contents, and Import writes the documents as one step', async ({ page }) => {
  await createProject(page, 'EPUB Import');
  await choose(page);

  const dialog = page.getByRole('dialog', { name: 'Import “keeper.epub”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');
  // The book's own contents name the chapters, and its title page is offered as Research.
  await expect(dialog.getByRole('list', { name: 'What the book named' })).toContainText('2 chapter titles came from the book’s contents');
  await expect(dialog.getByRole('list', { name: 'What the book named' })).toContainText('1 section the book marks as matter is offered as Research');
  await expect(dialog.getByRole('list', { name: 'What the import removed' })).toContainText('1 script was removed');

  // Cancel writes nothing.
  await expectCancelWritesNothing(page, dialog);

  await choose(page);
  await expect(dialog).toBeVisible();
  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters', chapters: ['Chapter One: The Landing', 'Chapter Two: Salt'] });
  const scenes = scenesOf(tree, 'Chapter One: The Landing');
  expect(scenes).toHaveLength(2);
  const body = await bodyOf(page, scenes[0]?.id ?? '');
  expect(body).toContain('The ferry came at noon.');
  expect(body).not.toContain('alert');
  // The title page went to Research, not into the manuscript.
  expect(tree.some((node) => node.parentId === 'research' && node.type === 'document')).toBe(true);
});
