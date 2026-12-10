/**
 * The RTF reader (issue #274): RTF bytes → the import block list (`ImportDocument`) and everything it could not keep.
 *
 * Scrivener stores every text as `content.rtf` (Apple's TextKit "Cocoa" RTF on a Mac, its own writer on Windows), and TextEdit, Word,
 * Bear, Ulysses and Scrivener's Compile write `.rtf` too. No JavaScript RTF library fits the app's rules (rtf.js is 2.1 MB and needs
 * the DOM; the others are Node streams), so this is an own single-pass reader with no dependencies and no DOM: it runs on the main
 * thread, in a `'self'` Worker and in Node. Behaviour was checked against `banisterious/obsidian-draft-bench`'s MIT converter and
 * the RTF 1.9.1 specification; no code is copied.
 *
 * What it keeps and how (each drop or approximation is counted in `losses`; nothing is dropped silently):
 * - Paragraphs, `\line` as a hard break, `\b` `\i` `\strike` as Markdown, underline as italics (counted; the schema has no underline).
 * - `\ucN` honoured per group (Cocoa writes `\uc0`), `\uN` with negative N, surrogate pairs from two `\u`, and 8-bit text through
 *   `\ansicpg`, `\mac` and each font's `\fcharset`/`\cpg`, decoded with the host's `TextDecoder` (GBK, Shift-JIS, Big5, macintosh…).
 * - Structure as signals for the splitter: `\qc` and friends → `align`, `\sN` + stylesheet → `styleName`, `\outlinelevel` (on the
 *   paragraph or its style) → `outlineLevel`, all bold, all caps, relative font size, `\page` and `\sect` → page breaks, `\pagebb`.
 * - Lists (`\ls`/`\ilvl` with the list table's number format, or the visible `\listtext`) → Markdown list items.
 * - `\footnote` → an inline `[^n]` reference and a footnote (decision 3); `{\*\annotation}` → a comment.
 * - `\pict` PNG and JPEG → assets; EMF, WMF, PICT and bitmaps are skipped and named. `\NeXTGraphic` attachments of an `.rtfd`
 *   package are resolved through `options.attachment`.
 * - Tables → one block per row, cells joined by " | ", counted.
 * - HYPERLINK fields → Markdown links when the target is safe (the paste rule); other targets keep their text and are listed in
 *   `links` (Scrivener's `scrivcmt://` among them, for the Scrivener pass, #277); other fields keep their shown text, counted.
 * - Hidden text (`\v`) and deleted revisions are dropped, counted, and handed to the injection scan in `scanExtra`.
 * - Fonts, colours, highlights, sizes beyond the signal, super- and subscript: dropped and counted.
 *
 * Scrivener's inline annotations and footnotes are escaped text in the file (`{\Scrv_annot …}`), not control words, so they come out
 * as literal text here; the Scrivener post-pass (#277) removes them from the blocks' `text` and `md`.
 *
 * Hardening: input size, group depth, image size and count are capped; control words and numbers are bounded (the idea of
 * rtf-stream-parser's `maxTokenSize`); a deadline and a cancel flag are checked as it reads. Malformed input (a missing `}`, a stray
 * `}`, text after the end) is read as far as it goes and reported, never thrown.
 */

import type { ImportDocument } from './model.js';
import { Reader, RtfReadError, isSpace } from './reader.js';

export { RtfReadError };

export interface RtfLimits {
  /** The largest input accepted, in bytes. */
  readonly maxInputBytes: number;
  /** The deepest group nesting accepted. */
  readonly maxDepth: number;
  /** The largest single picture kept; a larger one is skipped and named. */
  readonly maxImageBytes: number;
  /** The most pictures kept from one file. */
  readonly maxImages: number;
  /** How long one file may take to read, in milliseconds. */
  readonly timeoutMs: number;
}

const MB = 1024 * 1024;

export const RTF_LIMITS: RtfLimits = Object.freeze({
  maxInputBytes: 256 * MB,
  maxDepth: 1024,
  maxImageBytes: 64 * MB,
  maxImages: 5000,
  timeoutMs: 60_000,
});

