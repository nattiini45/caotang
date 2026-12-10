/**
 * One row per export format ([exporter.md §3](../../../docs/architecture/exporter.md)): the extension its artifact takes, its MIME
 * type, and what kind of file it is. Every per-format list and lookup in the package is derived from this table, so a format is
 * added in one place. `EXPORT_FORMATS` and `MEDIA_FORMATS` stay literal tuples in `types.ts`: their order is public.
 */

import { PDF_MIME } from '@caotang/screenplay';
import { CBZ_MIME } from './comic-raster.js';
import { DOCX_MIME } from './render-docx.js';
import { EPUB_MIME } from './render-epub.js';
import { XLSX_MIME } from './render-xlsx.js';
import { EXPORT_FORMATS, type ExportFormat } from './types.js';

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
}

const MARKDOWN = 'text/markdown;charset=utf-8';
const PLAIN = 'text/plain;charset=utf-8';
const CSV = 'text/csv;charset=utf-8';
const JSON_MIME = 'application/json';
const RSS = 'application/rss+xml';

export const FORMAT_INFO: Readonly<Record<ExportFormat, FormatInfo>> = {
  md: { ext: 'md', mime: MARKDOWN, citations: true },
  txt: { ext: 'txt', mime: PLAIN, citations: true },
  docx: { ext: 'docx', mime: DOCX_MIME, binary: true, citations: true },
  epub: { ext: 'epub', mime: EPUB_MIME, binary: true, citations: true },
  fountain: { ext: 'fountain', mime: PLAIN },
  fdx: { ext: 'fdx', mime: 'application/xml' },
  'ink-json': { ext: 'json', mime: JSON_MIME },
  'dialogue-csv': { ext: 'csv', mime: CSV },
  'shot-list-csv': { ext: 'csv', mime: CSV, images: true },
  promptpack: { ext: 'json', mime: JSON_MIME, images: true },
  'coherence-md': { ext: 'md', mime: MARKDOWN },
  'coherence-json': { ext: 'json', mime: JSON_MIME },
  'dialogue-xlsx': { ext: 'xlsx', mime: XLSX_MIME, binary: true },
  'shot-list-xlsx': { ext: 'xlsx', mime: XLSX_MIME, binary: true, images: true },
  pdf: { ext: 'pdf', mime: PDF_MIME, binary: true },
  'contact-sheet-pdf': { ext: 'pdf', mime: PDF_MIME, binary: true, images: true },
  'comic-pdf': { ext: 'pdf', mime: PDF_MIME, binary: true, images: true },
  'timeline-csv': { ext: 'csv', mime: CSV },
  'timeline-xlsx': { ext: 'xlsx', mime: XLSX_MIME, binary: true },
  'timeline-svg': { ext: 'svg', mime: 'image/svg+xml' },
  'timeline-pdf': { ext: 'pdf', mime: PDF_MIME, binary: true },
  cbz: { ext: 'cbz', mime: CBZ_MIME, binary: true, images: true },
  'comic-epub': { ext: 'epub', mime: EPUB_MIME, binary: true, images: true },
  'vo-script-csv': { ext: 'csv', mime: CSV },
  'vo-script-xlsx': { ext: 'xlsx', mime: XLSX_MIME, binary: true },
  'show-notes': { ext: 'md', mime: MARKDOWN },
  'transcript-md': { ext: 'md', mime: MARKDOWN },
  teleprompter: { ext: 'txt', mime: PLAIN },
  vtt: { ext: 'vtt', mime: 'text/vtt;charset=utf-8' },
  'chapters-json': { ext: 'json', mime: 'application/json+chapters' },
  html: { ext: 'html', mime: 'text/html;charset=utf-8' },
  rss: { ext: 'rss.xml', mime: RSS },
  atom: { ext: 'atom.xml', mime: 'application/atom+xml' },
  'podcast-rss': { ext: 'rss.xml', mime: RSS },
  'prose-pdf': { ext: 'pdf', mime: PDF_MIME, binary: true, citations: true },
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

/** The file name a single-file artifact of `format` takes under the stem `base`. */
export function artifactName(base: string, format: ExportFormat): string {
  return `${base}.${FORMAT_INFO[format].ext}`;
}
