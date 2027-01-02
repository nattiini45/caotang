/**
 * **Import Word…** in review mode (issue #439): a redline's tracked changes come in as suggestions to review in place. The preview's
 * fourth choice keeps them, Import writes the accepted text as one `binder.importTree` and the pending review beside it, the scene opens
 * with the changes marked and no agent turn behind them, the marks come back when the project is reopened, rejecting them is the writer's
 * own edit, and a Word compile writes what is still pending as Word's own tracked changes and comments.
 */

import { previewOf } from './import-flow.js';
import { chooseFile, expectOneStepImport, scenesOf } from './import-support.js';
import { binderTitle, bodyOf, compile, countOf, createProject, reopenProject, trace } from './support.js';
import { expect, test } from './test.js';
import { storedZip, textEntry, zipEntries } from './zip-entries.js';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const part = (name: string, body: string): string => `<?xml version="1.0" encoding="UTF-8"?><w:${name} ${NS}>${body}</w:${name}>`;
const para = (text: string, style?: string): string =>
  `<w:p><w:pPr>${style === undefined ? '' : `<w:pStyle w:val="${style}"/>`}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const STYLES =
  '<w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
  '<w:style w:styleId="ChapterTitle"><w:name w:val="Chapter Title"/><w:basedOn w:val="Heading1"/></w:style>';

// One chapter that was redlined (an insertion and a deletion in one sentence, with a comment on the words before them) and one that was not.
const BODY =
  para('The Landing', 'ChapterTitle') +
  '<w:p><w:commentRangeStart w:id="1"/><w:r><w:t xml:space="preserve">The ferry </w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>' +
  '<w:ins w:id="1" w:author="Mara"><w:r><w:t>came at noon</w:t></w:r></w:ins><w:del w:id="2" w:author="Mara"><w:r><w:delText>left at dawn</w:delText></w:r></w:del></w:p>' +
  para('Salt', 'Heading1') +
  para('The letter arrived on a Tuesday.');

const WORD: Record<string, string> = {
  'word/document.xml': part('document', `<w:body>${BODY}</w:body>`),
  'word/styles.xml': part('styles', STYLES),
  'word/comments.xml': part('comments', `<w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">${para('Check the time.')}</w:comment>`),
};

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

test('a redline imported as suggestions waits in the scene, comes back after a reopen, and is written to Word as tracked changes', async ({ page }) => {
  await createProject(page, 'Word Review');
  await chooseFile(page, 'Word file', { name: 'redline.docx', mimeType: DOCX, buffer: storedZip(WORD) });

  const dialog = await previewOf(page, 'redline.docx');
  await dialog.getByRole('group', { name: 'Rules' }).getByLabel('Tracked changes').selectOption('review');
  const carried = dialog.getByRole('list', { name: 'What the file carried' });
  // The report counts what the import would keep: the entry the redline derives to, whose word diff splits the reworded phrase at the word
  // both versions share, so two tracked changes are four suggestions.
  await expect(carried).toContainText('4 suggestions are kept in the imported documents, where you can accept or reject them');
  await expect(carried).toContainText('1 comment is kept on the passage it was written against');
  await expect(dialog).toContainText('came at noon');

  // One step for the tree, and one review.set beside it for the one document that has something pending.
  const tree = await expectOneStepImport(page, dialog, { button: /^Import 2 chapters/, chapters: ['The Landing', 'Salt'] });
  expect(await countOf(page, 'review.set')).toBe(1);
  const scene = scenesOf(tree, 'The Landing')[0];
  const id = scene?.id ?? '';
  const title = scene?.title ?? '';
  expect(await bodyOf(page, id)).toContain('The ferry came at noon');

  const open = async (): Promise<void> => {
    await binderTitle(page, title).click();
  };
  const surface = page.getByRole('textbox', { name: 'Document text' });
  const bar = page.getByTestId('review-bar');
  await open();
  // Word by word: the reviewer's words are marked as insertions, the words they replaced as deletions.
  await expect(surface.locator('ins')).toContainText(['came', 'noon']);
  await expect(surface.locator('del')).toContainText(['left', 'dawn']);
  await expect(bar).toContainText(/suggestions? pending review/);
  // The marks belong to no agent turn, so no turn card offers to resolve them.
  await expect(page.getByTestId('turn-review')).toHaveCount(0);

  // The review is stored, not session state: it is shown again when the project is reopened.
  await reopenProject(page, 'Word Review');
  await open();
  await expect(surface.locator('ins')).toContainText(['came', 'noon']);
  await expect(surface.locator('del')).toContainText(['left', 'dawn']);
  await expect(bar).toContainText(/suggestions? pending review/);
  expect(await bodyOf(page, id)).toContain('The ferry came at noon');

  // What is still pending is written as Word's own tracked changes and comments, with the reviewer's name on each.
  const file = await compile(page, { format: /^Word \(\.docx\)/ });
  const entries = zipEntries(new Uint8Array(file.bytes));
  const document = textEntry(entries, 'word/document.xml');
  const marked = (tag: 'ins' | 'del'): string =>
    [...document.matchAll(new RegExp(`<w:${tag}\\b([^>]*)>([\\s\\S]*?)</w:${tag}>`, 'g'))].map((match) => `${match[1] ?? ''} ${match[2] ?? ''}`).join('\n');
  const inserted = marked('ins');
  const deleted = marked('del');
  for (const word of ['came', 'noon']) expect(inserted).toContain(word);
  for (const word of ['left', 'dawn']) expect(deleted).toContain(word);
  expect(inserted).toContain('w:author="Mara"');
  expect(deleted).toContain('w:author="Mara"');
  expect(textEntry(entries, 'word/comments.xml')).toContain('Check the time.');

  // Rejecting everything is the writer's own edit: the suggestions go with it, and the comment stays on the passage it was written
  // against. The activity log is the sitting's own, so the reopen above started it empty and this resolution's `review.set` is its first.
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Reject all', exact: true }).click();
  await expect(bar).toHaveCount(0);
  await expect.poll(async () => (await bodyOf(page, id)) ?? '').toContain('The ferry left at dawn');
  await expect.poll(async () => countOf(page, 'review.set')).toBe(1);
  const settled = (await trace(page)).filter((row) => row.command === 'review.set');
  expect(settled[0]?.summary).toContain('0 suggestions and 1 comment');
});
