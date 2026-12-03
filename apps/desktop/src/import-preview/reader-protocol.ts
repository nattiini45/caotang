/**
 * The message contract between the import preview's reader host (reader-host.ts, main thread) and its `'self'` module Worker
 * (reader.worker.ts), issues #283 / #274 / #390. The heavy read — decoding a text file, parsing RTF, unpacking an `.rtfd` package —
 * runs in the Worker; the splitter stays on the main thread, where it re-runs on every rule chip.
 *
 * The input bytes are sent once, on `open`, and cached in the Worker: every `read` re-reads that copy, so toggling an encoding or the
 * underline option never sends the file again. They are cloned, not transferred, so the source keeps its own copy for a remount
 * (React's StrictMode mounts the dialog twice in dev). A read's picture bytes ARE transferred back, so an image-heavy RTF costs the
 * main thread no copy. Results are plain structured-clone data; an error is carried as its code and message, never as an `Error`
 * instance (structured clone drops an error's own `code`).
 */

import type { ParagraphMode, PlainTextRead } from '@caotang/import-read/text';
import type { CaptionsResult } from '@caotang/import-captions';
import type { TableDelimiter, TableParseResult } from '@caotang/import-table';
import type { XlsxResult } from '@caotang/import-xlsx';
import type { PlottrResult } from '@caotang/import-plottr';
import type { InklewriterResult } from '@caotang/import-inklewriter';
import type { HighlandResult } from '@caotang/import-highland';
import type { RtfImport } from '@caotang/import-rtf';
import type { HtmlResult } from '@caotang/import-html';
import type { EpubResult } from '@caotang/import-epub';
import type { Ao3Result } from '@caotang/import-ao3';
import type { DocxOptions, DocxResult } from '@caotang/import-docx';
import type { OdtOptions, OdtResult } from '@caotang/import-odt';
import type { KankaLabels, KankaResult } from '@caotang/import-kanka';
import type { Yw7Result } from '@caotang/import-yw7';
import type { NovelWriterResult } from '@caotang/import-novelwriter';
import type { ScappleResult } from '@caotang/import-scapple';
import type { MarkdownResult } from '@caotang/import-markdown';
import type { NovelCrafterResult } from '@caotang/import-novelcrafter';
import type { TextBundleInspection, TextBundleResult } from '@caotang/import-textbundle';
import type { ObsidianOptions, ObsidianResult } from '@caotang/import-obsidian';
import type { ScrivenerResult } from '@caotang/import-scrivener';
import type { TwineReadResult } from '@caotang/dialogue';
import type { FdxImportedScript, ImportedScript } from '@caotang/screenplay';
import type { DecodableEncoding } from '@caotang/store/encoding';

/** Opens a reader with its input. The bytes (or folder files) are transferred to the Worker and cached there. */
export type ReaderOpen =
  | { readonly kind: 'open'; readonly reader: 'text'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'captions'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'table'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'xlsx'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'plottr'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'rtf'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'rtfd'; readonly files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[] }
  | { readonly kind: 'open'; readonly reader: 'rtfd-zip'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'inklewriter'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'twine'; readonly bytes: Uint8Array; readonly fileName: string }
  | { readonly kind: 'open'; readonly reader: 'html'; readonly bytes: Uint8Array; readonly fileName: string }
  | { readonly kind: 'open'; readonly reader: 'html-zip'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'highland'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'epub'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'ao3'; readonly bytes: Uint8Array; readonly fileName: string }
  | { readonly kind: 'open'; readonly reader: 'kanka'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'docx'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'odt'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'yw7'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'scapple'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'markdown'; readonly bytes: Uint8Array; readonly fileName: string }
  | { readonly kind: 'open'; readonly reader: 'markdown-folder'; readonly files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[] }
  | { readonly kind: 'open'; readonly reader: 'markdown-zip'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'novelwriter'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'novelwriter-folder'; readonly files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[] }
  | { readonly kind: 'open'; readonly reader: 'novelcrafter-folder'; readonly files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[] }
  | {
      readonly kind: 'open';
      readonly reader: 'novelcrafter-zip';
      readonly bytes: Uint8Array;
      /** A manuscript picked beside the zip, since NovelCrafter exports the manuscript and the codex separately (#292). */
      readonly manuscript?: { readonly path: string; readonly bytes: Uint8Array };
    }
  | { readonly kind: 'open'; readonly reader: 'textbundle-folder'; readonly files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[] }
  | { readonly kind: 'open'; readonly reader: 'textbundle-zip'; readonly bytes: Uint8Array; readonly fileName?: string }
  | { readonly kind: 'open'; readonly reader: 'obsidian-folder'; readonly files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[] }
  | { readonly kind: 'open'; readonly reader: 'obsidian-zip'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'scrivener-folder'; readonly files: readonly { readonly path: string; readonly size: number; readonly bytes: Uint8Array }[] }
  | { readonly kind: 'open'; readonly reader: 'scrivener-zip'; readonly bytes: Uint8Array }
  | { readonly kind: 'open'; readonly reader: 'screenplay'; readonly bytes: Uint8Array; readonly format: 'fountain' | 'fdx' };

