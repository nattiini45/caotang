/**
 * **Import OpenDocument…** through the shared preview (import-odt.md, issue #298): the ODF reader (`@caotang/import-odt`) turns an
 * `.odt` package or a flat `.fodt` into blocks, pictures and the text the scan must still read, and the splitter source shows them.
 * Tracked changes are a chip (accept, reject, keep), as for Word; underline as italics, annotations and the pictures are options.
 * Nothing is written until Import, which commits one `binder.importTree`, the pictures included.
 */
/* lingui-set comment="The OpenDocument import. Interpolated values: file (the file's name), count (pictures, changes, notes), size (megabytes)" */

import { plural, t } from '@lingui/core/macro';
import type { OdtError, OdtImport } from '@caotang/import-odt';

import { formatCount } from '../i18n/locale.js';
import { changesCarried, notesCarried, trackedDocumentSource } from './docx-source.js';
import type { ImportPreviewSource, PreviewSettings } from './model.js';
import { droppedLines, replyValue, reportList } from './source-factory.js';

export const ODT_CHIPS = { tracked: 'odt-tracked' } as const;
export const ODT_OPTIONS = { underline: 'underline-italic', comments: 'comments', pictures: 'pictures' } as const;

/** Why a file of this size is not read at all, before its bytes are loaded; undefined when the reader takes it. */
export function odtSizeRefusal(fileName: string, size: number, maxBytes: number): string | undefined {
  if (size <= maxBytes) return undefined;
  return t`${{ file: fileName }} is too large to import as an OpenDocument file (${{ limit: formatCount(Math.round(maxBytes / (1024 * 1024))) }} MB max).`;
}

/** Why the reader stopped, in words. */
export function odtErrorText(error: OdtError): string {
  switch (error.kind) {
    case 'not-odt':
      return t`This is not an OpenDocument text file. In LibreOffice, choose Save As and the .odt format.`;
    case 'empty':
      return t`This OpenDocument file has no text.`;
    case 'not-xml':
    case 'archive':
      return error.message;
  }
}

function odtReport(read: OdtImport, settings: PreviewSettings) {
  const comments = read.document.comments?.length ?? 0;
  const carried = [
    ...changesCarried(read.changes.insertions, read.changes.deletions),
    ...notesCarried(read.document.footnotes?.length ?? 0),
    ...(comments > 0 ? [plural(comments, { one: '# annotation became a scene note', other: '# annotations became scene notes' })] : []),
  ];
  const underline = read.dropped.underline;
  const coloursIndents = read.dropped.colours + read.dropped.indents;
  const other = read.dropped.otherPictures;
  const removed = [
    ...(underline > 0 && settings.options[ODT_OPTIONS.underline] === false
      ? [plural(underline, { one: '# underlined run was kept without its underline', other: '# underlined runs were kept without their underline' })]
      : droppedLines(read.dropped, ['underline'])),
    ...droppedLines(read.dropped, ['fonts']),
    ...(coloursIndents > 0 ? [plural(coloursIndents, { one: '# colour, highlight or indent was not kept', other: '# colours, highlights or indents were not kept' })] : []),
    ...droppedLines(read.dropped, ['unsafeLinks', 'textBoxes', 'svg']),
    ...(other > 0 ? [plural(other, { one: '# picture in a format Caotang does not keep was left out', other: '# pictures in formats Caotang does not keep were left out' })] : []),
  ];
  return [...reportList(t`OpenDocument`, t`What the file carried`, carried), ...reportList(t`OpenDocument`, t`What the import removed`, removed)];
}

/** An OpenDocument text file in the preview, read in the Worker. */
export function odtPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return trackedDocumentSource({
    fileName,
    open: { kind: 'open', reader: 'odt', bytes },
    trackedChip: ODT_CHIPS.tracked,
    // OpenDocument cannot keep a review beside the document, so its reader has no `review` mode: the chip never offers the choice
    // (`offersReview` is left out), and the mode is narrowed to the three the reader knows.
    read: async (host, options, signal) =>
      replyValue(
        await host.read({ kind: 'read', reader: 'odt', options: { ...options, tracked: options.tracked === 'review' ? 'accept' : options.tracked } }, signal),
        'odt',
        t`It is not an OpenDocument import.`,
        odtErrorText,
      ),
    commentsLabel: (comments) => plural(comments, { one: 'Annotations become scene notes (#)', other: 'Annotations become scene notes (#)' }),
    report: odtReport,
  });
}
