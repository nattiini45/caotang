/**
 * The Word preview's tracked-changes chip in review mode (apps/desktop/src/import-preview/docx-source.ts, issue #439): the fourth
 * choice keeps the changes as suggestions the writer reviews in place, the three it had keep their behaviour, and the report says
 * what the import actually keeps — and what it could not keep — before anything is written.
 */
import { describe, expect, it } from 'vitest';

import type { ImportDocument } from '@caotang/import-core';

import { DOCX_CHIPS, docxPreviewSource, reviewSkippedSentences, trackedDocumentSource, type TrackedDocumentRead, type TrackedReadOptions } from '../src/import-preview/docx-source.js';
import { PREVIEW_HELPERS } from '../src/import-preview/helpers.js';
import { NO_OVERRIDES, initialSettings, type ImportPreviewSource, type PreviewPlan, type PreviewSettings, type ReviewInput } from '../src/import-preview/model.js';
import { rawZip } from '../../../packages/import-read/test/zip-fixtures.js';
import { bytesOf, commitOf, setupImportPreview } from './support/import-preview.js';

setupImportPreview();

const DOC: ImportDocument = { blocks: [{ kind: 'para', text: 'The ferry came at noon.', md: 'The ferry came at noon.' }] };
const READ: TrackedDocumentRead = { document: DOC, assetData: new Map(), changes: { insertions: 1, deletions: 1 }, deletions: [], remoteImages: [] };

/** A tracked-document source over a read that only records the options it was asked for. */
function fakeSource(offersReview: boolean): { readonly source: ImportPreviewSource; readonly seen: TrackedReadOptions[] } {
  const seen: TrackedReadOptions[] = [];
  const source = trackedDocumentSource<TrackedDocumentRead>({
    fileName: 'redline.docx',
    open: { kind: 'open', reader: 'docx', bytes: new Uint8Array() },
    trackedChip: DOCX_CHIPS.tracked,
    read: async (_host, options) => {
      seen.push(options);
      return READ;
    },
    commentsLabel: (count) => `Comments become scene notes (${count})`,
    report: () => [],
    ...(offersReview ? { offersReview: true } : {}),
  });
  return { source, seen };
}

const readWith = async (source: ImportPreviewSource, value: string): Promise<void> => {
  const settings: PreviewSettings = { chips: { [DOCX_CHIPS.tracked]: value }, options: {} };
  await source.prepare?.(settings, new AbortController().signal);
};

const trackedChip = (source: ImportPreviewSource) => source.chips().find((candidate) => candidate.id === DOCX_CHIPS.tracked);

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const delRun = (text: string): string => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const heading = (text: string): string => `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${run(text)}</w:p>`;
const para = (inner: string): string => `<w:p>${inner}</w:p>`;
const ins = (inner: string, id: string): string => `<w:ins w:id="${id}" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">${inner}</w:ins>`;
const del = (inner: string, id: string): string => `<w:del w:id="${id}" w:author="Mara Vale" w:date="2026-11-02T09:00:00Z">${inner}</w:del>`;