/** Reads the cached input again with these options. A text read decodes and builds blocks; an RTF read parses. */
export type ReaderRead =
  | { readonly kind: 'read'; readonly reader: 'text'; readonly encoding?: DecodableEncoding; readonly paragraphs?: ParagraphMode | 'auto'; readonly fileName?: string }
  | { readonly kind: 'read'; readonly reader: 'captions'; readonly encoding?: DecodableEncoding }
  | { readonly kind: 'read'; readonly reader: 'table'; readonly encoding?: DecodableEncoding; readonly delimiter?: TableDelimiter }
  | { readonly kind: 'read'; readonly reader: 'xlsx'; readonly sheet?: string }
  | { readonly kind: 'read'; readonly reader: 'plottr' }
  | { readonly kind: 'read'; readonly reader: 'rtf' | 'rtfd'; readonly underlineAs?: 'italic' | 'none'; readonly assetPrefix?: string }
  | { readonly kind: 'read'; readonly reader: 'inklewriter'; readonly fileName?: string }
  | { readonly kind: 'read'; readonly reader: 'twine' }
  | { readonly kind: 'read'; readonly reader: 'html' }
  | { readonly kind: 'read'; readonly reader: 'highland'; readonly fileName?: string }
  | { readonly kind: 'read'; readonly reader: 'epub' }
  | { readonly kind: 'read'; readonly reader: 'ao3' }
  | { readonly kind: 'read'; readonly reader: 'kanka'; readonly labels?: KankaLabels }
  | { readonly kind: 'read'; readonly reader: 'docx'; readonly options?: DocxOptions }
  | { readonly kind: 'read'; readonly reader: 'odt'; readonly options?: OdtOptions }
  | { readonly kind: 'read'; readonly reader: 'yw7' }
  | { readonly kind: 'read'; readonly reader: 'scapple' }
  | { readonly kind: 'read'; readonly reader: 'markdown' }
  | { readonly kind: 'read'; readonly reader: 'novelwriter' }
  | { readonly kind: 'read'; readonly reader: 'novelcrafter' }
  | { readonly kind: 'read'; readonly reader: 'textbundle' }
  | { readonly kind: 'read'; readonly reader: 'textbundle-inspect' }
  | { readonly kind: 'read'; readonly reader: 'obsidian'; readonly options?: ObsidianOptions }
  | { readonly kind: 'read'; readonly reader: 'scrivener'; readonly projectPath?: string }
  | { readonly kind: 'read'; readonly reader: 'screenplay' };

/** A screenplay read: the format's imported script, or the reason the bytes could not be decoded or were too large. */
export type ScreenplayReadResult =
  | { readonly ok: true; readonly format: 'fountain'; readonly script: ImportedScript }
  | { readonly ok: true; readonly format: 'fdx'; readonly script: FdxImportedScript }
  | { readonly ok: false; readonly error: { readonly code: 'too-large' | 'undecoded' | 'empty'; readonly message: string } };

/** An RTF or `.rtfd` read's result, with its error flattened to a code and a message so it survives the clone. */
export type SerializableRtfResult =
  | { readonly ok: true; readonly value: RtfImport }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };

