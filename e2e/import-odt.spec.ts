/**
 * **Import OpenDocument…** (issue #298): an `.odt` chosen in the binder opens in the shared import preview with its chapters from
 * its own outline levels, its tracked changes as a choice, and its footnote kept; Import writes the documents as one
 * `binder.importTree`. Cancel writes nothing.
 */

import type { Page } from '@playwright/test';

import { chooseFile, expectCancelWritesNothing, expectOneStepImport, expectRefused, scenesOf } from './import-support.js';
import { bodyOf, createProject } from './support.js';
import { expect, test } from './test.js';
import { storedZip } from './zip-entries.js';

const NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"';

const REGIONS =
  '<text:tracked-changes>' +
  '<text:changed-region text:id="i1"><text:insertion><dc:creator>Mara</dc:creator></text:insertion></text:changed-region>' +
  '<text:changed-region text:id="d1"><text:deletion><text:p>left at dawn</text:p></text:deletion></text:changed-region>' +
  '</text:tracked-changes>';

const BODY =
  '<text:h text:outline-level="1">The Landing</text:h>' +
  REGIONS +
  '<text:p>The ferry <text:change-start text:change-id="i1"/>came at noon<text:change-end text:change-id="i1"/><text:change text:change-id="d1"/>' +
  '<text:note text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>At noon exactly.</text:p></text:note-body></text:note></text:p>' +
  '<text:h text:outline-level="1">Salt</text:h><text:p>The letter arrived on a Tuesday.</text:p>';

const ODT_MIME = 'application/vnd.oasis.opendocument.text';

const ODT: Record<string, string> = {
  mimetype: ODT_MIME,
  'content.xml': `<?xml version="1.0"?><office:document-content ${NS}><office:body><office:text>${BODY}</office:text></office:body></office:document-content>`,
  'meta.xml': `<?xml version="1.0"?><office:document-meta ${NS}><office:meta><dc:title>The Ninth Wave</dc:title></office:meta></office:document-meta>`,
};

const choose = (page: Page): Promise<void> => chooseFile(page, 'OpenDocument file', { name: 'manuscript.odt', mimeType: ODT_MIME, buffer: storedZip(ODT) });

test('an OpenDocument manuscript opens split at its outline levels, and Import writes the documents as one step', async ({ page }) => {
  await createProject(page, 'ODT Import');
  await choose(page);

  const dialog = page.getByRole('dialog', { name: 'Import “manuscript.odt”' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.import-preview-detected')).toContainText('2 chapters');
  const carried = dialog.getByRole('list', { name: 'What the file carried' });
  await expect(carried).toContainText('1 insertion was read');
  await expect(carried).toContainText('1 deletion was read');
  await expect(carried).toContainText('1 note became a footnote of its scene');
  await expect(dialog).toContainText('came at noon');

  await dialog.getByRole('group', { name: 'Rules' }).getByLabel('Tracked changes').selectOption('reject');
  await expect(dialog).toContainText('left at dawn');

  // Cancel writes nothing.
  await expectCancelWritesNothing(page, dialog);

  await choose(page);
  await expect(dialog).toBeVisible();
  const tree = await expectOneStepImport(page, dialog, { button: 'Import 2 chapters', chapters: ['The Landing', 'Salt'] });
  const body = await bodyOf(page, scenesOf(tree, 'The Landing')[0]?.id ?? '');
  expect(body).toContain('The ferry came at noon');
  expect(body).toContain('[^1]: At noon exactly.');
});

test('a file that is not OpenDocument is refused with a plain message', async ({ page }) => {
  await createProject(page, 'ODT Refusal');
  await expectRefused(page, 'OpenDocument file', { name: 'notes.odt', mimeType: ODT_MIME, buffer: storedZip({ 'notes.txt': 'a letter' }) }, 'This is not an OpenDocument text file.');
});