/** A Word file with this body, the style its chapters are written in, and these comments. */
function wordFile(body: string, comments?: string): Uint8Array {
  return rawZip([
    { name: '[Content_Types].xml', data: bytesOf('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { name: 'word/document.xml', data: bytesOf(`<?xml version="1.0"?><w:document ${W_NS}><w:body>${body}</w:body></w:document>`) },
    {
      name: 'word/styles.xml',
      data: bytesOf(`<?xml version="1.0"?><w:styles ${W_NS}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`),
    },
    ...(comments === undefined ? [] : [{ name: 'word/comments.xml', data: bytesOf(`<?xml version="1.0"?><w:comments ${W_NS}>${comments}</w:comments>`) }]),
  ]);
}

/** A Word file with one insertion, one deletion and one comment anchored to a passage. */
function redlineDocx(): Uint8Array {
  return wordFile(
    heading('The Landing') +
      para(`${run('The ferry ')}${ins(run('came at noon'), '1')}${del(delRun('left at dawn'), '2')}${run('.')}`) +
      para(`<w:commentRangeStart w:id="1"/>${run('The letter arrived.')}<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>`),
    '<w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z"><w:p><w:r><w:t>Check the time.</w:t></w:r></w:p></w:comment>',
  );
}

/** A Word file whose second chapter heading was deleted as a tracked change, so the two readings of it split differently. */
function splitDocx(): Uint8Array {
  return wordFile(heading('The Landing') + para(run('Alpha.')) + `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${del(delRun('Chapter Two'), '3')}</w:p>` + para(run('Beta.')));
}

/** A Word file whose one paragraph is 3,000 inserted words and 3,000 deleted ones: a pair too long for the import to work out. */
function longDocx(): Uint8Array {
  const words = (prefix: string): string => Array.from({ length: 3000 }, (_, index) => `${prefix}${index}`).join(' ');
  return wordFile(para(`${ins(run(words('kept')), '1')}${del(delRun(words('cut')), '2')}`));
}

/** What the dialog hands a source that read something beside the document: the plan, the settings it was made with, the helpers. */
const askedOf = (plan: PreviewPlan, settings: PreviewSettings): ReviewInput => ({ plan, settings, overrides: NO_OVERRIDES, excluded: [], helpers: PREVIEW_HELPERS });

/** The review the source derives once the tree is written, as the dialog asks for it. */
function afterImport(source: ImportPreviewSource, plan: PreviewPlan, settings: PreviewSettings) {
  const commit = commitOf(plan);
  const createdIds = commit.params.nodes.map((node, index) => (node.type === 'folder' ? `folder-${index}` : `doc-${index}`));
  const storedBodies = new Map(commit.written.map(({ index }) => [createdIds[index] as string, commit.params.nodes[index]?.body ?? '']));
  return source.reviewEntries?.({ ...askedOf(plan, settings), commit, createdIds, storedBodies });
}

/** The source in review mode, its plan, and the report the dialog shows for it. */
async function reviewing(fileName: string, bytes: Uint8Array) {
  const source = docxPreviewSource(fileName, bytes);
  await source.load?.(() => {}, new AbortController().signal);
  const base = initialSettings(source.chips(), source.options());
  const settings: PreviewSettings = { ...base, chips: { ...base.chips, [DOCX_CHIPS.tracked]: 'review' } };
  await source.prepare?.(settings, new AbortController().signal);
  const plan = source.plan(settings, NO_OVERRIDES);
  const lists = source.report?.(plan, askedOf(plan, settings)) ?? [];
  return { source, settings, plan, lists, lines: lists.flatMap((list) => list.lines), skipped: lists.find((list) => list.label === 'What could not be kept as suggestions')?.lines };
}

describe('the Word preview’s tracked-changes chip in review mode (#439)', () => {
  it('offers a fourth choice and reads the file in review mode for it', async () => {
    const { source, seen } = fakeSource(true);
    await readWith(source, 'accept');
    expect(trackedChip(source)?.options.map((option) => option.value)).toEqual(['accept', 'reject', 'keep', 'review']);
    expect(seen.at(-1)?.tracked).toBe('accept');
    await readWith(source, 'review');
    expect(seen.at(-1)?.tracked).toBe('review');
  });

  it('leaves the three choices it had reading as they read before', async () => {
    const { source, seen } = fakeSource(true);
    for (const mode of ['accept', 'reject', 'keep'] as const) {
      await readWith(source, mode);
      expect(seen.at(-1)?.tracked).toBe(mode);
    }
  });

  it('offers a reader that cannot keep them the three choices it always had', async () => {
    const { source, seen } = fakeSource(false);
    await readWith(source, 'accept');
    expect(trackedChip(source)?.options.map((option) => option.value)).toEqual(['accept', 'reject', 'keep']);
    await readWith(source, 'review');
    expect(seen.at(-1)?.tracked).toBe('accept');
  });

  it('says in the report what the import keeps of the changes and the comments, and stores the accepted text', async () => {
    const source = docxPreviewSource('redline.docx', redlineDocx());
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const acceptedPlan = source.plan(settings, NO_OVERRIDES);
    const accepted = (source.report?.(acceptedPlan, askedOf(acceptedPlan, settings)) ?? []).flatMap((list) => list.lines);
    expect(accepted.join('\n')).not.toContain('suggestion');

    const reviewing = { ...settings, chips: { ...settings.chips, [DOCX_CHIPS.tracked]: 'review' } };
    await source.prepare?.(reviewing, new AbortController().signal);
    const plan = source.plan(reviewing, NO_OVERRIDES);
    const lists = source.report?.(plan, askedOf(plan, reviewing)) ?? [];
    const lines = lists.flatMap((list) => list.lines);
    // Counted from the entries the import would write, not from what the reader counted: the reader read one insertion and one
    // deletion, and the entry holds four suggestions, because the word diff splits each reworded phrase where the two readings
    // share a word (“came at noon” against “left at dawn”, at “at”).
    expect(lines).toContain('4 suggestions are kept in the imported documents, where you can accept or reject them');
    expect(lines).toContain('1 comment is kept on the passage it was written against, and as a scene note');
    expect(lists.map((list) => list.label)).not.toContain('What could not be kept as suggestions');
    expect(JSON.stringify(plan.blocks)).toContain('came at noon');
    expect(JSON.stringify(plan.blocks)).not.toContain('left at dawn');
    // The same derivation once the tree is written: one entry for the one document, and nothing skipped.
    const review = afterImport(source, plan, reviewing);
    expect(review?.entries.map((entry) => entry.docId)).toEqual(['doc-1']);
    expect(review?.entries[0]?.entry.suggestions.map((suggestion) => suggestion.kind).sort()).toEqual(['delete', 'delete', 'insert', 'insert']);
    expect(review?.entries[0]?.entry.comments.map((comment) => comment.anchor)).toEqual(['The letter arrived.']);
    expect(review?.skipped).toEqual([]);
    source.dispose?.();
  });

  it('says in the report which document could not keep its tracked changes, before anything is written, and says so again when the import finishes', async () => {
    const { source, settings, plan, lists, skipped } = await reviewing('split.docx', splitDocx());
    expect(skipped).toEqual(['1 document is imported without its tracked changes, because the import could not match it to the file with those changes rejected.']);
    // Nothing is claimed as kept for it.
    expect(lists.flatMap((list) => list.lines).some((line) => line.includes('suggestion'))).toBe(false);
    const review = afterImport(source, plan, settings);
    expect(review?.entries).toEqual([]);
    expect(review?.skipped).toEqual(['1 document is imported without its tracked changes, because the import could not match it to the file with those changes rejected.']);
    source.dispose?.();
  });

  it('says in the report that a document too long to work out is imported without its tracked changes, before anything is written', async () => {
    const { source, skipped } = await reviewing('long.docx', longDocx());
    expect(skipped).toEqual(['1 document is too long for the import to work out its tracked changes, so it is imported without them.']);
    source.dispose?.();
  });

  it('words what could not be kept, one sentence for each kind of reason', () => {
    expect(reviewSkippedSentences([])).toEqual([]);
    expect(
      reviewSkippedSentences([
        { nodeId: 'scene-1', title: 'One', reasons: [{ kind: 'no-counterpart' }] },
        { nodeId: 'scene-2', title: 'Two', reasons: [{ kind: 'refused', reason: 'too-long' }] },
        { nodeId: 'scene-3', title: 'Three', reasons: [{ kind: 'refused', reason: 'caps' }, { kind: 'comments-dropped', count: 1 }] },
        { nodeId: 'scene-4', title: 'Four', reasons: [{ kind: 'unmatched' }] },
        { nodeId: 'scene-5', title: 'Five', reasons: [{ kind: 'nothing-pending' }] },
        { nodeId: 'scene-6', title: 'Six', reasons: [{ kind: 'no-counterpart' }, { kind: 'comments-dropped', count: 2 }] },
      ]),
    ).toEqual([
      '2 documents are imported without their tracked changes, because the import could not match them to the file with those changes rejected.',
      '1 document is too long for the import to work out its tracked changes, so it is imported without them.',
      '1 document holds more tracked changes or comments than one review can keep, so it is imported without them.',
      '1 document holds text the import could not match its tracked changes to, so it is imported without them.',
      '3 comments could not be placed on the passages they were written against, so they are kept as scene notes only.',
    ]);
  });
});
