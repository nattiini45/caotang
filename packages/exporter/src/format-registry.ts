/**
 * One row per export format ([exporter.md §3](../../../docs/architecture/exporter.md)): the extension its artifact takes, its MIME
 * type, and what kind of file it is. Every per-format list and lookup in the package is derived from this table, so a format is
 * added in one place. `EXPORT_FORMATS` and `MEDIA_FORMATS` stay literal tuples in `types.ts`: their order is public.
 */

import { EXPORT_FORMATS, isExportFormat, type ExportFormat } from './types.js';

/**
 * The MIME types the binary renderers write. They are spelled here, not imported from the renderer modules: the refusals
 * (`errors.ts`) read this table at first load, and a static import of a renderer would pull its lazy chunk in with it. Each
 * renderer re-exports its own constant from this module, so the value still has one home.
 */
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const EPUB_MIME = 'application/epub+zip';
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const CBZ_MIME = 'application/vnd.comicbook+zip';
/** The screenplay PDF's MIME type is the one `@caotang/screenplay` writes (`PDF_MIME`), which cannot be imported here without its lazy renderer. */
const PDF_MIME = 'application/pdf';

export interface FormatInfo {
  /** The extension a single-file artifact takes. A prompt pack's canonical artifact is its JSON. */
  readonly ext: string;
  readonly mime: string;
  /** A binary container, which `ArtifactFs` (string-only) cannot hold. Every other format is text and has a Proof (exporter.md §7 E5). */
  readonly binary?: true;
  /** The format names the project's stored images, so a compile lists them (storyboard.md §2.1). */
  readonly images?: true;
  /** The format renders the bodies' `[@key]` citations (csl.md §14). */
  readonly citations?: true;
  /** What a refusal calls the format: the Compile dialog's label, lowercased for a sentence. Absent is the format's id. */
  readonly named?: string;
}

/** The MIME types more than one format, or one file of a compile, carries. */
export const MIME = {
  markdown: 'text/markdown;charset=utf-8',
  plain: 'text/plain;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
  json: 'application/json',
  rss: 'application/rss+xml',
} as const;

