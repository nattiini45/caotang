/**
 * **Import Word…** (issue #279): a `.docx` chosen in the binder opens in the shared import preview with its chapters from its
 * heading styles, its tracked changes as a choice, and its footnote and comment kept; Import writes the documents as one
 * `binder.importTree`. Cancel writes nothing.
 */

import { importOfficeManuscript } from './import-office-support.js';
import { expectRefused } from './import-support.js';
import { createProject } from './support.js';
import { test } from './test.js';
import { storedZip } from './zip-entries.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const part = (name: string, body: string): string => `<?xml version="1.0" encoding="UTF-8"?><w:${name} ${NS}>${body}</w:${name}>`;
const para = (text: string, style?: string): string =>
  `<w:p><w:pPr>${style === undefined ? '' : `<w:pStyle w:val="${style}"/>`}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const STYLES =
  '<w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
  '<w:style w:styleId="ChapterTitle"><w:name w:val="Chapter Title"/><w:basedOn w:val="Heading1"/></w:style>';

const BODY =
  para('The Landing', 'ChapterTitle') +
  '<w:p><w:commentRangeStart w:id="1"/><w:r><w:t xml:space="preserve">The ferry </w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>' +
  '<w:ins w:id="1" w:author="Mara"><w:r><w:t>came at noon</w:t></w:r></w:ins><w:del w:id="2" w:author="Mara"><w:r><w:delText>left at dawn</w:delText></w:r></w:del>' +
  '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>' +
  para('Salt', 'Heading1') +
  para('The letter arrived on a Tuesday.');

const WORD: Record<string, string> = {
  'word/document.xml': part('document', `<w:body>${BODY}</w:body>`),
  'word/styles.xml': part('styles', STYLES),
  'word/footnotes.xml': part('footnotes', `<w:footnote w:id="1">${para('At noon exactly.')}</w:footnote>`),
  'word/comments.xml': part('comments', `<w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">${para('Check the time.')}</w:comment>`),
  'docProps/core.xml':
    '<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>The Ninth Wave</dc:title><dc:creator>Mara Vale</dc:creator></cp:coreProperties>',
};

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

test('a Word manuscript opens split at its styles, and Import writes the documents as one step', async ({ page }) => {
  await importOfficeManuscript(page, {
    project: 'Word Import',
    label: 'Word file',
    file: { name: 'manuscript.docx', mimeType: DOCX, buffer: storedZip(WORD) },
    carried: ['1 comment became a scene note'],
  });
});

test('a file that is not a Word document is refused with a plain message', async ({ page }) => {
  await createProject(page, 'Word Refusal');
  await expectRefused(page, 'Word file', { name: 'notes.docx', mimeType: DOCX, buffer: storedZip({ 'notes.txt': 'a letter' }) }, 'This is not a Word .docx file.');
});
