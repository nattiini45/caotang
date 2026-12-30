/**
 * **Import Word…** through the shared preview (import-docx.md, issue #279): the Word reader (`@caotang/import-docx`) turns a
 * `.docx` — or a zip of them — into blocks, pictures and the text the scan must still read, and the splitter source shows them.
 * Tracked changes are a chip (accept, reject, keep); underline as italics, comments and the pictures are options. Nothing is
 * written until Import, which commits one `binder.importTree`, the pictures included.
 *
 * The reader runs in the preview's `'self'` Worker host, under the shared archive caps and the host's timeout and Cancel. The
 * bytes are handed over once; changing a chip or an option re-reads the Worker's cached copy.
 */
/* lingui-set comment="The Word import. Interpolated values: file (the file's name), count (pictures, changes, notes), size (megabytes)" */

import { plural, t } from '@lingui/core/macro';
import type { DocxError, DocxImport, TrackedMode } from '@caotang/import-docx';

import { formatCount } from '../i18n/locale.js';
import { docxReviewEntries } from './docx-review.js';
import type { ImportPreviewSource, PreviewChip, PreviewReportList, PreviewSettings, ReviewEntriesInput, ReviewEntryToWrite, ScanExtra } from './model.js';
import type { ReaderHost } from './reader-host.js';
import type { ReaderOpen } from './reader-protocol.js';
import { documentParts, droppedLines, picturesOption, readerCache, remotePicturesList, replyValue, reportList, type DocumentRead } from './source-factory.js';
import { rulesFromSettings } from './splitter-plan.js';
import { splitterPreviewSource } from './splitter-source.js';

export const DOCX_CHIPS = { tracked: 'docx-tracked' } as const;
export const DOCX_OPTIONS = { underline: 'underline-italic', comments: 'comments', pictures: 'pictures' } as const;

export function docxSizeRefusal(fileName: string, size: number, maxBytes: number): string | undefined {
  if (size <= maxBytes) return undefined;
  return t`${{ file: fileName }} is too large to import as a Word file (${{ limit: formatCount(Math.round(maxBytes / (1024 * 1024))) }} MB max).`;
}

/** Why the reader stopped, in words. */
export function docxErrorText(error: DocxError): string {
  switch (error.kind) {
    case 'not-docx':
      return t`This is not a Word .docx file. In Word, choose Save As and the .docx format; a .doc file cannot be read.`;
    case 'empty':
      return error.message ?? t`This Word file has no text.`;
    case 'not-xml':
    case 'archive':
      return error.message;
  }
}

/** What the Word and OpenDocument readers share: tracked changes, comments, deleted text and the remote pictures they list. */
export interface TrackedDocumentRead extends DocumentRead {
  readonly changes: { readonly insertions: number; readonly deletions: number };
  readonly deletions: readonly { readonly text: string }[];
  readonly remoteImages: readonly string[];
}

/** The reader options a tracked document is read with: the tracked-changes chip, underline as italics and the comments. */
export interface TrackedReadOptions {
  readonly tracked: TrackedMode;
  readonly underlineAs: 'italic' | 'none';
  readonly comments: boolean;
}

/**
 * A Word or OpenDocument file in the preview: the tracked changes are a chip, underline and comments are options, and a change to
 * any of them re-reads the Worker's cached copy.
 */
export function trackedDocumentSource<T extends TrackedDocumentRead>(input: {
  readonly fileName: string;
  readonly open: ReaderOpen;
  readonly trackedChip: string;
  readonly read: (host: ReaderHost, options: TrackedReadOptions, signal: AbortSignal) => Promise<T>;
  /** The comments option's label for this many comments. */
  readonly commentsLabel: (count: number) => string;
  /** What the file carried and what the import removed, before the remote pictures. */
  readonly report: (read: T, settings: PreviewSettings) => PreviewReportList[];
  /** Whether this reader can keep the tracked changes as suggestions to review in place (#439); Word's can, OpenDocument's cannot. */
  readonly offersReview?: boolean;
  /** What the read for these settings writes after the import, for a reader that keeps something beside the document. */
  readonly reviewEntries?: (read: T | null, asked: ReviewEntriesInput) => readonly ReviewEntryToWrite[];
}): ImportPreviewSource {
  const trackedOf = (settings: PreviewSettings): TrackedMode => {
    const value = settings.chips[input.trackedChip];
    if (value === 'reject' || value === 'keep') return value;
    return value === 'review' && input.offersReview === true ? 'review' : 'accept';
  };
  const optionsOf = (settings: PreviewSettings): TrackedReadOptions => ({
    tracked: trackedOf(settings),
    underlineAs: settings.options[DOCX_OPTIONS.underline] === false ? 'none' : 'italic',
    comments: settings.options[DOCX_OPTIONS.comments] !== false,
  });
  const cache = readerCache({
    fileName: input.fileName,
    open: input.open,
    key: (settings) => {
      const { tracked, underlineAs, comments } = optionsOf(settings);
      return `${tracked}|${underlineAs}|${comments ? 'on' : 'off'}`;
    },
    read: (host, settings, signal) => input.read(host, optionsOf(settings), signal),
  });
  const parts = documentParts(cache, DOCX_OPTIONS.pictures);
  const changes = (): number => (cache.current()?.changes.insertions ?? 0) + (cache.current()?.changes.deletions ?? 0);
  const comments = (): number => cache.current()?.document.comments?.length ?? 0;

  const source = splitterPreviewSource({
    fileName: input.fileName,
    ...parts,
    readerChips: (): PreviewChip[] => changes() === 0 ? [] : [{
      id: input.trackedChip,
      label: t`Tracked changes`,
      value: 'accept',
      options: [
        { value: 'accept', label: t`Accept them` },
        { value: 'reject', label: t`Reject them` },
        { value: 'keep', label: t`Accept, and list what was deleted` },
        ...(input.offersReview === true ? [{ value: 'review', label: t`Keep them as suggestions to review in place` }] : []),
      ],
    }],
    readerOptions: () => [
      { id: DOCX_OPTIONS.underline, label: t`Underline becomes italics`, checked: true, detail: t`Off, underlined text is kept without its underline.` },
      ...(comments() === 0 ? [] : [{ id: DOCX_OPTIONS.comments, label: input.commentsLabel(comments()), checked: true }]),
      ...picturesOption(DOCX_OPTIONS.pictures, parts.pictures()),
    ],
    scanExtra: (): ScanExtra[] => {
      const read = cache.current();
      if (read === null) return [];
      const deleted = t`Deleted text the import keeps in the notes`;
      const links = t`Link targets`;
      return [...read.deletions.map((deletion) => ({ label: deleted, text: deletion.text })), ...read.remoteImages.map((target) => ({ label: links, text: target }))];
    },
    report: () => {
      const read = cache.current();
      return read === null ? [] : [...input.report(read, cache.settings()), ...remotePicturesList(read.remoteImages.length)];
    },
  });
  const after = input.reviewEntries;
  return after === undefined ? source : { ...source, reviewEntries: (asked: ReviewEntriesInput) => after(cache.readFor(asked.settings), asked) };
}