export const FORMAT_INFO: Readonly<Record<ExportFormat, FormatInfo>> = {
  md: { ext: 'md', mime: MIME.markdown, citations: true },
  txt: { ext: 'txt', mime: MIME.plain, citations: true },
  docx: { ext: 'docx', mime: DOCX_MIME, binary: true, citations: true },
  epub: { ext: 'epub', mime: EPUB_MIME, binary: true, citations: true },
  fountain: { ext: 'fountain', mime: MIME.plain, named: 'the Fountain script' },
  fdx: { ext: 'fdx', mime: 'application/xml', named: 'the Final Draft file' },
  'ink-json': { ext: 'json', mime: MIME.json, named: 'the Ink story' },
  'dialogue-csv': { ext: 'csv', mime: MIME.csv, named: 'the dialogue table' },
  'shot-list-csv': { ext: 'csv', mime: MIME.csv, images: true, named: 'the shot list' },
  promptpack: { ext: 'json', mime: MIME.json, images: true, named: 'the prompt pack' },
  'coherence-md': { ext: 'md', mime: MIME.markdown },
  'coherence-json': { ext: 'json', mime: MIME.json },
  'dialogue-xlsx': { ext: 'xlsx', mime: XLSX_MIME, binary: true, named: 'the dialogue table' },
  'shot-list-xlsx': { ext: 'xlsx', mime: XLSX_MIME, binary: true, images: true, named: 'the shot list' },
  pdf: { ext: 'pdf', mime: PDF_MIME, binary: true },
  'contact-sheet-pdf': { ext: 'pdf', mime: PDF_MIME, binary: true, images: true, named: 'the contact sheet' },
  'comic-pdf': { ext: 'pdf', mime: PDF_MIME, binary: true, images: true, named: 'the comic PDF' },
  'timeline-csv': { ext: 'csv', mime: MIME.csv, named: 'the timeline table' },
  'timeline-xlsx': { ext: 'xlsx', mime: XLSX_MIME, binary: true, named: 'the timeline table' },
  'timeline-svg': { ext: 'svg', mime: 'image/svg+xml', named: 'the timeline SVG' },
  'timeline-pdf': { ext: 'pdf', mime: PDF_MIME, binary: true, named: 'the timeline PDF' },
  cbz: { ext: 'cbz', mime: CBZ_MIME, binary: true, images: true, named: 'the comic CBZ' },
  'comic-epub': { ext: 'epub', mime: EPUB_MIME, binary: true, images: true, named: 'the comic EPUB' },
  'vo-script-csv': { ext: 'csv', mime: MIME.csv, named: 'the VO script' },
  'vo-script-xlsx': { ext: 'xlsx', mime: XLSX_MIME, binary: true, named: 'the VO script' },
  'show-notes': { ext: 'md', mime: MIME.markdown, named: 'the show notes' },
  'transcript-md': { ext: 'md', mime: MIME.markdown, named: 'the transcript' },
  teleprompter: { ext: 'txt', mime: MIME.plain, named: 'the teleprompter' },
  vtt: { ext: 'vtt', mime: 'text/vtt;charset=utf-8', named: 'the captions' },
  'chapters-json': { ext: 'json', mime: 'application/json+chapters', named: 'the chapters document' },
  html: { ext: 'html', mime: 'text/html;charset=utf-8', named: 'the HTML article' },
  rss: { ext: 'rss.xml', mime: MIME.rss, named: 'the RSS feed' },
  atom: { ext: 'atom.xml', mime: 'application/atom+xml', named: 'the Atom feed' },
  'podcast-rss': { ext: 'rss.xml', mime: MIME.rss, named: 'the podcast feed' },
  'prose-pdf': { ext: 'pdf', mime: PDF_MIME, binary: true, citations: true, named: 'the prose PDF' },
};

/** The formats whose row has `flag`, in `EXPORT_FORMATS` order. */
function formatsWith(flag: 'binary' | 'images' | 'citations', present = true): readonly ExportFormat[] {
  return EXPORT_FORMATS.filter((format) => (FORMAT_INFO[format][flag] === true) === present);
}

/**
 * The MIME type each format's artifact carries. A UI offering a format reads its type from here, rather than keeping a table of
 * its own that can fall behind `EXPORT_FORMATS`.
 */
export const EXPORT_MIME: Readonly<Record<ExportFormat, string>> = Object.fromEntries(
  EXPORT_FORMATS.map((format) => [format, FORMAT_INFO[format].mime]),
) as Record<ExportFormat, string>;

/** Formats whose artifact is a binary container. The SVG is text, so it is not here. */
export const BINARY_FORMATS: readonly ExportFormat[] = formatsWith('binary');

/**
 * The formats whose Proof is the file itself, shown as text: every format that is not binary (exporter.md §7 E5). A test holds this
 * list and `BINARY_FORMATS` to cover `EXPORT_FORMATS` between them.
 */
export const TEXT_PROOF_FORMATS: readonly ExportFormat[] = formatsWith('binary', false);

export function isBinaryFormat(format: ExportFormat): boolean {
  return BINARY_FORMATS.includes(format);
}

export function hasTextProof(format: ExportFormat): boolean {
  return TEXT_PROOF_FORMATS.includes(format);
}

/** Whether a format names the project's stored images: the shot list, the prompt pack, the contact sheet and the comic formats. */
export function readsImages(format: ExportFormat): boolean {
  return FORMAT_INFO[format].images === true;
}

/** What a refusal calls `format`: its row's name, else its id. */
export function formatName(format: string): string {
  return (isExportFormat(format) ? FORMAT_INFO[format].named : undefined) ?? format;
}

/** The file name a single-file artifact of `format` takes under the stem `base`. */
export function artifactName(base: string, format: ExportFormat): string {
  return `${base}.${FORMAT_INFO[format].ext}`;
}