export type ReaderResult =
  | { readonly kind: 'opened' }
  | { readonly kind: 'text'; readonly result: PlainTextRead }
  | { readonly kind: 'captions'; readonly result: CaptionsReadResult }
  | { readonly kind: 'table'; readonly result: TableReadResult }
  | { readonly kind: 'xlsx'; readonly result: XlsxResult }
  | { readonly kind: 'plottr'; readonly result: PlottrResult }
  | { readonly kind: 'rtf'; readonly result: SerializableRtfResult }
  | { readonly kind: 'inklewriter'; readonly result: InklewriterResult }
  | { readonly kind: 'twine'; readonly result: TwineReadResult }
  | { readonly kind: 'html'; readonly result: HtmlResult }
  | { readonly kind: 'highland'; readonly result: HighlandResult }
  | { readonly kind: 'epub'; readonly result: EpubResult }
  | { readonly kind: 'ao3'; readonly result: Ao3Result }
  | { readonly kind: 'kanka'; readonly result: KankaResult }
  | { readonly kind: 'docx'; readonly result: DocxResult }
  | { readonly kind: 'odt'; readonly result: OdtResult }
  | { readonly kind: 'yw7'; readonly result: Yw7Result }
  | { readonly kind: 'scapple'; readonly result: ScappleResult }
  | { readonly kind: 'markdown'; readonly result: MarkdownResult }
  | { readonly kind: 'novelwriter'; readonly result: NovelWriterResult }
  | { readonly kind: 'novelcrafter'; readonly result: NovelCrafterResult }
  | { readonly kind: 'textbundle'; readonly result: TextBundleResult }
  | { readonly kind: 'textbundle-inspect'; readonly result: TextBundleInspection }
  | { readonly kind: 'obsidian'; readonly result: ObsidianResult }
  | { readonly kind: 'scrivener'; readonly result: ScrivenerResult }
  | { readonly kind: 'screenplay'; readonly result: ScreenplayReadResult };

/**
 * A captions read: the decode's own answer and the parse of its text, or the decode's refusal unchanged (the encoding ask, the size
 * and line caps). The cues are plain data, so they survive the clone; the episode body is built on the main thread from them, where
 * the writer's three choices re-run without reading the file again (import-captions.md §4).
 */
export type CaptionsReadResult =
  | { readonly status: 'read'; readonly encoding: DecodableEncoding; readonly guessed: boolean; readonly candidates: Extract<PlainTextRead, { status: 'read' }>['candidates']; readonly parse: CaptionsResult }
  | { readonly status: 'undecoded'; readonly decode: Exclude<PlainTextRead, { status: 'read' }> };

/** A table read: the decode's answer plus the RFC 4180 parse of its text. The mapping stays on the main thread. */
export type TableReadResult =
  | { readonly status: 'read'; readonly encoding: DecodableEncoding; readonly guessed: boolean; readonly candidates: Extract<PlainTextRead, { status: 'read' }>['candidates']; readonly parse: TableParseResult }
  | { readonly status: 'undecoded'; readonly decode: Exclude<PlainTextRead, { status: 'read' }> };

/** The envelope the Worker posts back: the request's id, and its result or a failure message. */
export interface ReaderReply {
  readonly id: number;
  readonly ok: boolean;
  readonly result?: ReaderResult;
  readonly error?: string;
}

/** A buffer a `Uint8Array` owns whole, so it can be transferred without detaching a neighbour's view; null when it must be copied. */
export function dedicatedBuffer(bytes: Uint8Array): ArrayBuffer | null {
  const buffer = bytes.buffer;
  return buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength ? buffer : null;
}

/**
 * The transfer list for a read's reply: every picture buffer it owns whole, so the bytes move to the main thread without a copy.
 * A buffer is listed once even when several attachments share it (the same picture placed twice in an `.rtfd` package): a duplicate
 * in the transfer list makes `postMessage` throw, and the cloned views keep sharing the one transferred buffer (#597 F1).
 */
export function resultTransferList(result: ReaderResult): Transferable[] {
  let pictures: Iterable<Uint8Array>;
  if (result.kind === 'rtf' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'highland' && result.result.ok) pictures = result.result.value.assets.map((asset) => asset.bytes);
  else if (result.kind === 'html' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'epub' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'ao3' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'docx' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'kanka' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'markdown' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'novelcrafter' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'textbundle' && result.result.ok) pictures = result.result.value.assetData.values();
  else if (result.kind === 'obsidian' && result.result.ok) pictures = result.result.value.assetData.values();
  else return [];
  const seen = new Set<ArrayBuffer>();
  const buffers: Transferable[] = [];
  for (const bytes of pictures) {
    const buffer = dedicatedBuffer(bytes);
    if (buffer !== null && !seen.has(buffer)) {
      seen.add(buffer);
      buffers.push(buffer);
    }
  }
  return buffers;
}
