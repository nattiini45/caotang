/**
 * The Word preview's tracked-changes chip in review mode (apps/desktop/src/import-preview/docx-source.ts, issue #439): the fourth
 * choice keeps the changes as suggestions the writer reviews in place, the three it had keep their behaviour, and the report says
 * what happens to the changes and the comments.
 */
import { describe, expect, it } from 'vitest';

import type { ImportDocument } from '@caotang/import-core';

import { DOCX_CHIPS, docxPreviewSource, trackedDocumentSource, type TrackedDocumentRead, type TrackedReadOptions } from '../src/import-preview/docx-source.js';
import { NO_OVERRIDES, initialSettings, type ImportPreviewSource, type PreviewSettings } from '../src/import-preview/model.js';
import { rawZip } from '../../../packages/import-read/test/zip-fixtures.js';
import { bytesOf, setupImportPreview } from './support/import-preview.js';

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

/** A Word file with one insertion, one deletion and one comment anchored to a passage. */
function redlineDocx(): Uint8Array {
  const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const body =
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>The Landing</w:t></w:r></w:p>' +
    `<w:p>${run('The ferry ')}<w:ins w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z">${run('came at noon')}</w:ins>` +
    '<w:del w:id="2" w:author="Mara Vale" w:date="2026-11-02T09:00:00Z"><w:r><w:delText xml:space="preserve">left at dawn</w:delText></w:r></w:del>' +
    `${run('.')}</w:p>` +
    `<w:p><w:commentRangeStart w:id="1"/>${run('The letter arrived.')}<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p>`;
  return rawZip([
    { name: '[Content_Types].xml', data: bytesOf('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { name: 'word/document.xml', data: bytesOf(`<?xml version="1.0"?><w:document ${W_NS}><w:body>${body}</w:body></w:document>`) },
    {
      name: 'word/styles.xml',
      data: bytesOf(`<?xml version="1.0"?><w:styles ${W_NS}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`),
    },
    {
      name: 'word/comments.xml',
      data: bytesOf(
        `<?xml version="1.0"?><w:comments ${W_NS}><w:comment w:id="1" w:author="Mara Vale" w:date="2026-11-01T10:00:00Z"><w:p><w:r><w:t>Check the time.</w:t></w:r></w:p></w:comment></w:comments>`,
      ),
    },
  ]);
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

  it('says in the report what happens to the changes and the comments, and stores the accepted text', async () => {
    const source = docxPreviewSource('redline.docx', redlineDocx());
    await source.load?.(() => {}, new AbortController().signal);
    const settings = initialSettings(source.chips(), source.options());
    const accepted = (source.report?.(source.plan(settings, NO_OVERRIDES)) ?? []).flatMap((list) => list.lines);
    expect(accepted.join('\n')).not.toContain('suggestion');

    const reviewing = { ...settings, chips: { ...settings.chips, [DOCX_CHIPS.tracked]: 'review' } };
    await source.prepare?.(reviewing, new AbortController().signal);
    const plan = source.plan(reviewing, NO_OVERRIDES);
    const lines = (source.report?.(plan) ?? []).flatMap((list) => list.lines);
    expect(lines).toContain('2 tracked changes are kept as suggestions you can accept or reject in the imported documents');
    expect(lines).toContain('1 comment is kept on the passage it was written against, and as a scene note');
    expect(JSON.stringify(plan.blocks)).toContain('came at noon');
    expect(JSON.stringify(plan.blocks)).not.toContain('left at dawn');
    source.dispose?.();
  });
});