/** What a tracked document carried, counted the same way for Word and OpenDocument up to its comments. */
export function changesCarried(insertions: number, deletions: number): string[] {
  return [
    ...(insertions > 0 ? [plural(insertions, { one: '# insertion was read', other: '# insertions were read' })] : []),
    ...(deletions > 0 ? [plural(deletions, { one: '# deletion was read', other: '# deletions were read' })] : []),
  ];
}

/** The footnotes a tracked document carried. */
export function notesCarried(notes: number): string[] {
  return notes > 0 ? [plural(notes, { one: '# note became a footnote of its scene', other: '# notes became footnotes of their scenes' })] : [];
}

/** A Word file, or a zip of Word files, in the preview. */
export function docxPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return trackedDocumentSource({
    fileName,
    open: { kind: 'open', reader: 'docx', bytes },
    trackedChip: DOCX_CHIPS.tracked,
    read: async (host, options, signal) => replyValue(await host.read({ kind: 'read', reader: 'docx', options }, signal), 'docx', t`It is not a Word import.`, docxErrorText),
    commentsLabel: (comments) => plural(comments, { one: 'Comments become scene notes (#)', other: 'Comments become scene notes (#)' }),
    offersReview: true,
    reviewEntries: (read, asked) =>
      read?.review === undefined
        ? []
        : docxReviewEntries({
            review: read.review,
            rules: rulesFromSettings(asked.settings.chips, asked.overrides),
            pictures: asked.settings.options[DOCX_OPTIONS.pictures] !== false,
            tree: asked.plan.tree,
            commit: asked.commit,
            createdIds: asked.createdIds,
            helpers: asked.helpers,
          }),
    report: (read: DocxImport) => {
      const comments = read.document.comments?.length ?? 0;
      const marks = read.changes.paragraphMarks;
      const reviewChanges = read.review?.changes.length ?? 0;
      const reviewComments = read.review?.comments.length ?? 0;
      const carried = [
        ...changesCarried(read.changes.insertions, read.changes.deletions),
        ...(marks > 0 ? [plural(marks, { one: '# changed paragraph mark was counted; the paragraphs were not merged', other: '# changed paragraph marks were counted; the paragraphs were not merged' })] : []),
        ...notesCarried(read.document.footnotes?.length ?? 0),
        ...(comments > 0 ? [plural(comments, { one: '# comment became a scene note', other: '# comments became scene notes' })] : []),
        // Review mode (#439): what the import does with what the file left pending, in the writer's own words.
        ...(read.review === undefined ? [] : [
          plural(reviewChanges, { one: '# tracked change is kept as a suggestion you can accept or reject in the imported document', other: '# tracked changes are kept as suggestions you can accept or reject in the imported documents' }),
          ...(reviewComments === 0 ? [] : [plural(reviewComments, { one: '# comment is kept on the passage it was written against, and as a scene note', other: '# comments are kept on the passages they were written against, and as scene notes' })]),
        ]),
      ];
      const dropped = read.dropped;
      const smallCaps = dropped.smallCaps;
      const colours = dropped.colours + dropped.highlighting;
      const indents = dropped.indents;
      const emf = dropped.emf;
      const toc = dropped.toc;
      const removed = [
        ...droppedLines(dropped, ['underline']),
        ...(smallCaps > 0 ? [plural(smallCaps, { one: '# small-caps run lost its capitals', other: '# small-caps runs lost their capitals' })] : []),
        ...droppedLines(dropped, ['fonts']),
        ...(colours > 0 ? [plural(colours, { one: '# colour or highlight was not kept', other: '# colours or highlights were not kept' })] : []),
        ...(indents > 0 ? [plural(indents, { one: '# indent was not kept', other: '# indents were not kept' })] : []),
        ...droppedLines(dropped, ['unsafeLinks', 'textBoxes']),
        ...(emf > 0 ? [plural(emf, { one: '# Windows metafile picture (EMF or WMF) was left out', other: '# Windows metafile pictures (EMF or WMF) were left out' })] : []),
        ...droppedLines(dropped, ['svg']),
        ...(toc > 0 ? [plural(toc, { one: '# line of the generated contents was kept out of the chapters', other: '# lines of the generated contents were kept out of the chapters' })] : []),
      ];
      return [...reportList(t`Word`, t`What the file carried`, carried), ...reportList(t`Word`, t`What the import removed`, removed)];
    },
  });
}
