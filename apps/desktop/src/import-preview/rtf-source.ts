/**
 * **Import RTF…** and **Import RTFD…** through the shared preview (import-rtf.md, issues #274 and #390): the RTF reader
 * (`@caotang/import-rtf`) turns the file into blocks, pictures and the text the scan must still read, and the splitter source shows
 * them. Underline as italics and the pictures are the reader's options. Nothing is written until Import, which commits one
 * `binder.importTree`, the pictures included.
 *
 * The reader runs in the preview's `'self'` Worker host (reader-host.ts), under the reader's own size, depth and time limits and the
 * host's hard timeout and the dialog's Cancel. The bytes (or the `.rtfd` package's files) are handed to the Worker once; turning
 * underline off re-reads the Worker's cached copy. An `.rtfd` package arrives as a picked folder, through the shared archive reader's
 * caps (import-rtf.md §4).
 *
 * Loaded on first use by the Import RTF / RTFD actions (ManuscriptImport.tsx), with the reader host and the splitter, so the first
 * load carries neither.
 */
/* lingui-set comment="The RTF import. Interpolated values: file (the file's name), count (pictures), size (megabytes)" */

import { t } from '@lingui/core/macro';
import { RTF_LIMITS, type RtfErrorCode } from '@caotang/import-rtf';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewSettings } from './model.js';
import type { FolderFiles, ReaderOpen } from './reader-protocol.js';
import { documentParts, picturesOption, readerCache, replyValue } from './source-factory.js';
import { splitterPreviewSource } from './splitter-source.js';

export const RTF_OPTIONS = { underline: 'underline-italic', pictures: 'pictures' } as const;

/** The refs the reader gives its pictures: `import:` tokens, as `binder.importTree` takes them (import-preview.md §5). */
export const RTF_ASSET_PREFIX = `import:rtf-image-`;

const RTF_CODES: readonly string[] = ['not-rtf', 'too-large', 'too-deep', 'timeout', 'cancelled'];

/** Why the reader stopped, in words. */
export function rtfErrorText(code: RtfErrorCode): string {
  switch (code) {
    case 'not-rtf':
      return t`It is not an RTF file.`;
    case 'too-large':
      return t`It is larger than an RTF import reads.`;
    case 'too-deep':
      return t`Its groups are nested deeper than an RTF import reads.`;
    case 'timeout':
      return t`Reading it took too long.`;
    case 'cancelled':
      return t`Reading it was cancelled.`;
  }
}

/** A reader or archive refusal in words: the RTF codes have their own wording, an archive refusal keeps the reader's message. */
function readErrorText(error: { readonly code: string; readonly message: string }): string {
  return RTF_CODES.includes(error.code) ? rtfErrorText(error.code as RtfErrorCode) : error.message;
}

/** Why a file of this size is not read at all, before its bytes are loaded; undefined when the reader takes it. */
export function rtfSizeRefusal(fileName: string, size: number): string | undefined {
  if (size <= RTF_LIMITS.maxInputBytes) return undefined;
  return t`${{ file: fileName }} is too large to import as RTF: the import reads files up to ${{ size: formatCount(RTF_LIMITS.maxInputBytes / (1024 * 1024)) }} MB.`;
}

function underlineOf(settings: PreviewSettings): 'italic' | 'none' {
  return settings.options[RTF_OPTIONS.underline] === false ? 'none' : 'italic';
}

/** The RTF file in the preview, read in the Worker. The same source serves a standalone `.rtf` and an `.rtfd` package. */
function makeRtfSource(fileName: string, open: ReaderOpen): ImportPreviewSource {
  const reader = open.reader === 'rtf' ? 'rtf' : 'rtfd';
  const cache = readerCache({
    fileName,
    open,
    key: underlineOf,
    read: async (host, settings, signal) => {
      const reply = await host.read({ kind: 'read', reader, underlineAs: underlineOf(settings), assetPrefix: RTF_ASSET_PREFIX }, signal);
      return replyValue(reply, 'rtf', t`It is not an RTF file.`, readErrorText);
    },
  });
  const parts = documentParts(cache, RTF_OPTIONS.pictures, (ref) => ref.slice('import:'.length));

  return splitterPreviewSource({
    fileName,
    ...parts,
    readerOptions: () => [
      { id: RTF_OPTIONS.underline, label: t`Underline becomes italics`, checked: true, detail: t`Off, underlined text is kept without its underline.` },
      ...picturesOption(RTF_OPTIONS.pictures, parts.pictures()),
    ],
    scanExtra: () => {
      const label = t`Text the import does not keep (hidden text, deleted revisions, field codes, link targets)`;
      return (cache.current()?.scanExtra ?? []).map((part) => ({ label, text: part.text }));
    },
  });
}

/** A standalone `.rtf` file. */
export function rtfPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  return makeRtfSource(fileName, { kind: 'open', reader: 'rtf', bytes });
}

/** An `.rtfd` package the writer picked as a folder: its files' paths, sizes and bytes (read on the main thread, parsed in the Worker). */
export function rtfdPreviewSource(fileName: string, files: FolderFiles): ImportPreviewSource {
  return makeRtfSource(fileName, { kind: 'open', reader: 'rtfd', files });
}
