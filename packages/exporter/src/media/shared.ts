/**
 * What every media-track format shares ([media-track.md §1](../../../../docs/architecture/media-track.md)): the request the exporter
 * builds, the files and counts a format hands back, and the selection, picture and file helpers the formats call.
 */

import type { PdfFontLoaders, ScriptFont, SceneNumberPlacement } from '@caotang/screenplay';
import type { ProcessPicture } from '@caotang/pictures';
import type { ComicLetteringFontLoader, FontLoader } from '@caotang/pdf-fonts';
import { nodeById, type ProjectState, type TreeNode } from '@caotang/store';
import { walkBinder, type PageSize } from '@caotang/storyboard';
import type { AssetRecord } from '@caotang/video-prompt-pack';

import type { CoherenceReportWords } from '../coherence-report.js';
import type { ComicRasterizer } from '../comic-raster.js';
import type { RenderedContents } from '../emit.js';
import type { FlattenResult } from '../flatten.js';
import { EXPORT_MIME } from '../format-registry.js';
import type { IndicFontLoaders } from '../indic-font.js';
import type { PictureTranscoder } from '../render-contact-sheet.js';
import { XLSX_MIME, renderXlsx, type XlsxSheet } from '../render-xlsx.js';
import { suffixName } from '../template.js';
import type { MediaFormat } from '../types.js';