export interface RtfReadOptions {
  readonly limits?: Partial<RtfLimits>;
  /** Underline becomes italics (the default, counted) or is dropped (counted). */
  readonly underlineAs?: 'italic' | 'none';
  /** Prefix for asset refs (`rtf-image-1.png`); a Scrivener reader passes one per document so refs stay unique across a project. */
  readonly assetPrefix?: string;
  /**
   * The bytes of an attachment an `.rtfd` package names in a `\NeXTGraphic` group, by file name; `'too-large'` when the package
   * declares it larger than `maxImageBytes` (so it was never read), undefined when the package does not hold it.
   */
  readonly attachment?: (name: string) => Uint8Array | 'too-large' | undefined;
  /** Checked as the file is read; when it reports aborted, the read stops with `cancelled`. An `AbortSignal` fits. */
  readonly signal?: { readonly aborted: boolean };
  /** The clock for the deadline; tests pass their own. */
  readonly now?: () => number;
}

export type RtfErrorCode = 'not-rtf' | 'too-large' | 'too-deep' | 'timeout' | 'cancelled';

/** A link field whose target this reader did not turn into a Markdown link, kept for a later pass and for the scan. */
export interface RtfLink {
  readonly blockIndex: number;
  readonly target: string;
  /** The link's shown text, which stays in the block. */
  readonly text: string;
  /** UTF-16 offset of the shown text inside its block's plain text. */
  readonly plainOffset: number;
}

export interface RtfImport {
  readonly document: ImportDocument;
  /** The bytes of each asset in `document.assets`, by ref. */
  readonly assetData: ReadonlyMap<string, Uint8Array>;
  /**
   * Text the reader did not put in a block, footnote or comment, which the injection scan (`scanImport`) must still read: hidden
   * text, deleted revisions, field instructions and link targets.
   */
  readonly scanExtra: readonly { readonly where: string; readonly text: string }[];
  /** Link fields left as their text: unsafe targets, internal bookmarks and Scrivener's `scrivcmt://` links. */
  readonly links: readonly RtfLink[];
  /** The document's code page as its header names it (1252 when it names none). */
  readonly codePage: number;
}

export type RtfReadResult = { readonly ok: true; readonly value: RtfImport } | { readonly ok: false; readonly error: RtfReadError };

/** Reads RTF bytes (or a string of byte values, as a file read as Latin-1 gives) into the block list and its losses. */
export function readRtf(input: Uint8Array | string, options: RtfReadOptions = {}): RtfReadResult {
  const limits = rtfLimitsOf(options.limits);
  const bytes = typeof input === 'string' ? latin1Bytes(input) : input;
  if (bytes.length > limits.maxInputBytes) {
    return fail('too-large', `The file is ${bytes.length} bytes; the largest RTF file this import reads is ${limits.maxInputBytes} bytes.`);
  }
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  while (start < bytes.length && isSpace(bytes[start] as number)) start += 1;
  if (!startsWith(bytes, start, '{\\rtf')) return fail('not-rtf', 'The file does not start with {\\rtf, so it is not an RTF file.');
  try {
    return { ok: true, value: new Reader(bytes, start, limits, options).read() };
  } catch (error) {
    if (error instanceof RtfReadError) return { ok: false, error };
    throw error;
  }
}

function fail(code: RtfErrorCode, message: string): RtfReadResult {
  return { ok: false, error: new RtfReadError(code, message) };
}

/** The limits a read runs under: `RTF_LIMITS` with each valid override applied. */
export function rtfLimitsOf(overrides: Partial<RtfLimits> | undefined): RtfLimits {
  const out: Record<string, number> = { ...RTF_LIMITS };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[key] = value;
  }
  return out as unknown as RtfLimits;
}

function latin1Bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let k = 0; k < text.length; k += 1) out[k] = text.charCodeAt(k) & 0xff;
  return out;
}

function startsWith(bytes: Uint8Array, at: number, text: string): boolean {
  for (let k = 0; k < text.length; k += 1) if (bytes[at + k] !== text.charCodeAt(k)) return false;
  return true;
}
