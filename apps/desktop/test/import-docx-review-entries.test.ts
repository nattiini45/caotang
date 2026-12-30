/**
 * The Word import's pending review (apps/desktop/src/import-preview/docx-review.ts, issue #439): what the reader read beside the
 * accepted document becomes the pending review of each document the import made. A document with nothing pending, or whose rejected
 * counterpart cannot be paired, gets none.
 */
import { describe, expect, it } from 'vitest';

import { splitImport, type ImportDocument } from '@caotang/import-core';
import { readDocx, type DocxImport } from '@caotang/import-docx';
import { rejectedText } from '@caotang/review';

import { docxReviewEntries } from '../src/import-preview/docx-review.js';
import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { NO_OVERRIDES } from '../src/import-preview/model.js';
import { planOfSplit, previewBlockOf, rulesFromSettings, splitLabels } from '../src/import-preview/splitter-plan.js';
import { rawZip } from '../../../packages/import-read/test/zip-fixtures.js';
import { bytesOf, commitOf, setupImportPreview } from './support/import-preview.js';

setupImportPreview();

const para = (text: string): ImportDocument['blocks'][number] => ({ kind: 'para', text, md: text });
const heading = (level: number, text: string): ImportDocument['blocks'][number] => ({ kind: 'heading', level, text, md: `${'#'.repeat(level)} ${text}` });

/** Two chapters; the first scene carries an insertion and a deletion. */
const ACCEPTED: ImportDocument = {
  blocks: [heading(1, 'Chapter One'), para('The ferry came at noon.'), heading(1, 'Chapter Two'), para('The letter arrived on a Tuesday.')],
};
const REJECTED: ImportDocument = {
  blocks: [heading(1, 'Chapter One'), para('The ferry left.'), heading(1, 'Chapter Two'), para('The letter arrived on a Tuesday.')],
};

const RULES = rulesFromSettings({}, NO_OVERRIDES);
const split = (doc: ImportDocument) => splitImport(doc, RULES, { labels: splitLabels() });
const PLAN = planOfSplit(split(ACCEPTED), ACCEPTED.blocks.map(previewBlockOf));
const COMMIT = commitOf(PLAN);
/** The ids the import makes, one per node it writes: the document of the first chapter reads `doc-<its index>`. */
const CREATED = COMMIT.params.nodes.map((node, index) => (node.type === 'folder' ? `folder-${index}` : `doc-${index}`));
const FIRST_DOCUMENT = COMMIT.params.nodes.findIndex((node) => node.type === 'document');
const ACCEPTED_BODY = COMMIT.params.nodes[FIRST_DOCUMENT]?.body ?? '';