/** What one media compile is asked for. The exporter builds it from the request and the project. */
export interface MediaRequest {
  readonly state: ProjectState;
  readonly format: MediaFormat;
  /** The selection's root ids: `manuscript` for the whole book, or the nodes a part names. */
  readonly includeRootIds: readonly string[];
  /** The project's title: the title page's, and the file name's when nothing else names the file. */
  readonly title: string;
  readonly author: string;
  /** `YYYY-MM-DD`, the date a title page shows. */
  readonly date: string;
  /** Whether the title page is on, from the recipe or the template. Only the screenplay formats print one. */
  readonly titlePage: boolean;
  /** The screenplay PDF's scene numbers (screenplay.md §5.3). Absent is off. Only `pdf` reads it. */
  readonly sceneNumbers?: SceneNumberPlacement;
  /** `(MORE)` and `(CONT'D)` across a page break in the screenplay PDF. Absent is on. Only `pdf` reads it. */
  readonly continued?: boolean;
  /** The stem a single-file artifact is named by: the recipe's name, or the output title. */
  readonly base: string;
  /** The vendor template a `promptpack` is written for. Every other format ignores it. */
  readonly vendor?: string;
  /**
   * The subtitle-style character limit the dialogue table's `charLimit` column carries (dialogue-narrative.md §4). Absent or
   * null leaves the column empty, which is unconstrained. Only the dialogue table (`dialogue-csv`, `dialogue-xlsx`) reads it.
   */
  readonly charLimit?: number | null;
  /** The teleprompter's wrap width in characters (av-script.md §5). Absent or null is the compile's default. Only `teleprompter` reads it. */
  readonly teleprompterWidth?: number | null;
  /** Stored assets by id, with their file names (storyboard.md §2.1). The exporter reads these synchronously. */
  readonly assets: ReadonlyMap<string, AssetRecord>;
  /**
   * Reads one file of the project's `assets/` store by its path (`assets/<fileName>`), or gives `null` when the store does not hold
   * it. Only the contact sheet reads picture bytes, and it reads them when its file renders, after the plan. Without it, every
   * picture on the sheet shows its caption, and the log says so.
   */
  readonly readAsset?: (path: string) => Promise<Uint8Array | null>;
  /** Whether the timeline PDF draws each scene's pictures as thumbnails (timeline.md §9.1). Absent is off. Only `timeline-pdf` reads it. */
  readonly timelinePictures?: boolean;
  /** The host's picture converter, which shrinks a picture to its thumbnail. Only `timeline-pdf` reads it, and only when it draws thumbnails. */
  readonly processPicture?: ProcessPicture;
  /** Whether the comic PDF carries its bleed (comics.md §5). Absent is on. Only `comic-pdf` reads it. */
  readonly bleed?: boolean;
  /** Whether the comic PDF draws crop marks outside the bleed (comics.md §5). Absent is off. Only `comic-pdf` reads it. */
  readonly cropMarks?: boolean;
  /** The comic's reading direction when the compile overrides the book's own setting (comics.md §5). `comic-pdf`, `cbz` and `comic-epub` read it. */
  readonly readingDirection?: 'ltr' | 'rtl';
  /**
   * Draws a comic page to a JPEG on a canvas (comics.md §5, D12). Only the app has one. `cbz` and `comic-epub` read it, and a request without it is
   * refused before anything is made: the command line, the SDK and the MCP server never gain a rasterizer.
   */
  readonly rasterizeComic?: ComicRasterizer;
  /** The signal a run of the page raster is cancelled by, read when the file renders. Absent is never cancelled. */
  readonly comicRasterSignal?: () => AbortSignal | undefined;
  /** The project's persistent identifier, as stored (epub-metadata.md). `comic-epub` reads it, and a request without one is refused as an EPUB is. */
  readonly identifier?: string;
  /** Reads Comic Neue and Bangers (`@caotang/font-comic-lettering`). Only `comic-pdf` reads it, and only when a balloon has text. */
  readonly loadComicFont?: ComicLetteringFontLoader;
  /** The paper, A4 or US Letter (screenplay.md §5.2–5.3, storyboard.md §6). Absent is each format’s own default. The screenplay PDF and FDX, prose PDF, contact sheet and timeline formats read it. */
  readonly pageSize?: PageSize;
  /** The screenplay PDF's Latin face (screenplay.md §5.3). Absent is Courier Prime. Only `pdf` reads it. */
  readonly scriptFont?: ScriptFont;
  /** The contact sheet, and the comic PDF, print blank numbered frames to draw on, not the pictures (storyboard.md §6, comics.md §5). Absent is off. Only `contact-sheet-pdf` and `comic-pdf` read it. */
  readonly paperFrames?: boolean;
  /**
   * Colour emoji (screenplay.md §5.3, storyboard.md §6): emoji print as Noto Color Emoji's vector pictures. Absent is each format's default:
   * off for the screenplay PDF (`pdf`), on for the contact sheet (`contact-sheet-pdf`); an explicit value always wins. Only those two read it.
   */
  readonly colourEmoji?: boolean;
  /** The moment the compile ran, in ms. The contact sheet's PDF dates are set from it. Absent is now. */
  readonly at?: number;
  /** Reads the fallback font for text outside Latin script (`@caotang/font-noto-cjk`). The screenplay PDF and the contact sheet read it, and only when the file holds such text. */
  readonly loadFallbackFont?: FontLoader;
  /** Reads the Bold of the fallback font (`@caotang/font-noto-cjk`). The contact sheet reads it, and only when a bold place (the title, the page label, a number chip) holds text the CJK font sets; the screenplay PDF draws no bold. */
  readonly loadBoldFallbackFont?: FontLoader;
  /** Reads the emoji font (`@caotang/font-noto-emoji`). The screenplay PDF and the contact sheet read it, and only when the file holds an emoji. */
  readonly loadEmojiFont?: FontLoader;
  /** Reads the colour emoji file (`@caotang/font-noto-color-emoji`). The screenplay PDF and the contact sheet read it, and only with Colour emoji on and an emoji the file has in the document. */
  readonly loadColourEmoji?: FontLoader;
  /** Reads Noto Sans Arabic (`@caotang/font-noto-arabic`). The screenplay PDF and the contact sheet read it, and only when the file holds Arabic-script text. */
  readonly loadArabicFont?: FontLoader;
  /** Reads Noto Sans Hebrew (`@caotang/font-noto-hebrew`). The screenplay PDF and the contact sheet read it, and only when the file holds Hebrew text. */
  readonly loadHebrewFont?: FontLoader;
  /** The Indic fonts (`@caotang/font-noto-*`), by script. The screenplay PDF, the contact sheet, the comic PDF and the timeline PDF read each, and only when the file holds its script's text. */
  readonly loadIndicFonts?: IndicFontLoaders;
  /** Decodes a WebP picture to PNG (`@jsquash/webp` in Node, a canvas in the app). Only the contact sheet reads it. Without it, a WebP picture shows its card's caption. */
  readonly transcodePicture?: PictureTranscoder;
  /** The project's language (a BCP 47 tag), when it has one. In a right-to-left language the screenplay PDF lays out a paragraph with no strong character right to left. */
  readonly language?: string;
  /** The coherence report's words in the interface language. Absent is English. Only the Markdown coherence report reads it. */
  readonly reportWords?: CoherenceReportWords;
}

/**
 * One file the compile writes. `name` has no folder; the emitter places it in `exports/`. A text file carries its text. A
 * binary file (the screenplay PDF, a spreadsheet, the contact sheet's PDF) carries `bytes`, which renders it in the queue,
 * after the plan has accepted the compile. A render may hand back compile-log notes with its contents (the contact sheet does).
 */
