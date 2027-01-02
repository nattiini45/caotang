/**
 * The Word import's pending review (apps/desktop/src/import-preview/docx-review.ts, issue #439): what the reader read beside the
 * accepted document becomes the pending review of each document the import made. A document with nothing pending, or whose rejected
 * counterpart cannot be paired, gets none — and says why.
 */
import { describe, expect, it } from 'vitest';

import { splitImport, type ImportDocument } from '@caotang/import-core';
import { readDocx, type DocxImport, type DocxReviewChange, type DocxReviewComment } from '@caotang/import-docx';
import { rejectedText } from '@caotang/review';
import { rewritePictureRefs } from '@caotang/store';

import { docxReviewEntries } from '../src/import-preview/docx-review.js';
import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { NO_OVERRIDES, type CommitPlan } from '../src/import-preview/model.js';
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
const FIRST_DOCUMENT = COMMIT.params.nodes.findIndex((node) => node.type === 'document');
const ACCEPTED_BODY = COMMIT.params.nodes[FIRST_DOCUMENT]?.body ?? '';

const CHANGES = [
  { blockIndex: 1, change: { kind: 'insert' as const, text: 'came at noon', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
  { blockIndex: 1, change: { kind: 'delete' as const, text: 'left', author: 'Mara Vale', date: '2026-11-02T09:00:00Z' } },
];
const COMMENT = { blockIndex: 1, comment: { text: 'Check the time.', anchor: 'The ferry came', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } };

type Review = {
  readonly rejected: ImportDocument;
  readonly changes?: readonly { readonly blockIndex: number; readonly change: DocxReviewChange }[];
  readonly comments?: readonly { readonly blockIndex: number; readonly comment: DocxReviewComment }[];
};

/**
 * What the import derives for an accepted document and what the reader read beside it, as the commit and the ids stand after the
 * import. `stored` hands over the bodies the import stored, for a test that stores pictures under their own paths.
 */
function derive(
  accepted: ImportDocument,
  review: Review,
  options: { readonly pictures?: boolean; readonly stored?: (commit: CommitPlan, createdIds: readonly string[]) => ReadonlyMap<string, string> } = {},
) {
  const pictures = options.pictures ?? true;
  const plan = planOfSplit(split(accepted), accepted.blocks.map(previewBlockOf), { pictures });
  const commit = commitOf(plan);
  const createdIds = commit.params.nodes.map((node, index) => (node.type === 'folder' ? `folder-${index}` : `doc-${index}`));
  const storedBodies = options.stored?.(commit, createdIds);
  return {
    commit,
    createdIds,
    outcome: docxReviewEntries({
      review: {
        rejected: review.rejected,
        changes: review.changes ?? [],
        comments: review.comments ?? [],
        // These two readings are the same paragraphs in the same order, so every block is the other walk's block of the same index.
        alignment: { acceptedOfRejected: review.rejected.blocks.map((_, index) => index), rejectedOfAccepted: accepted.blocks.map((_, index) => index) },
      },
      blocks: accepted.blocks,
      rules: RULES,
      pictures,
      tree: plan.tree,
      commit,
      createdIds,
      helpers: PREVIEW_HELPERS,
      ...(storedBodies === undefined ? {} : { storedBodies }),
    }),
  };
}

const entriesFor = (review: Review) => derive(ACCEPTED, review).outcome;

describe('the Word import’s pending review (#439)', () => {
  it('derives one entry for the document with an insertion and a deletion, with the reader’s author and date', () => {
    const outcome = entriesFor({ rejected: REJECTED, changes: CHANGES });
    expect(outcome.entries.map((entry) => entry.docId)).toEqual([`doc-${FIRST_DOCUMENT}`]);
    const entry = outcome.entries[0]?.entry;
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
    // What the import keeps, counted from the entries themselves rather than from what the reader counted.
    expect(outcome.kept).toEqual({ suggestions: 2, comments: 0 });
  });

  it('keeps a comment as a review comment on the passage it was anchored to', () => {
    const outcome = entriesFor({ rejected: ACCEPTED, comments: [COMMENT] });
    expect(outcome.entries.map((entry) => entry.docId)).toEqual([`doc-${FIRST_DOCUMENT}`]);
    expect(outcome.entries[0]?.entry.suggestions).toEqual([]);
    expect(outcome.entries[0]?.entry.comments).toEqual([
      { id: 'c1', at: ACCEPTED_BODY.indexOf('The ferry came'), anchor: 'The ferry came', text: 'Check the time.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' },
    ]);
  });

  it('derives a pair whose bodies differ with no change record at all, and leaves its suggestions without an author', () => {
    const outcome = entriesFor({ rejected: REJECTED });
    expect(outcome.entries.map((entry) => entry.docId)).toEqual([`doc-${FIRST_DOCUMENT}`]);
    const entry = outcome.entries[0]?.entry;
    expect(entry?.suggestions.map((suggestion) => suggestion.kind).sort()).toEqual(['delete', 'insert']);
    expect(entry?.suggestions.find((suggestion) => suggestion.kind === 'delete')?.text).toContain('left');
    expect(entry?.suggestions.find((suggestion) => suggestion.kind === 'insert')?.text).toContain('came at noon');
    // The change list says who made a change and when; with none, the difference between the two bodies is all there is.
    expect(entry?.suggestions.every((suggestion) => suggestion.author === undefined && suggestion.date === undefined)).toBe(true);
    expect(rejectedText(ACCEPTED_BODY, entry!)).toBe('The ferry left.\n');
  });

  it('gives a document with nothing pending no entry, and ignores a change outside its blocks', () => {
    const nothing = entriesFor({ rejected: ACCEPTED });
    expect(nothing.entries).toEqual([]);
    expect(nothing.omitted.map((document) => document.nodeId)).toEqual(['scene-1', 'scene-3']);
    expect(nothing.omitted.map((document) => document.reasons)).toEqual([[{ kind: 'nothing-pending' }], [{ kind: 'nothing-pending' }]]);
    expect(entriesFor({ rejected: ACCEPTED, changes: [{ blockIndex: 99, change: CHANGES[0]!.change }] }).entries).toEqual([]);
  });

  it('says why a document holds no entry when its pair is too long to work out', () => {
    const words = (prefix: string): ImportDocument => ({ blocks: [para(Array.from({ length: 3000 }, (_, index) => `${prefix}${index}`).join(' '))] });
    const { commit, outcome } = derive(words('a'), { rejected: words('b') });
    expect(outcome.entries).toEqual([]);
    expect(outcome.omitted).toEqual([{ nodeId: commit.written[0]?.nodeId, title: expect.any(String), reasons: [{ kind: 'refused', reason: 'too-long' }] }]);
  });

  it('derives against the picture paths the import stored, so the words a reviewer deleted come back into the prose they were deleted from', () => {
    const pictured = (text: string): ImportDocument => ({
      blocks: [heading(1, 'Chapter One'), para(`![Map](import:docx-image-1) ${text}`), heading(1, 'Chapter Two'), para('The letter arrived on a Tuesday.')],
    });
    // What `binder.importTree` stores: every body's picture ref becomes the path the picture was stored under.
    const paths = new Map([['import:docx-image-1', '../assets/map-1a2b3c4d5e6f.png']]);
    const stored = (body: string): string => rewritePictureRefs(body, paths).body;
    const { commit, createdIds, outcome } = derive(
      pictured('The ferry came at noon.'),
      {
        rejected: pictured('The ferry left at noon.'),
        changes: [
          { blockIndex: 1, change: { kind: 'insert', text: 'came at', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } },
          { blockIndex: 1, change: { kind: 'delete', text: 'left', author: 'Mara Vale', date: '2026-11-02T09:00:00Z' } },
        ],
      },
      { stored: (built, ids) => new Map(built.written.map(({ index }) => [ids[index] as string, stored(built.params.nodes[index]?.body ?? '')])) },
    );
    const first = commit.written[0]?.index ?? 0;
    const storedBody = stored(commit.params.nodes[first]?.body ?? '');
    expect(storedBody).toBe('![Map](../assets/map-1a2b3c4d5e6f.png) The ferry came at noon.\n');
    expect(outcome.entries.map((entry) => entry.docId)).toEqual([createdIds[first]]);
    const entry = outcome.entries[0]?.entry;
    // The entry stands against the body the import stored: reading it back gives the stored text with every change rejected.
    expect(rejectedText(storedBody, entry!)).toBe(stored('![Map](import:docx-image-1) The ferry left at noon.\n'));
    const deletion = entry?.suggestions.find((suggestion) => suggestion.kind === 'delete');
    expect(storedBody.slice(0, deletion?.at)).toBe('![Map](../assets/map-1a2b3c4d5e6f.png) The ferry ');
    expect(deletion).toMatchObject({ kind: 'delete', text: 'left', author: 'Mara Vale', date: '2026-11-02T09:00:00Z' });
  });

  it('leaves a comment whose passage the body does not hold out of the entry and counts it, rather than putting it on a passage that reads the same', () => {
    // The pictures option is off: the paragraph with the picture in it is written without it, so the passage the comment was
    // anchored to is not in the body as it is written, and the words it reads like stand in the paragraph before it.
    const pictured: ImportDocument = {
      blocks: [heading(1, 'Chapter One'), para('The ferry came at noon.'), para('The ferry ![Map](import:docx-image-1) left at dawn.')],
    };
    const comment = { blockIndex: 2, comment: { text: 'Which ferry?', anchor: 'The ferry', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' } };
    const { outcome } = derive(pictured, { rejected: pictured, comments: [comment] }, { pictures: false });
    expect(outcome.entries).toEqual([]);
    expect(outcome.omitted.map((document) => document.reasons)).toEqual([[{ kind: 'nothing-pending' }, { kind: 'comments-dropped', count: 1 }]]);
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
const comment = (id: string, text: string): string => `<w:comment w:id="${id}" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z"><w:p>${run(text)}</w:p></w:comment>`;
/** The comment range and reference of the comment `id`, around `inner`. */
const commented = (id: string, inner: string): string => `<w:commentRangeStart w:id="${id}"/>${inner}<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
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

/** The body the import writes for each document, by preview node id, and what the review derivation makes of them. */
function imported(value: DocxImport): { readonly bodies: Map<string, string>; readonly outcome: ReturnType<typeof docxReviewEntries> } {
  const plan = planOfSplit(splitImport(value.document, RULES, { labels: splitLabels() }), value.document.blocks.map(previewBlockOf));
  const commit = commitOf(plan);
  const createdIds = commit.params.nodes.map((node, index) => (node.type === 'folder' ? `folder-${index}` : `doc-${index}`));
  const bodies = new Map(commit.written.map(({ nodeId, index }) => [nodeId, commit.params.nodes[index]?.body ?? '']));
  const outcome =
    value.review === undefined
      ? { entries: [], omitted: [], kept: { suggestions: 0, comments: 0 } }
      : docxReviewEntries({ review: value.review, blocks: value.document.blocks, rules: RULES, pictures: true, tree: plan.tree, commit, createdIds, helpers: PREVIEW_HELPERS });
  return { bodies, outcome };
}

describe('the Word import’s pending review, read from a real file (#439)', () => {
  it('keeps a paragraph the reviewer deleted as a pending deletion in the document it was deleted from', async () => {
    const bytes = wordFile(
      p('Chapter One', 'Heading1') + p('Alpha.') + `<w:p>${del(delRun('Beta.'))}</w:p>` + p('Chapter Two', 'Heading1') + `<w:p>${run('Gamma ')}${ins(run('arrived'))}${run('.')}</w:p>`,
    );
    const { bodies, outcome } = imported(await read(bytes, 'review'));
    // Both documents keep their review: the one the paragraph was deleted from, and the one after it.
    expect(outcome.entries.map((entry) => entry.docId)).toEqual(['doc-1', 'doc-3']);
    const first = outcome.entries[0]?.entry;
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
    const second = outcome.entries[1]?.entry;
    // A suggestion keeps the body text that stood on each side of its place, so it can be found again after an edit.
    expect(second?.suggestions).toEqual([{ id: 's1', kind: 'insert', at: 6, text: 'arrived', before: 'Gamma ', after: '.\n', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' }]);
    expect(rejectedText(bodies.get('scene-3') ?? '', second!)).toBe('Gamma .\n');
    // Review mode stores what accept mode stores.
    expect([...bodies.values()]).toEqual([...imported(await read(bytes, 'accept')).bodies.values()]);
  });

  it('gives a document no entry when a deleted heading makes the two walks split differently, and says why', async () => {
    const bytes = wordFile(p('Chapter One', 'Heading1') + p('Alpha.') + `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${del(delRun('Chapter Two'))}</w:p>` + p('Beta.'));
    const { bodies, outcome } = imported(await read(bytes, 'review'));
    // The document holds both paragraphs in the accepted text and only the first in the rejected one: nothing may be guessed from that.
    expect(bodies.get('scene-1')).toBe('Alpha.\n\nBeta.\n');
    expect(outcome.entries).toEqual([]);
    expect(outcome.omitted).toEqual([{ nodeId: 'scene-1', title: expect.any(String), reasons: [{ kind: 'no-counterpart' }] }]);
    // The import itself is not refused, and stores what accept mode stores.
    expect([...bodies.values()]).toEqual([...imported(await read(bytes, 'accept')).bodies.values()]);
  });

  it('derives a document a tracked change inserted whole against an empty rejected body', async () => {
    const bytes = wordFile(p('Chapter One', 'Heading1') + p('Alpha.') + `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${ins(run('Chapter Two'))}</w:p>` + `<w:p>${ins(run('Beta.'))}</w:p>`);
    const { bodies, outcome } = imported(await read(bytes, 'review'));
    // The rejected walk holds neither the chapter nor its scene: there is nothing to pair, and nothing ambiguous about that.
    expect(outcome.entries.map((entry) => entry.docId)).toEqual(['doc-3']);
    const body = bodies.get('scene-3') ?? '';
    expect(body).toBe('Beta.\n');
    const entry = outcome.entries[0]?.entry;
    expect(entry?.suggestions).toMatchObject([{ kind: 'insert', text: 'Beta.\n', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' }]);
    // Rejecting the insertion leaves nothing: the scene was not in the file before the change.
    expect(rejectedText(body, entry!)).toBe('');
  });

  it('places a comment on the passage it was written against, as that passage stands in the body', async () => {
    const bytes = wordFile(
      p('The harbour was quiet.') + `<w:p>${commented('1', `${run('The ')}${run('ferry', true)}${run(' came at noon.')}`)}</w:p>`,
      comment('1', 'Check the time.'),
    );
    const { bodies, outcome } = imported(await read(bytes, 'review'));
    const body = [...bodies.values()][0] ?? '';
    expect(outcome.entries.map((entry) => entry.docId)).toEqual(['doc-1']);
    const at = body.indexOf('The **ferry** came at noon.');
    expect(at).toBeGreaterThan(0);
    expect(outcome.entries[0]?.entry.comments).toEqual([{ id: 'c1', at, anchor: 'The **ferry** came at noon.', text: 'Check the time.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' }]);
  });

  it('places a comment on the passage it was written against, never on an earlier passage that reads the same', async () => {
    const bytes = wordFile(p('The harbour was quiet. The ferry came at noon.') + `<w:p>${commented('1', run('The ferry came at noon.'))}</w:p>`, comment('1', 'Check the time.'));
    const { bodies, outcome } = imported(await read(bytes, 'review'));
    const body = [...bodies.values()][0] ?? '';
    const earlier = body.indexOf('The ferry came at noon.');
    const anchored = body.indexOf('The ferry came at noon.', earlier + 1);
    expect(earlier).toBeGreaterThanOrEqual(0);
    expect(anchored).toBeGreaterThan(earlier);
    expect(outcome.entries.map((entry) => entry.docId)).toEqual(['doc-1']);
    expect(outcome.entries[0]?.entry.comments).toEqual([{ id: 'c1', at: anchored, anchor: 'The ferry came at noon.', text: 'Check the time.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' }]);
  });

  it('stands a comment that anchored nothing where its paragraph stands, not at the start of the body', async () => {
    const bytes = wordFile(p('The harbour was quiet.') + `<w:p>${run('The ferry came at noon.')}<w:r><w:commentReference w:id="1"/></w:r></w:p>`, comment('1', 'A note on the scene.'));
    const { bodies, outcome } = imported(await read(bytes, 'review'));
    const body = [...bodies.values()][0] ?? '';
    const at = body.indexOf('The ferry came at noon.');
    expect(at).toBeGreaterThan(0);
    expect(outcome.entries.map((entry) => entry.docId)).toEqual(['doc-1']);
    expect(outcome.entries[0]?.entry.comments).toEqual([{ id: 'c1', at, anchor: '', text: 'A note on the scene.', author: 'Mara Vale', date: '2026-11-01T10:00:00Z' }]);
  });
});