const CHANGES = [
  { blockIndex: 1, change: { kind: 'insert' as const, text: 'came at noon', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
  { blockIndex: 1, change: { kind: 'delete' as const, text: 'left', author: 'Mara Vale', date: '2026-11-02T09:00:00Z' } },
];
const COMMENT = { blockIndex: 1, comment: { text: 'Check the time.', anchor: 'The ferry came', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } };

type Review = { readonly rejected: ImportDocument; readonly changes?: typeof CHANGES; readonly comments?: readonly [typeof COMMENT] };

const entriesFor = (review: Review) =>
  docxReviewEntries({
    review: {
      rejected: review.rejected,
      changes: review.changes ?? [],
      comments: review.comments ?? [],
      // These two readings are the same paragraphs in the same order, so every block is the other walk's block of the same index.
      alignment: { acceptedOfRejected: review.rejected.blocks.map((_, index) => index), rejectedOfAccepted: ACCEPTED.blocks.map((_, index) => index) },
    },
    rules: RULES,
    pictures: true,
    tree: PLAN.tree,
    commit: COMMIT,
    createdIds: CREATED,
    helpers: PREVIEW_HELPERS,
  });

describe('the Word import’s pending review (#439)', () => {
  it('derives one entry for the document with an insertion and a deletion, with the reader’s author and date', () => {
    const entries = entriesFor({ rejected: REJECTED, changes: CHANGES });
    expect(entries.map((entry) => entry.docId)).toEqual([`doc-${FIRST_DOCUMENT}`]);
    const entry = entries[0]?.entry;
    expect(entry?.suggestions.map((suggestion) => suggestion.kind).sort()).toEqual(['delete', 'insert']);
    const inserted = entry?.suggestions.find((suggestion) => suggestion.kind === 'insert');
    const deleted = entry?.suggestions.find((suggestion) => suggestion.kind === 'delete');
    expect(inserted?.text).toContain('came at noon');
    expect(inserted).toMatchObject({ author: 'Mara Vale', date: '2026-11-01T10:00:00Z' });
    expect(deleted?.text).toContain('left');
    expect(deleted).toMatchObject({ author: 'Mara Vale', date: '2026-11-02T09:00:00Z' });
    // The entry stands against the body the import wrote: reading it back gives the text with every change rejected.
    const back = rejectedText(ACCEPTED_BODY, entry!);
    expect(back).toContain('The ferry left.');
    expect(back).not.toContain('came at noon');
  });

  it('keeps a comment as a review comment on the passage it was anchored to', () => {
    const entries = entriesFor({ rejected: ACCEPTED, comments: [COMMENT] });
    expect(entries.map((entry) => entry.docId)).toEqual([`doc-${FIRST_DOCUMENT}`]);
    expect(entries[0]?.entry.suggestions).toEqual([]);
    expect(entries[0]?.entry.comments).toEqual([
      { id: 'c1', at: ACCEPTED_BODY.indexOf('The ferry came'), anchor: 'The ferry came', text: 'Check the time.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' },
    ]);
  });

  it('gives a document with nothing pending no entry, and ignores a change outside its blocks', () => {
    expect(entriesFor({ rejected: REJECTED })).toEqual([]);
    expect(entriesFor({ rejected: REJECTED, changes: [{ blockIndex: 99, change: CHANGES[0]!.change }] })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------
// Real files: what the reader read beside the document, and what the import wrote
// ---------------------------------------------------------------------------------------------------------------------------

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string, bold = false): string => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const delRun = (text: string): string => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const p = (text: string, style?: string): string => `<w:p>${style === undefined ? '' : `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}${run(text)}</w:p>`;
const ins = (inner: string, id = '9'): string => `<w:ins w:id="${id}" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">${inner}</w:ins>`;
const del = (inner: string, id = '1'): string => `<w:del w:id="${id}" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">${inner}</w:del>`;
const STYLES =
  '<w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>';

/** A Word file with this body, the style its chapters are written in, and these comments. */
function wordFile(body: string, comments?: string): Uint8Array {
  const part = (name: string, inner: string): { name: string; data: Uint8Array } => ({ name: `word/${name}.xml`, data: bytesOf(`<?xml version="1.0" encoding="UTF-8"?><w:${name} ${W_NS}>${inner}</w:${name}>`) });
  return rawZip([
    { name: '[Content_Types].xml', data: bytesOf('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    part('document', `<w:body>${body}</w:body>`),
    part('styles', STYLES),
    ...(comments === undefined ? [] : [part('comments', comments)]),
  ]);
}

async function read(bytes: Uint8Array, tracked: 'accept' | 'review'): Promise<DocxImport> {
  const result = await readDocx(bytes, { tracked });
  if (!result.ok) throw new Error(`the reader refused the file (${result.error.kind})`);
  return result.value;
}

/** The body the import writes for each document, by preview node id, and the entries the review gives them. */
function imported(value: DocxImport): { readonly bodies: Map<string, string>; readonly entries: ReturnType<typeof docxReviewEntries> } {
  const plan = planOfSplit(splitImport(value.document, RULES, { labels: splitLabels() }), value.document.blocks.map(previewBlockOf));
  const commit = commitOf(plan);
  const createdIds = commit.params.nodes.map((node, index) => (node.type === 'folder' ? `folder-${index}` : `doc-${index}`));
  const bodies = new Map(commit.written.map(({ nodeId, index }) => [nodeId, commit.params.nodes[index]?.body ?? '']));
  const entries = value.review === undefined ? [] : docxReviewEntries({ review: value.review, rules: RULES, pictures: true, tree: plan.tree, commit, createdIds, helpers: PREVIEW_HELPERS });
  return { bodies, entries };
}

describe('the Word import’s pending review, read from a real file (#439)', () => {
  it('keeps a paragraph the reviewer deleted as a pending deletion in the document it was deleted from', async () => {
    const bytes = wordFile(
      p('Chapter One', 'Heading1') + p('Alpha.') + `<w:p>${del(delRun('Beta.'))}</w:p>` + p('Chapter Two', 'Heading1') + `<w:p>${run('Gamma ')}${ins(run('arrived'))}${run('.')}</w:p>`,
    );
    const { bodies, entries } = imported(await read(bytes, 'review'));
    // Both documents keep their review: the one the paragraph was deleted from, and the one after it.
    expect(entries.map((entry) => entry.docId)).toEqual(['doc-1', 'doc-3']);
    const first = entries[0]?.entry;
    const firstBody = bodies.get('scene-1') ?? '';
    expect(firstBody).toBe('Alpha.\n');
    expect(first?.suggestions).toHaveLength(1);
    const deletion = first?.suggestions[0];
    expect(deletion).toMatchObject({ kind: 'delete', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' });
    expect(deletion?.text).toContain('Beta.');
    expect(deletion?.at).toBeGreaterThanOrEqual(0);
    expect(deletion?.at).toBeLessThanOrEqual(firstBody.length);
    // The words the reviewer deleted can be put back, into the body the import wrote: reading the entry back gives the text with every change rejected.
    expect(rejectedText(firstBody, first!)).toBe('Alpha.\n\nBeta.\n');
    const second = entries[1]?.entry;
    expect(second?.suggestions).toEqual([{ id: 's1', kind: 'insert', at: 6, text: 'arrived', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' }]);
    expect(rejectedText(bodies.get('scene-3') ?? '', second!)).toBe('Gamma .\n');
    // Review mode stores what accept mode stores.
    expect([...bodies.values()]).toEqual([...imported(await read(bytes, 'accept')).bodies.values()]);
  });

  it('gives a document no entry when a deleted heading makes the two walks split differently', async () => {
    const bytes = wordFile(p('Chapter One', 'Heading1') + p('Alpha.') + `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${del(delRun('Chapter Two'))}</w:p>` + p('Beta.'));
    const { bodies, entries } = imported(await read(bytes, 'review'));
    // The document holds both paragraphs in the accepted text and only the first in the rejected one: nothing may be guessed from that.
    expect(bodies.get('scene-1')).toBe('Alpha.\n\nBeta.\n');
    expect(entries).toEqual([]);
    // The import itself is not refused, and stores what accept mode stores.
    expect([...bodies.values()]).toEqual([...imported(await read(bytes, 'accept')).bodies.values()]);
  });

  it('places a comment on the passage it was written against, as that passage stands in the body', async () => {
    const bytes = wordFile(
      p('The harbour was quiet.') +
        `<w:p><w:commentRangeStart w:id="1"/>${run('The ')}${run('ferry', true)}${run(' came at noon.')}<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>`,
      '<w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z"><w:p>' + run('Check the time.') + '</w:p></w:comment>',
    );
    const { bodies, entries } = imported(await read(bytes, 'review'));
    const body = [...bodies.values()][0] ?? '';
    expect(entries.map((entry) => entry.docId)).toEqual(['doc-1']);
    const at = body.indexOf('The **ferry** came at noon.');
    expect(at).toBeGreaterThan(0);
    expect(entries[0]?.entry.comments).toEqual([{ id: 'c1', at, anchor: 'The **ferry** came at noon.', text: 'Check the time.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' }]);
  });
});