export type MediaFile =
  | { readonly name: string; readonly mimeType: string; readonly text: string; readonly bytes?: never }
  | { readonly name: string; readonly mimeType: string; readonly text?: never; readonly bytes: () => Promise<RenderedContents> };

/** What a media compile produced, and the counts and notes its log row carries. */
export interface MediaOutput {
  readonly files: readonly MediaFile[];
  readonly blockCount: number;
  readonly chapterCount: number;
  readonly sceneCount: number;
  readonly wordCount: number;
  readonly skippedDocs: readonly string[];
  readonly notes: readonly string[];
}

/** The counts of a log row. One left out is zero, or no skipped document. */
export interface MediaCounts {
  readonly blocks: number;
  readonly chapters?: number;
  readonly scenes?: number;
  readonly words?: number;
  readonly skipped?: readonly string[];
}

/** A media compile's output: its files, its notes and its log row's counts. */
export function mediaOutput(files: readonly MediaFile[], notes: readonly string[], counts: MediaCounts): MediaOutput {
  return {
    files,
    blockCount: counts.blocks,
    chapterCount: counts.chapters ?? 0,
    sceneCount: counts.scenes ?? 0,
    wordCount: counts.words ?? 0,
    skippedDocs: counts.skipped ?? [],
    notes,
  };
}

/** A flatten's counts, as a log row carries them. */
export function flatCounts(flat: FlattenResult): MediaCounts {
  return { blocks: flat.blocks.length, chapters: flat.chapterCount, scenes: flat.sceneCount, words: flat.wordCount, skipped: flat.skippedDocs };
}

/** The named keys of `source` that are set, so an option left out stays left out rather than becoming an explicit `undefined`. */
export function definedOf<T extends object, K extends keyof T>(source: T, keys: readonly K[]): { [P in K]?: Exclude<T[P], undefined> } {
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]])) as { [P in K]?: Exclude<T[P], undefined> };
}

/** The font loaders a request or the exporter holds, as the screenplay PDF engine names them. */
export function pdfFontLoaders(
  source: Pick<MediaRequest, 'loadFallbackFont' | 'loadEmojiFont' | 'loadColourEmoji' | 'loadArabicFont' | 'loadHebrewFont' | 'loadIndicFonts'>,
): PdfFontLoaders {
  const named = {
    cjk: source.loadFallbackFont,
    emoji: source.loadEmojiFont,
    colourEmoji: source.loadColourEmoji,
    arabic: source.loadArabicFont,
    hebrew: source.loadHebrewFont,
    indic: source.loadIndicFonts,
  };
  return definedOf(named, ['cjk', 'emoji', 'colourEmoji', 'arabic', 'hebrew', 'indic']);
}

/** The nodes a selection covers, in binder order: the named nodes and everything under them. */
export function selectedNodes(state: ProjectState, includeRootIds: readonly string[]): TreeNode[] {
  return walkBinder(state, includeRootIds)
    .filter((entry) => entry.selected)
    .map((entry) => entry.node);
}

export function titleOf(state: ProjectState, docId: string): string {
  return nodeById(state, docId)?.title ?? '(a document that is no longer in the project)';
}

/** Reads a stored picture's bytes by asset id: `null` when the compile has no asset store or the asset has no file. */
export function pictureReader(request: MediaRequest): (assetId: string) => Promise<Uint8Array | null> {
  return async (assetId) => {
    const record = request.assets.get(assetId);
    if (request.readAsset === undefined || record === undefined) return null;
    return request.readAsset(`assets/${record.fileName}`);
  };
}

/** Gives every file a name no other file in the compile has: a second `Scene.ink.json` becomes `Scene-2.ink.json`. */
export function withDistinctNames(files: readonly MediaFile[]): MediaFile[] {
  const taken = new Set<string>();
  return files.map((file) => {
    let name = file.name;
    for (let n = 2; taken.has(name); n += 1) name = suffixName(file.name, n);
    taken.add(name);
    return { ...file, name };
  });
}

/** A text file of the request's format, typed by the format's registry row. */
export function textFile(request: MediaRequest, name: string, text: string): MediaFile {
  return { name, mimeType: EXPORT_MIME[request.format], text };
}

/** A binary file of the request's format, typed by its registry row and rendered when the emitter's queue reaches it. */
export function bytesFile(request: MediaRequest, name: string, bytes: () => Promise<RenderedContents>): MediaFile {
  return { name, mimeType: EXPORT_MIME[request.format], bytes };
}

/** A spreadsheet file, rendered when the emitter's queue reaches it. */
export function xlsxFile(name: string, sheet: XlsxSheet): MediaFile {
  return { name, mimeType: XLSX_MIME, bytes: () => renderXlsx(sheet) };
}
