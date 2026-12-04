/**
 * The media-track compile recipes — [media-track.md §1, the one-source compile](../../../docs/architecture/media-track.md), with
 * [screenplay.md §5](../../../docs/architecture/screenplay.md), [dialogue-narrative.md §4](../../../docs/architecture/dialogue-narrative.md),
 * [storyboard.md §6](../../../docs/architecture/storyboard.md) and [video-prompt-pack.md §5](../../../docs/architecture/video-prompt-pack.md)
 * as the specs for what each format writes.
 *
 * One project, many outputs: each media format is a recipe over one package's renderer. The renderers stay in
 * their packages. This file does the work the exporter owns: it takes the binder selection, reads only the kind
 * of node the format compiles, calls the renderer, applies the gate the spec states, and names the files. The
 * exporter's pipeline is the same one the prose formats use, select → flatten → render → emit, so a media compile
 * writes its log row, its undo and its refusals the same way.
 *
 * Every renderer called here is pure and synchronous. So a media compile runs in the synchronous half of the
 * pipeline, and a gate that refuses throws before anything is reserved. The bus reports that refusal as the
 * port's error, with nothing written and no undo group (exporter.md §2; store/commands.ts `ExportCommandPort`).
 *
 * The screenplay PDF is drawn later. Its pagination runs here, so its gate and its page count are
 * known in the plan; the drawing waits for the font, which is loaded lazily (screenplay.md §5.3), so the file
 * carries a `bytes` render that the queue runs, as it runs the DOCX and EPUB renderers. The contact sheet
 * (storyboard.md §6) is drawn the same way: its page plan runs here, and its pictures are read when it renders.
 */

import { drawPdf, layoutPdf, preparePdf, renderFdx, renderFountain, isScreenplayKind, PDF_MIME, type PdfLayout, type PdfRenderOptions, type SceneNumberPlacement, type ScriptFont } from '@caotang/screenplay';
import {
  TABLE_COLUMNS,
  exportCsv,
  exportInkJson,
  csvField,
  isDialogueNodeType,
  readDialogueMeta,
  toCsv,
  toYarnCsv,
  type DialogueSource,
  type EngineTarget,
  type TableRow,
} from '@caotang/dialogue';
import type { ProcessPicture } from '@caotang/pictures';
import {
  isEpisodeDocument,
  parseEpisode,
  readEpisodeMeta,
  readShowMeta,
  showFolderOf,
  type ParsedEpisode,
  type ScriptLine,
  type ScriptSegment,
  type ShowMeta,
} from '@caotang/script';
import { countBody, getBody, identifierUrn, nodeById, type ProjectState, type TreeNode } from '@caotang/store';
import {
  exportNumbers,
  guardFormula,
  planContactSheet,
  isPlainObject,
  isShotNode,
  kindOf,
  readShotMeta,
  SHOT_LIST_COLUMNS,
  renderShotListCsv,
  shotFieldOf,
  shotListRows,
  shotsInBinderOrder,
  walkBinder,
  type DialogueCoverage,
  type PageSize,
  type SheetImageStatus,
} from '@caotang/storyboard';
import {
  VIDEO_TEMPLATE_IDS,
  fileNameFor,
  preparePack,
  renderPromptPack,
  templateById,
  type AssetRecord,
  type CoveredScript,
  type ShotNode,
  type StoryboardSnapshot,
  type VideoShotRef,
} from '@caotang/video-prompt-pack';

import { colourEmojiDefault } from './colour-emoji-option.js';
import { ComicRasterUnavailableError, MediaRefusedError, NoPersistentIdentifierError } from './errors.js';
import { CBZ_MIME, rasterizeComicBook, type ComicRasterizer } from './comic-raster.js';
import { EPUB_MIME } from './render-epub.js';
import { timelineCsv, timelineTable, type TimelineTable, type TimelineTableInput } from './render-timeline-csv.js';
import { timelineSheet } from './render-timeline-xlsx.js';
import { renderTimelineSvg, SVG_MIME } from './render-timeline-svg.js';
import {
  COHERENCE_JSON_MIME,
  COHERENCE_MARKDOWN_MIME,
  coherenceReportJson,
  coherenceReportMarkdown,
  type CoherenceReportWords,
} from './coherence-report.js';
import type { RenderedContents } from './emit.js';
import { INDIC_FONT_INFO, type IndicFontLoaders } from './indic-font.js';
import { flatten, type FlattenResult } from './flatten.js';
import { renderPodcastRss, type PodcastEpisode } from './render-podcast.js';
import type { ComicLetteringFontLoader, FontLoader, IndicScript } from '@caotang/pdf-fonts';
import { selectComic } from './comic-book.js';
import type { ComicPdfPageInput } from './render-comic-pdf.js';
import { drawContactSheet, type PictureTranscoder } from './render-contact-sheet.js';
import { XLSX_MIME, prepareSheet, renderXlsx, type XlsxCell, type XlsxSheet } from './render-xlsx.js';
import { fileStem, suffixName } from './template.js';
import type { FlatBlock, MediaFormat } from './types.js';
import { stripXmlIllegal } from './xml-text.js';

const FOUNTAIN_MIME = 'text/plain;charset=utf-8';
const FDX_MIME = 'application/xml';
const JSON_MIME = 'application/json';
const CSV_MIME = 'text/csv;charset=utf-8';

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

/**
 * Compiles one media format. Pure, and synchronous: a gate that refuses throws {@link MediaRefusedError}
 * with every reason it found, and writes nothing.
 */
export function renderMedia(request: MediaRequest): MediaOutput {
  switch (request.format) {
    case 'fountain':
      return fountainOutput(request);
    case 'fdx':
      return fdxOutput(request);
    case 'ink-json':
      return inkJsonOutput(request);
    case 'dialogue-csv':
      return dialogueCsvOutput(request);
    case 'shot-list-csv':
      return shotListOutput(request);
    case 'dialogue-xlsx':
      return dialogueXlsxOutput(request);
    case 'shot-list-xlsx':
      return shotListXlsxOutput(request);
    case 'contact-sheet-pdf':
      return contactSheetOutput(request);
    case 'comic-pdf':
      return comicPdfOutput(request);
    case 'cbz':
      return comicCbzOutput(request);
    case 'comic-epub':
      return comicEpubOutput(request);
    case 'promptpack':
      return promptPackOutput(request);
    case 'coherence-md':
    case 'coherence-json':
      return coherenceReportOutput(request);
    case 'pdf':
      return pdfOutput(request);
    case 'timeline-csv':
      return timelineCsvOutput(request);
    case 'timeline-xlsx':
      return timelineXlsxOutput(request);
    case 'timeline-svg':
      return timelineSvgOutput(request);
    case 'timeline-pdf':
      return timelinePdfOutput(request);
    case 'vo-script-csv':
      return voScriptCsvOutput(request);
    case 'vo-script-xlsx':
      return voScriptXlsxOutput(request);
    case 'show-notes':
      return showNotesOutput(request);
    case 'transcript-md':
      return transcriptOutput(request);
    case 'teleprompter':
      return teleprompterOutput(request);
    case 'vtt':
      return vttOutput(request);
    case 'chapters-json':
      return chaptersJsonOutput(request);
    case 'podcast-rss':
      return podcastRssOutput(request);
  }
}

/**
 * The coherence report (the one-source compile's Review row). It reports the project's findings file, not a selection of the
 * manuscript, so the selection is not read: the report is always the whole file. It is written for any project,
 * including one that never ran a check, which the report says in words.
 */
function coherenceReportOutput(request: MediaRequest): MediaOutput {
  const input = {
    title: request.title,
    date: request.date,
    file: request.state.coherence,
    docTitle: (docId: string) => titleOf(request.state, docId),
    ...(request.reportWords === undefined ? {} : { words: request.reportWords }),
  };
  const json = request.format === 'coherence-json';
  const findings = request.state.coherence?.findings.length ?? 0;
  return {
    files: [
      json
        ? { name: `${request.base} (coherence report).json`, mimeType: COHERENCE_JSON_MIME, text: coherenceReportJson(input) }
        : { name: `${request.base} (coherence report).md`, mimeType: COHERENCE_MARKDOWN_MIME, text: coherenceReportMarkdown(input) },
    ],
    blockCount: 0,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [`coherence report: ${findings} finding(s) in the file`],
  };
}

/* ------------------------------------------------------------------ *
 * Selection
 * ------------------------------------------------------------------ */

/** The nodes a selection covers, in binder order: the named nodes and everything under them. */
function selectedNodes(state: ProjectState, includeRootIds: readonly string[]): TreeNode[] {
  return walkBinder(state, includeRootIds)
    .filter((entry) => entry.selected)
    .map((entry) => entry.node);
}

function titleOf(state: ProjectState, docId: string): string {
  return nodeById(state, docId)?.title ?? '(a document that is no longer in the project)';
}

/** Gives every file a name no other file in the compile has: a second `Scene.ink.json` becomes `Scene-2.ink.json`. */
function withDistinctNames(files: readonly MediaFile[]): MediaFile[] {
  const taken = new Set<string>();
  return files.map((file) => {
    let name = file.name;
    for (let n = 2; taken.has(name); n += 1) name = suffixName(file.name, n);
    taken.add(name);
    return { ...file, name };
  });
}

/* ------------------------------------------------------------------ *
 * The screenplay formats: Fountain and FDX (screenplay.md §5.1, §5.2)
 * ------------------------------------------------------------------ */

/** The screenplay synopses, by document id: the manifest's field, which is the one truth (screenplay.md §2.2). */
function synopsesOf(state: ProjectState): Record<string, string> {
  const out: Record<string, string> = {};
  for (const node of state.manifest.tree) {
    if (node.type === 'document' && node.synopsis.trim() !== '') out[node.id] = node.synopsis;
  }
  return out;
}

/**
 * The flattened blocks of a screenplay compile. Only screenplay scenes are compiled: a prose document in the
 * selection is left out with a note, because prose is not a scene and its text is not Fountain. The rest of
 * the flatten rules are the prose formats', unchanged: order, empties, chapter headings, separators.
 */
function screenplayBlocks(request: MediaRequest): { readonly flat: FlattenResult; readonly left: readonly string[] } {
  const left: string[] = [];
  const flat = flatten(
    request.state,
    {
      includeRootIds: request.includeRootIds,
      docFilter: (doc) => {
        // An empty document is flatten's to report as empty, so it is not this filter's to report as prose.
        if (doc.body.trim() === '') return true;
        const node = nodeById(request.state, doc.id);
        if (node !== undefined && isScreenplayKind(kindOf(node))) return true;
        left.push(`left out: "${doc.title}" is a prose document, not a screenplay scene, so it is not in this compile`);
        return false;
      },
    },
    { titlePage: request.titlePage },
  );
  return { flat, left };
}

/**
 * A screenplay compile with no scene in it has nothing to write, so it is refused. The reasons say why there is no
 * scene: the prose that was left out, and the empty scenes the flatten skipped.
 */
function requireScenes(format: MediaFormat, flat: FlattenResult, left: readonly string[]): void {
  if (flat.sceneCount === 0) {
    const empty = flat.skippedDocs.map((label) => `"${label}" is empty`);
    throw new MediaRefusedError(format, ['the selection holds no screenplay scene', ...left, ...empty]);
  }
}

function fountainOutput(request: MediaRequest): MediaOutput {
  const { flat, left } = screenplayBlocks(request);
  requireScenes('fountain', flat, left);
  const rendered = renderFountain(flat.blocks, {
    title: request.title,
    author: request.author,
    date: request.date,
    synopses: synopsesOf(request.state),
  });
  return {
    files: [{ name: `${request.base}.fountain`, mimeType: FOUNTAIN_MIME, text: rendered.text }],
    blockCount: flat.blocks.length,
    chapterCount: flat.chapterCount,
    sceneCount: flat.sceneCount,
    wordCount: flat.wordCount,
    skippedDocs: flat.skippedDocs,
    notes: [...flat.notes, ...left, ...rendered.notes],
  };
}

/**
 * The screenplay PDF (screenplay.md §5.3). The selection, the gate and the pagination are the plan's, so a refusal writes
 * nothing and the log row can give the page count. The file is drawn in the queue, with Courier Prime (or the recipe font, Cousine) embedded, and the CJK, emoji,
 * Arabic, Hebrew and the Indic fonts when the script needs them. A script with any of them is laid out twice: here, before any font is
 * read, with a column for each letter of a word, which is what the gate and the page count in the log are made of; and again when the
 * file is drawn, with the words measured in their fonts (screenplay.md §5.3). When the measured layout has another page count, the
 * log says so.
 */
function pdfOutput(request: MediaRequest): MediaOutput {
  const { flat, left } = screenplayBlocks(request);
  requireScenes('pdf', flat, left);
  const options: PdfRenderOptions = {
    title: request.title,
    author: request.author,
    date: request.date,
    synopses: synopsesOf(request.state),
    titlePage: request.titlePage,
    sceneNumbers: request.sceneNumbers ?? 'off',
    continued: request.continued ?? true,
    ...(request.language === undefined ? {} : { language: request.language }),
    // Absent keeps Letter and Courier Prime, which is what every recipe saved before the choice existed gets.
    ...(request.pageSize === undefined ? {} : { pageSize: request.pageSize }),
    ...(request.scriptFont === undefined ? {} : { scriptFont: request.scriptFont }),
    // The screenplay PDF is black and white unless Colour emoji is on: scripts are usually printed and photocopied that way.
    ...((request.colourEmoji ?? colourEmojiDefault('pdf')) ? { colourEmoji: true } : {}),
  };
  const layout = layoutPdf(flat.blocks, options);
  // A scene that survives the gate can still print nothing: a body of only notes, boneyard or blank scenes yields no
  // script page, and the paginator writes one blank page so the PDF is valid — a blank book that reports success. The
  // gate refuses it as it refuses a selection with no scene, before anything is reserved or written.
  if (layout.scriptPageCount === 0) {
    throw new MediaRefusedError('pdf', [
      'the selection holds no screenplay text that prints, so there is nothing to print',
      ...left,
      ...flat.skippedDocs.map((label) => `"${label}" is empty`),
    ]);
  }
  const pages = layout.scriptPageCount;
  const titled = layout.pages.length > pages ? ', and a title page' : '';
  const setting = `${layout.pageSize === 'A4' ? ', on A4' : ''}${request.scriptFont === 'cousine' ? ', in Cousine' : request.scriptFont === 'courier' ? ', in the base-14 Courier' : ''}`;
  return {
    files: [
      {
        name: `${request.base}.pdf`,
        mimeType: PDF_MIME,
        bytes: async () => {
          const prepared = await preparePdf(flat.blocks, options, {
            ...(request.loadFallbackFont === undefined ? {} : { cjk: request.loadFallbackFont }),
            ...(request.loadEmojiFont === undefined ? {} : { emoji: request.loadEmojiFont }),
            ...(request.loadColourEmoji === undefined ? {} : { colourEmoji: request.loadColourEmoji }),
            ...(request.loadArabicFont === undefined ? {} : { arabic: request.loadArabicFont }),
            ...(request.loadHebrewFont === undefined ? {} : { hebrew: request.loadHebrewFont }),
            ...(request.loadIndicFonts === undefined ? {} : { indic: request.loadIndicFonts }),
          });
          const bytes = drawPdf(prepared.layout, prepared.font, prepared.cjk, prepared.emoji, prepared.rtl, prepared.colour);
          const counted = prepared.layout.scriptPageCount;
          const notes = [
            ...prepared.colourNotes,
            ...(counted === pages ? [] : [`pdf: with the words of Arabic, Hebrew and the Indic scripts measured in their fonts the script is ${counted} ${counted === 1 ? 'page' : 'pages'}, not ${pages}`]),
          ];
          return notes.length === 0 ? bytes : { contents: bytes, notes };
        },
      },
    ],
    blockCount: flat.blocks.length,
    chapterCount: flat.chapterCount,
    sceneCount: flat.sceneCount,
    wordCount: flat.wordCount,
    skippedDocs: flat.skippedDocs,
    notes: [
      ...flat.notes,
      ...left,
      ...layout.notes,
      ...unloadedFontNotes(layout, request),
      `pdf: ${pages} script ${pages === 1 ? 'page' : 'pages'}${titled}${setting}, about ${pages} ${pages === 1 ? 'minute' : 'minutes'} of screen time at a page a minute`,
    ],
  };
}

/** What the screenplay PDF prints as "?" because this compile has no loader for the font that prints it. */
function unloadedFontNotes(layout: PdfLayout, request: MediaRequest): string[] {
  const missing = (characters: readonly string[], what: string): string[] =>
    characters.length === 0
      ? []
      : [`pdf: this compile has no ${what}, so ${characters.length === 1 ? 'this character is' : `these ${characters.length} characters are`} printed as "?": ${characters.slice(0, 10).join(' ')}${characters.length > 10 ? ' …' : ''}`];
  return [
    ...(request.loadFallbackFont === undefined ? missing(layout.fallbackCharacters, 'CJK fallback font') : []),
    ...(request.loadEmojiFont === undefined ? missing(layout.emojiCharacters, 'emoji font') : []),
    ...(request.colourEmoji === true && request.loadColourEmoji === undefined && layout.emojiCharacters.length > 0
      ? ['pdf: this compile has no colour emoji file, so the emoji are printed in black and white']
      : []),
    ...(request.loadArabicFont === undefined && layout.shapedScripts.includes('arabic') ? ['pdf: this compile has no Arabic font, so the Arabic text is printed as "?"'] : []),
    ...(request.loadHebrewFont === undefined && layout.shapedScripts.includes('hebrew') ? ['pdf: this compile has no Hebrew font, so the Hebrew text is printed as "?"'] : []),
    ...layout.shapedScripts
      .filter((script) => script !== 'arabic' && script !== 'hebrew' && request.loadIndicFonts?.[script as IndicScript] === undefined)
      .map((script) => `pdf: this compile has no ${INDIC_FONT_INFO[script as IndicScript].name} font, so the ${INDIC_FONT_INFO[script as IndicScript].name.split(' ').slice(2).join(' ')} text is printed as "?"`),
  ];
}

/** The flattened blocks with every code point XML 1.0 forbids removed from their text (xml-text.ts, the DOCX and EPUB rule). */
function xmlSafeBlocks(blocks: readonly FlatBlock[]): FlatBlock[] {
  return blocks.map((block) => {
    if (block.kind === 'chapter') return { ...block, title: stripXmlIllegal(block.title) };
    if (block.kind === 'scene') return { ...block, title: stripXmlIllegal(block.title), body: stripXmlIllegal(block.body) };
    return block;
  });
}

function xmlSafeSynopses(synopses: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(synopses).map(([id, text]) => [id, stripXmlIllegal(text)]));
}

function fdxOutput(request: MediaRequest): MediaOutput {
  const { flat, left } = screenplayBlocks(request);
  requireScenes('fdx', flat, left);
  // D11's emit set (screenplay.md §5.2): the paragraphs, the title page, and the pagination the scene lengths come from.
  // Every text the file holds is sanitised first: the renderer escapes the five markup characters and nothing else, and
  // a pasted scene can carry a code point XML 1.0 forbids, which would leave the file unreadable to Final Draft.
  const rendered = renderFdx(xmlSafeBlocks(flat.blocks), {
    title: stripXmlIllegal(request.title),
    author: stripXmlIllegal(request.author),
    date: request.date,
    synopses: xmlSafeSynopses(synopsesOf(request.state)),
    ...(request.pageSize === undefined ? {} : { pageSize: request.pageSize }),
  });
  return {
    files: [{ name: `${request.base}.fdx`, mimeType: FDX_MIME, text: rendered.xml }],
    blockCount: flat.blocks.length,
    chapterCount: flat.chapterCount,
    sceneCount: flat.sceneCount,
    wordCount: flat.wordCount,
    skippedDocs: flat.skippedDocs,
    notes: [...flat.notes, ...left, ...rendered.notes],
  };
}

/* ------------------------------------------------------------------ *
 * The game-narrative formats: compiled Ink and the dialogue table (dialogue-narrative.md §4, §6)
 * ------------------------------------------------------------------ */

/** The dialogue containers a selection covers, in binder order. */
function dialogueContainers(request: MediaRequest): TreeNode[] {
  return selectedNodes(request.state, request.includeRootIds).filter((node) => isDialogueNodeType(node.type));
}

/** An engine target in the words the compile log uses (the Inspector's labels, dialogue-narrative.md §2.1). */
const TARGET_WORDS: Readonly<Record<EngineTarget, string>> = {
  'ink-json': 'Ink, compiled to JSON',
  'yarn-csv': 'the Yarn string table',
  'generic-csv': 'a CSV table for any engine',
};

/**
 * The file name of one compiled story: `<title>.ink.json`, or `<title>.<locale>.ink.json` when the container sets its own
 * locale (`locBaseline`), so stories written in different languages sit side by side. A container with no locale of its own
 * keeps the plain name: the project's language names no file.
 */
export function inkJsonFileName(title: string, locBaseline: string | undefined): string {
  const locale = locBaseline === undefined || locBaseline.trim() === '' ? '' : fileStem(locBaseline);
  return locale === '' ? `${fileStem(title)}.ink.json` : `${fileStem(title)}.${locale}.ink.json`;
}

/**
 * One compiled story per container (`<title>.ink.json`, with the container's locale in the name when it sets one). The gate
 * is the spec's: a container whose body does not compile with zero errors refuses the whole compile, and every such
 * container is named. Warnings do not block; they are carried into the log verbatim. The compiled JSON is inkjs's own: an
 * engine target or a locale never changes it. A container whose engine target is a table is still compiled, because the
 * recipe carries the truth (§2.1), and the log says so.
 */
function inkJsonOutput(request: MediaRequest): MediaOutput {
  const containers = dialogueContainers(request);
  if (containers.length === 0) {
    throw new MediaRefusedError('ink-json', ['the selection holds no dialogue container, so there is no Ink story to compile']);
  }
  const reasons: string[] = [];
  const files: MediaFile[] = [];
  const notes: string[] = [];
  let words = 0;
  for (const node of containers) {
    const body = getBody(request.state, node.id);
    const read = readDialogueMeta(node.dialogue);
    const compiled = exportInkJson(node.id, body);
    if (!compiled.ok) {
      reasons.push(`"${node.title}" does not compile: ${compiled.errors.map((error) => error.text).join(' ')}`);
      continue;
    }
    files.push({ name: inkJsonFileName(node.title, read.meta.locBaseline), mimeType: JSON_MIME, text: compiled.json });
    notes.push(...read.notes.map((note) => `"${node.title}": ${note}`));
    const target = read.meta.engineTarget;
    if (target !== undefined && target !== 'ink-json') {
      notes.push(`"${node.title}": its engine target is ${TARGET_WORDS[target]}; this compile writes the Ink story, as it was asked to`);
    }
    notes.push(...compiled.notes.map((warning) => `ink warning in "${node.title}": ${warning}`));
    words += countBody(body).words;
  }
  if (reasons.length > 0) throw new MediaRefusedError('ink-json', reasons);
  return {
    files: withDistinctNames(files),
    blockCount: files.length,
    chapterCount: 0,
    sceneCount: containers.length,
    wordCount: words,
    skippedDocs: [],
    notes,
  };
}

/**
 * The dialogue table's CSV: the table's own writer (`toCsv`, dialogue table.ts) over the rows, with the formula guard the
 * shot list and the prompt pack apply to their text cells. The table's writer quotes but does not guard, and its text
 * comes from manuscript and imported Ink, so the guard is applied here, to the speaker, the text and the context. The
 * line id is not guarded: the parser admits only ids of the minted `l_` form, and none of them opens with a trigger. The
 * `locale` column follows §6's five: each row's locale, the container's `locBaseline` or the project's language. Both are
 * read from the project file, where a hand edit can put any non-empty string, so the locale is guarded too.
 */
export function dialogueCsv(rows: readonly TableRow[]): string {
  return toCsv(
    rows.map((row) => ({
      ...row,
      speaker: guardFormula(row.speaker),
      text: guardFormula(row.text),
      context: guardFormula(row.context),
      locale: guardFormula(row.locale),
    })),
    { includeLocale: true },
  );
}

/** The dialogue table's rows, checked against the spec's gate, with the counts and notes its log row carries. */
interface DialogueTable {
  readonly rows: readonly TableRow[];
  readonly containerCount: number;
  readonly words: number;
  readonly notes: readonly string[];
  readonly yarnIds: ReadonlySet<string>;
  readonly titles: ReadonlyMap<string, string>;
  readonly limit: number | null | undefined;
  readonly inkTargetNotes: readonly string[];
}

/**
 * The Yarn Spinner strings file for the rows of `yarn-csv` containers (`toYarnCsv`, dialogue table.ts), with the same formula
 * guard on the cells that come from hand-editable strings: the language (the locale), the text, the file and the comment. The
 * guard is for a spreadsheet that opens the file. The `lock` hash is taken before the guard, from the text Yarn itself would hash. The id and node cells are left unguarded on purpose: only minted `l_` ids and
 * identifier-syntax knot names parse, so neither can start with a trigger character. The apostrophe is written into the cell: in the text it starts the line's
 * content (a known limit in the changelog and the guide); in the language it changes the locale code; in the file and the
 * comment it stays in the metadata.
 */
export function dialogueYarnCsv(rows: readonly TableRow[], titleOf: (containerId: string) => string): string {
  return toYarnCsv(rows, { fileOf: titleOf, cell: guardFormula });
}

/** The project's language, the locale of a container that sets none (dialogue-narrative.md §2.1). */
function projectLocale(state: ProjectState): string {
  return state.manifest.project.language?.trim() ?? '';
}

/**
 * The dialogue table as RFC 4180 CSV, one row per speakable line and choice label (dialogue-narrative.md §6).
 * The gate is the spec's: every row has a line id and no id is used twice. Ids are minted in the Ink text by
 * the dialogue tools, never here, so a table with an unkeyed row is refused and the rows are named.
 *
 * Each container's engine target picks the file its rows go to. A `yarn-csv` container's rows go to a Yarn Spinner strings
 * file, `<base> (dialogue, Yarn).csv`. Every other container's rows, with the `generic-csv` target, the `ink-json` target or
 * none, go to the dialogue table, `<base> (dialogue).csv`. A selection that holds both kinds writes both files. Every row
 * carries its locale: the container's `locBaseline`, else the project's language.
 */
function dialogueTable(request: MediaRequest, format: 'dialogue-csv' | 'dialogue-xlsx'): DialogueTable {
  const containers = dialogueContainers(request);
  if (containers.length === 0) {
    throw new MediaRefusedError(format, ['the selection holds no dialogue container, so there is no table to write']);
  }
  const limit = request.charLimit;
  if (limit !== undefined && limit !== null && (!Number.isInteger(limit) || limit < 1)) {
    throw new MediaRefusedError(format, [`the character limit must be a whole number above zero, got ${String(limit)}`]);
  }
  // Each container's own settings (its default speaker, its locale, its engine target) are read here. A setting the reader
  // cannot use is dropped by it and reported in the compile's notes.
  const reads = containers.map((node) => readDialogueMeta(node.dialogue));
  const sources: DialogueSource[] = containers.map((node, i) => ({
    id: node.id,
    title: node.title,
    body: getBody(request.state, node.id),
    meta: reads[i]?.meta ?? {},
  }));
  const locale = projectLocale(request.state);
  const table = exportCsv(sources, { entries: request.state.manifest.codex ?? [], charLimit: limit ?? null, locale });
  const titles = new Map(containers.map((node) => [node.id, node.title] as const));
  if (!table.ok) {
    throw new MediaRefusedError(format, [
      ...table.missing.map((row) => `"${titles.get(row.container) ?? row.container}" line ${row.line} has no line id`),
      ...table.duplicates.map((id) => `line id ${id} is on more than one line`),
    ]);
  }
  const yarnIds = new Set(containers.filter((_, i) => reads[i]?.meta.engineTarget === 'yarn-csv').map((node) => node.id));
  const notes = reads.flatMap((read, i) => read.notes.map((note) => `"${containers[i]?.title ?? ''}": ${note}`));
  if (table.rows.some((row) => row.locale === '')) {
    notes.push('a container has no locale and the project has no language, so its rows have an empty locale');
  }
  return {
    rows: table.rows,
    containerCount: containers.length,
    words: table.rows.reduce((sum, row) => sum + countBody(row.text).words, 0),
    notes,
    yarnIds,
    titles,
    limit,
    inkTargetNotes: containers.flatMap((node, i) =>
      reads[i]?.meta.engineTarget === 'ink-json'
        ? [`"${node.title}": its engine target is ${TARGET_WORDS['ink-json']}; its lines are in the dialogue table, as this compile asks`]
        : [],
    ),
  };
}

/**
 * The dialogue table as RFC 4180 CSV, one row per speakable line and choice label (dialogue-narrative.md §6). Each container's
 * engine target picks the file its rows go to: a `yarn-csv` container's rows go to a Yarn Spinner strings file,
 * `<base> (dialogue, Yarn).csv`, and every other container's rows to the dialogue table, `<base> (dialogue).csv`. A selection
 * that holds both kinds writes both files. Every row carries its locale.
 */
function dialogueCsvOutput(request: MediaRequest): MediaOutput {
  const table = dialogueTable(request, 'dialogue-csv');
  const { yarnIds, titles, limit } = table;
  const yarnRows = table.rows.filter((row) => yarnIds.has(row.container));
  const tableRows = table.rows.filter((row) => !yarnIds.has(row.container));
  const files: MediaFile[] = [];
  if (yarnIds.size < table.containerCount) {
    files.push({ name: `${request.base} (dialogue).csv`, mimeType: CSV_MIME, text: dialogueCsv(tableRows) });
  }
  if (yarnIds.size > 0) {
    files.push({
      name: `${request.base} (dialogue, Yarn).csv`,
      mimeType: CSV_MIME,
      text: dialogueYarnCsv(yarnRows, (id) => titles.get(id) ?? id),
    });
  }
  const notes = [...table.notes, ...table.inkTargetNotes];
  if (yarnIds.size > 0 && limit !== undefined && limit !== null) {
    notes.push('the Yarn strings file has no character limit column, so the limit is not in it');
  }
  return {
    files,
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.containerCount,
    wordCount: table.words,
    skippedDocs: [],
    notes,
  };
}

/**
 * The dialogue table as a spreadsheet: the CSV's columns and rows, in one sheet (dialogue-narrative.md §4, the XLSX at the
 * spreadsheet gate). The character limit is a number cell. The text is written as typed: a spreadsheet does not evaluate a
 * text cell, so it needs no apostrophe.
 */
function dialogueXlsxOutput(request: MediaRequest): MediaOutput {
  const table = dialogueTable(request, 'dialogue-xlsx');
  const rows: XlsxCell[][] = table.rows.map((row) => [row.lineId, row.speaker, row.text, row.context, row.charLimit, row.locale]);
  const prepared = prepareSheet({ name: 'Dialogue', title: `${request.title} (dialogue)`, columns: [...TABLE_COLUMNS, 'locale'], rows });
  return {
    files: [xlsxFile(`${request.base} (dialogue).xlsx`, prepared.sheet)],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.containerCount,
    wordCount: table.words,
    skippedDocs: [],
    notes: [...table.notes, ...table.inkTargetNotes, ...prepared.notes],
  };
}

/** A spreadsheet file, rendered when the emitter's queue reaches it. */
function xlsxFile(name: string, sheet: XlsxSheet): MediaFile {
  return { name, mimeType: XLSX_MIME, bytes: () => renderXlsx(sheet) };
}

/* ------------------------------------------------------------------ *
 * The production format: the shot list (storyboard.md §6)
 * ------------------------------------------------------------------ */

/**
 * The shot list as CSV, one row per shot in binder order. The renderer owns the columns, the numbering and
 * the formula guard; this recipe owns the selection, the refusal for an empty list, and the asset names the
 * image column reads.
 */
function shotListOutput(request: MediaRequest): MediaOutput {
  const fileNames = new Map([...request.assets].map(([id, asset]) => [id, asset.fileName] as const));
  const listed = renderShotListCsv(request.state, request.includeRootIds, fileNames);
  if (listed.rowCount === 0) {
    throw new MediaRefusedError('shot-list-csv', ['the selection holds no shot, so there is no shot list to write']);
  }
  return {
    files: [{ name: `${request.base} (shot list).csv`, mimeType: CSV_MIME, text: listed.csv }],
    blockCount: listed.rowCount,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [...listed.notes, ...bareShotNotes(request)],
  };
}

/**
 * The shot list as a spreadsheet: the CSV's columns and rows, in one sheet (storyboard.md §6, the XLSX variant at the
 * spreadsheet gate, §8 A4). The shot number and the duration are number cells; the text is written as typed.
 */
function shotListXlsxOutput(request: MediaRequest): MediaOutput {
  const fileNames = new Map([...request.assets].map(([id, asset]) => [id, asset.fileName] as const));
  const listed = shotListRows(request.state, request.includeRootIds, fileNames);
  if (listed.rows.length === 0) {
    throw new MediaRefusedError('shot-list-xlsx', ['the selection holds no shot, so there is no shot list to write']);
  }
  const rows: XlsxCell[][] = listed.rows.map((row) => SHOT_LIST_COLUMNS.map((column) => row[column]));
  const prepared = prepareSheet({ name: 'Shot list', title: `${request.title} (shot list)`, columns: [...SHOT_LIST_COLUMNS], rows });
  return {
    files: [xlsxFile(`${request.base} (shot list).xlsx`, prepared.sheet)],
    blockCount: listed.rows.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [...listed.notes, ...prepared.notes, ...bareShotNotes(request)],
  };
}

/* ------------------------------------------------------------------ *
 * The AV script's VO script (av-script.md §5)
 * ------------------------------------------------------------------ */

/** The VO script's columns, in the order the spec's table names them (av-script.md §5). */
const VO_SCRIPT_COLUMNS = ['lineId', 'segment', 'speaker', 'text', 'durationSec', 'declared'] as const;

/** One row of the VO script: one speakable line, in the order the episode reads it. */
interface VoScriptRow {
  readonly lineId: string;
  readonly segment: string;
  readonly speaker: string;
  readonly text: string;
  /** The line's seconds, or empty when it is untimed (av-script.md §4). */
  readonly durationSec: number | null;
  /** `true` when the duration was declared in the script, `false` when it is an estimate, empty when untimed. */
  readonly declared: boolean | null;
}

/** The episode documents a selection covers, in binder order (the `av-script` kind, av-script.md §2). */
function episodesOf(request: MediaRequest): TreeNode[] {
  return selectedNodes(request.state, request.includeRootIds).filter((node) => isEpisodeDocument(node));
}

/**
 * One episode's rows. A text line is not speakable and takes no row; a speech line's speaker is the codex entry's name
 * when the parser resolved it, else the typed label; a narration line's the show's default speaker or the `narration`
 * word, and an empty speaker cell means neither resolved.
 * Untimed segments still write their lines: their `durationSec` and `declared` cells are empty (av-script.md §4).
 */
function voRowsOf(parsed: ParsedEpisode, codexNames: ReadonlyMap<string, string>): VoScriptRow[] {
  const rows: VoScriptRow[] = [];
  for (const segment of parsed.segments) {
    for (const line of segment.lines) {
      if (line.kind === 'text') continue;
      const speaker = line.speaker === undefined ? undefined : (codexNames.get(line.speaker) ?? line.speaker);
      rows.push({
        lineId: line.id,
        segment: segment.title,
        speaker: speaker ?? (line.kind === 'narration' ? 'NARRATION' : ''),
        text: line.text,
        durationSec: line.durationSec ?? null,
        declared: line.durationSec === undefined ? null : line.declared,
      });
    }
  }
  return rows;
}

/** The episodes' rows and the notices the parses kept, with the refusing for an empty table. */
function voScriptTable(request: MediaRequest, format: 'vo-script-csv' | 'vo-script-xlsx'): { rows: readonly VoScriptRow[]; notes: readonly string[]; words: number } {
  const episodes = episodesOf(request);
  if (episodes.length === 0) {
    throw new MediaRefusedError(format, ['the selection holds no episode, so there is no VO script to write']);
  }
  const rows: VoScriptRow[] = [];
  const notes: string[] = [];
  const codexNames = new Map((request.state.manifest.codex ?? []).map((entry) => [entry.id, entry.name]));
  for (const node of episodes) {
    const show = showFolderOf(request.state, node.id);
    const read = show === undefined ? { meta: undefined, notices: [] } : readShowMeta(show.showMeta);
    const parsed = parseEpisode(getBody(request.state, node.id), {
      ...(read.meta === undefined ? {} : { show: read.meta }),
      codex: request.state.manifest.codex ?? [],
    });
    rows.push(...voRowsOf(parsed, codexNames));
    notes.push(...read.notices.map((notice) => `"${node.title}" settings: ${notice}`));
    notes.push(...parsed.notices.map((notice) => `"${node.title}" line ${notice.line}: ${notice.message}`));
  }
  if (rows.length === 0) {
    throw new MediaRefusedError(format, ['the selection holds no speakable line, so there is no VO script to write']);
  }
  return { rows, notes, words: rows.reduce((sum, row) => sum + countBody(row.text).words, 0) };
}

/** The VO script as RFC 4180 CSV (av-script.md §5): the spec's columns, one record per speakable line. */
function voScriptCsv(rows: readonly VoScriptRow[]): string {
  const record = (cells: readonly (string | number | boolean | null)[]): string =>
    cells.map((cell) => (cell === null ? '' : csvField(guardFormula(String(cell))))).join(',') + '\r\n';
  return record(VO_SCRIPT_COLUMNS) + rows.map((row) => record([row.lineId, row.segment, row.speaker, row.text, row.durationSec, row.declared])).join('');
}

function voScriptCsvOutput(request: MediaRequest): MediaOutput {
  const table = voScriptTable(request, 'vo-script-csv');
  return {
    files: [{ name: `${request.base} (VO script).csv`, mimeType: CSV_MIME, text: voScriptCsv(table.rows) }],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: episodesOf(request).length,
    wordCount: table.words,
    skippedDocs: [],
    notes: table.notes,
  };
}

/** The VO script as a spreadsheet: the CSV's columns and rows, in one sheet (av-script.md §5, the spreadsheet gate). */
function voScriptXlsxOutput(request: MediaRequest): MediaOutput {
  const table = voScriptTable(request, 'vo-script-xlsx');
  const rows: XlsxCell[][] = table.rows.map((row) => [
    row.lineId,
    row.segment,
    row.speaker,
    row.text,
    row.durationSec,
    row.declared === null ? null : row.declared ? 'true' : 'false',
  ]);
  const prepared = prepareSheet({ name: 'VO script', title: `${request.title} (VO script)`, columns: [...VO_SCRIPT_COLUMNS], rows });
  return {
    files: [xlsxFile(`${request.base} (VO script).xlsx`, prepared.sheet)],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: episodesOf(request).length,
    wordCount: table.words,
    skippedDocs: [],
    notes: [...table.notes, ...prepared.notes],
  };
}

/* ------------------------------------------------------------------ *
 * The AV script's reading formats: show notes, transcript, teleprompter (av-script.md §5)
 * ------------------------------------------------------------------ */

/** The teleprompter's wrap width when the recipe says nothing (av-script.md §5: no cited standard, a recipe option by spec). */
const TELEPROMPTER_WIDTH_DEFAULT = 60;

/** One parsed episode with the node it came from and its show's settings. */
interface EpisodeRead {
  readonly node: TreeNode;
  readonly parsed: ParsedEpisode;
  readonly show: ShowMeta;
}

/**
 * The episode documents a selection covers, each parsed with its own show's settings and the project's codex
 * (av-script.md §2–§4). A selection with no episode is refused; each parse's notices reach the compile log
 * named by the episode.
 */
function readEpisodes(request: MediaRequest, format: MediaFormat): { readonly episodes: readonly EpisodeRead[]; readonly notes: readonly string[] } {
  const nodes = selectedNodes(request.state, request.includeRootIds).filter((node) => isEpisodeDocument(node));
  if (nodes.length === 0) {
    throw new MediaRefusedError(format, ['the selection holds no episode, so there is nothing to compile']);
  }
  const episodes: EpisodeRead[] = [];
  const notes: string[] = [];
  for (const node of nodes) {
    const show = showFolderOf(request.state, node.id);
    const read = show === undefined ? { meta: {} as ShowMeta, notices: [] as readonly string[] } : readShowMeta(show.showMeta);
    const parsed = parseEpisode(getBody(request.state, node.id), {
      show: read.meta,
      codex: request.state.manifest.codex ?? [],
    });
    episodes.push({ node, parsed, show: read.meta });
    notes.push(...read.notices.map((note) => `"${node.title}": ${note}`));
    notes.push(...parsed.notices.map((notice) => `"${node.title}" line ${notice.line}: ${notice.message}`));
  }
  return { episodes, notes };
}

/** Seconds as `mm:ss` (`h:mm:ss` past an hour): the timestamp shape YouTube chapter lines and the show notes share. */
function clockTime(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(r)}` : `${two(m)}:${two(r)}`;
}

/** A speakable line with its segment, in episode order; text lines take no row in any of these formats. */
function speakableLines(parsed: ParsedEpisode): { readonly segment: ScriptSegment; readonly line: ScriptLine }[] {
  const out: { segment: ScriptSegment; line: ScriptLine }[] = [];
  for (const segment of parsed.segments) {
    for (const line of segment.lines) {
      if (line.kind !== 'text') out.push({ segment, line });
    }
  }
  return out;
}

/** How many speakable lines the selection's episodes hold, for the counts the compile reports. */
function speakableCount(episodes: readonly EpisodeRead[]): number {
  return episodes.reduce((sum, ep) => sum + speakableLines(ep.parsed).length, 0);
}

/** Words of the speakable lines, for the counts. */
function speakableWords(episodes: readonly EpisodeRead[]): number {
  return episodes.reduce((sum, ep) => sum + speakableLines(ep.parsed).reduce((s, { line }) => s + line.words, 0), 0);
}

/**
 * The name a file takes: the compile's base plus what the artifact is and its extension, and the episode's title when
 * a selection holds more than one, so two episodes never write to one name.
 */
function episodeFileName(base: string, what: string, ext: string, episodes: readonly EpisodeRead[], ep: EpisodeRead): string {
  if (episodes.length === 1) return `${base} (${what}).${ext}`;
  // Two episodes may share a title; its node id keeps each file's name its own.
  const title =
    episodes.filter((other) => other.node.title === ep.node.title).length > 1
      ? `${ep.node.title} ${ep.node.id}`
      : ep.node.title;
  return `${base} (${fileStem(title)}, ${what}).${ext}`;
}

/**
 * The complete name list made distinct. A real title can still equal the `title id` spelling a
 * duplicate got, so a name that survives `episodeFileName` colliding gets a ` (2)` before its
 * extension — the first use keeps the clean name.
 */
function distinctFileNames(files: MediaFile[]): MediaFile[] {
  const seen = new Set<string>();
  const nextSuffix = new Map<string, number>();
  return files.map((file) => {
    const key = file.name.toLowerCase();
    let name = file.name;
    if (seen.has(key)) {
      const dot = name.lastIndexOf('.');
      let n = nextSuffix.get(key) ?? 2;
      do {
        name = `${file.name.slice(0, dot)} (${n++})${file.name.slice(dot)}`;
      } while (seen.has(name.toLowerCase()));
      nextSuffix.set(key, n);
    }
    seen.add(name.toLowerCase());
    return name === file.name ? file : { ...file, name };
  });
}

/** The episode's display title: its `#` heading when it named one — a bare `#` parses to `''`. */
function episodeTitle(ep: EpisodeRead): string {
  return ep.parsed.title !== undefined && ep.parsed.title.trim() !== '' ? ep.parsed.title : ep.node.title;
}

/**
 * YouTube's chapter gates (av-script.md §5): the first chapter at `00:00`, at least three chapters, at least 10 s
 * between them. The chapter lines come out only when every gate holds; the failure names the gate that did not,
 * for the compile log.
 */
function youtubeChapters(ep: EpisodeRead): { readonly lines: readonly string[]; readonly failure?: string } {
  const chapters: { at: number; title: string }[] = [];
  const skipped: string[] = [];
  for (const segment of ep.parsed.segments) {
    if (segment.startSec === undefined) {
      if (segment.lines.length > 0 || segment.cues.length > 0) skipped.push(segment.title);
      continue;
    }
    chapters.push({ at: segment.startSec, title: segment.title !== '' ? segment.title : episodeTitle(ep) });
  }
  if (skipped.length > 0) {
    return { lines: [], failure: `untimed segments have no timestamp (${skipped.map((t) => `"${t || 'the opening'}"`).join(', ')}), so the chapter list cannot cover them` };
  }
  const first = chapters[0];
  if (first === undefined || first.at !== 0) {
    return { lines: [], failure: 'the first chapter is not at 00:00' };
  }
  if (chapters.length < 3) {
    return { lines: [], failure: `fewer than three chapters (${chapters.length}); YouTube needs at least three` };
  }
  for (let i = 1; i < chapters.length; i += 1) {
    const prev = chapters[i - 1];
    const next = chapters[i];
    if (next !== undefined && prev !== undefined && next.at - prev.at < 10) {
      return { lines: [], failure: `"${prev.title}" and "${next.title}" are under 10 s apart; YouTube needs at least 10 s` };
    }
  }
  return { lines: chapters.map((c) => `${clockTime(c.at)} ${c.title}`) };
}

/**
 * The show notes (av-script.md §5): the show's own description, then the episode's segments as a timestamped list,
 * then the YouTube-shaped chapter lines when that platform's gates hold — the description a listener pastes into an
 * episode page. An untimed segment lists `(untimed)` where its time would be.
 */
function showNotesOutput(request: MediaRequest): MediaOutput {
  const { episodes, notes: parseNotes } = readEpisodes(request, 'show-notes');
  const notes = [...parseNotes];
  const files: MediaFile[] = [];
  for (const ep of episodes) {
    const out: string[] = [`# ${episodeTitle(ep)}`, ''];
    if (typeof ep.show.description === 'string' && ep.show.description.trim() !== '') {
      out.push(ep.show.description.trim(), '');
    }
    for (const segment of ep.parsed.segments) {
      const title = segment.title !== '' ? segment.title : 'Opening';
      out.push(`- ${segment.startSec === undefined ? '(untimed)' : clockTime(segment.startSec)} ${title}`);
    }
    const chapters = youtubeChapters(ep);
    if (chapters.failure !== undefined) {
      notes.push(`"${ep.node.title}": no YouTube chapter lines — ${chapters.failure}`);
    } else {
      out.push('', '## Chapters', '', ...chapters.lines);
    }
    files.push({ name: episodeFileName(request.base, 'show notes', 'md', episodes, ep), mimeType: 'text/markdown;charset=utf-8', text: out.join('\n') + '\n' });
  }
  return { files: distinctFileNames(files), blockCount: speakableCount(episodes), chapterCount: 0, sceneCount: episodes.length, wordCount: speakableWords(episodes), skippedDocs: [], notes };
}

/** A speaker label as a reader sees it: the codex entry's display name when the speaker resolved to one, else the name as typed. */
function speakerName(request: MediaRequest, line: ScriptLine): string {
  const speaker = line.speaker ?? line.label ?? '';
  const entry = (request.state.manifest.codex ?? []).find((e) => e.id === speaker);
  return entry?.name ?? speaker;
}

/**
 * The transcript (av-script.md §5): the speaker's display name and the text, segment by segment, narration set apart
 * in italics. No cues and no timings — a transcript is for reading.
 */
function transcriptOutput(request: MediaRequest): MediaOutput {
  const { episodes, notes } = readEpisodes(request, 'transcript-md');
  const files: MediaFile[] = [];
  for (const ep of episodes) {
    const out: string[] = [`# ${episodeTitle(ep)}`];
    for (const segment of ep.parsed.segments) {
      if (segment.title !== '') out.push('', `## ${segment.title}`);
      for (const line of segment.lines) {
        if (line.kind === 'text') continue;
        out.push('', line.kind === 'narration' ? `_${line.text}_` : `**${speakerName(request, line)}:** ${line.text}`);
      }
    }
    files.push({ name: episodeFileName(request.base, 'transcript', 'md', episodes, ep), mimeType: 'text/markdown;charset=utf-8', text: out.join('\n') + '\n' });
  }
  return { files: distinctFileNames(files), blockCount: speakableCount(episodes), chapterCount: 0, sceneCount: episodes.length, wordCount: speakableWords(episodes), skippedDocs: [], notes };
}

/** One text line wrapped to `width` columns on word boundaries; a word longer than the width keeps its own line. */
function wrapLine(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter((w) => w !== '');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (current === '') {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== '') lines.push(current);
  return lines;
}

/**
 * The teleprompter (av-script.md §5): speech and narration only — cues and headings stripped, labels gone, one line
 * per breath at the recipe's wrap width (`teleprompterWidth`, the compile's default when unset), a blank line between
 * the script's lines.
 */
function teleprompterOutput(request: MediaRequest): MediaOutput {
  const { episodes, notes } = readEpisodes(request, 'teleprompter');
  const width = request.teleprompterWidth ?? TELEPROMPTER_WIDTH_DEFAULT;
  const files: MediaFile[] = episodes.map((ep) => ({
    name: episodeFileName(request.base, 'teleprompter', 'txt', episodes, ep),
    mimeType: 'text/plain;charset=utf-8',
    text: speakableLines(ep.parsed).map(({ line }) => wrapLine(line.text, width).join('\n')).join('\n\n') + '\n',
  }));
  return { files: distinctFileNames(files), blockCount: speakableCount(episodes), chapterCount: 0, sceneCount: episodes.length, wordCount: speakableWords(episodes), skippedDocs: [], notes };
}

/* ------------------------------------------------------------------ *
 * The AV script's captions and chapters (av-script.md §5)
 * ------------------------------------------------------------------ */

/** Milliseconds as `hh:mm:ss.ttt` with the period separator WebVTT requires (av-script.md §5). */
function vttTime(ms: number): string {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const t = ms % 1000;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(h)}:${two(m)}:${two(s)}.${String(t).padStart(3, '0')}`;
}

/**
 * WebVTT cue markup: `&`, `<` and `>` carry character references, so speech text and speaker names cannot close the
 * voice span or the cue early (a literal `</v>` in a line would otherwise split the cue).
 */
function vttEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The WebVTT captions (av-script.md §5): one cue per speech line, timed from the durations §4 resolved, each speaker
 * in the standardised `<v Speaker>` voice span. A line with no duration — nothing declared and nothing estimated —
 * takes no cue and is named in the log, since a cue without times is one a player drops.
 */
function vttOutput(request: MediaRequest): MediaOutput {
  const { episodes, notes: parseNotes } = readEpisodes(request, 'vtt');
  const notes = [...parseNotes];
  const files: MediaFile[] = [];
  let cueCount = 0;
  let wordCount = 0;
  for (const ep of episodes) {
    const cues: string[] = [];
    // Cues must not overlap: a start rounded down to the millisecond can land inside the previous cue's
    // rounded-up end — two consecutive sub-millisecond lines would otherwise share a timestamp.
    let prevEndMs = 0;
    for (const segment of ep.parsed.segments) {
      let at = segment.startSec ?? 0;
      for (const line of segment.lines) {
        if (line.kind === 'text') continue;
        if (line.durationSec === undefined) {
          notes.push(`"${ep.node.title}" line ${line.line}: no duration, so it takes no cue`);
          continue;
        }
        // Quantized to milliseconds here, not inside vttTime: a positive duration shorter than 1 ms would give
        // a cue whose end is not after its start, which a player drops — so the interval is at least 1 ms.
        const startMs = Math.max(prevEndMs, Math.round(at * 1000));
        // The end is measured from the clamped start: the parser rounds a segment's start to hundredths
        // while keeping the line's finer duration, so `at + duration` would shorten this cue at a boundary.
        const endMs = Math.max(startMs + 1, Math.round(startMs + line.durationSec * 1000));
        // The clock advances on the declared duration even when the cue cannot be written — a line after
        // one whose duration overflows sits at a time a timestamp cannot name either, and takes no cue.
        at += line.durationSec;
        // An unbounded `[Ns]` duration reaches `Infinity`; a duration past safe millisecond precision turns
        // `startMs + 1` back into `startMs`; either would write a timestamp that is not one.
        if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || endMs <= startMs) {
          notes.push(`"${ep.node.title}" line ${line.line}: its timing overflows a WebVTT timestamp, so it takes no cue`);
          continue;
        }
        prevEndMs = endMs;
        cues.push(`${vttTime(startMs)} --> ${vttTime(endMs)}\n<v ${vttEscape(speakerName(request, line))}>${vttEscape(line.text)}</v>`);
        cueCount += 1;
        wordCount += line.words;
      }
    }
    if (cues.length === 0) {
      notes.push(`"${ep.node.title}": no speakable line could be written as a caption, so it writes no captions document`);
      continue;
    }
    files.push({
      name: episodeFileName(request.base, 'captions', 'vtt', episodes, ep),
      mimeType: 'text/vtt;charset=utf-8',
      text: `WEBVTT\n\n${cues.join('\n\n')}\n`,
    });
  }
  if (files.length === 0) {
    throw new MediaRefusedError('vtt', [
      'no episode in the selection holds a cue whose timing writes a caption, so there is nothing to compile',
      ...notes,
    ]);
  }
  return { files: distinctFileNames(files), blockCount: cueCount, chapterCount: 0, sceneCount: episodes.length, wordCount, skippedDocs: [], notes };
}

/**
 * The Podcasting 2.0 chapters document (av-script.md §5): `application/json+chapters`, `startTime`, `title` and
 * `endTime` per segment, in seconds. An untimed segment takes no chapter and is named in the log.
 */
function chaptersJsonOutput(request: MediaRequest): MediaOutput {
  const { episodes, notes: parseNotes } = readEpisodes(request, 'chapters-json');
  const notes = [...parseNotes];
  const files: MediaFile[] = [];
  let chapterCount = 0;
  for (const ep of episodes) {
    const chapters: { startTime: number; title: string; endTime: number }[] = [];
    for (const segment of ep.parsed.segments) {
      if (segment.startSec === undefined || segment.durationSec === undefined) {
        notes.push(`"${ep.node.title}": segment "${segment.title || 'the opening'}" is untimed, so it takes no chapter`);
        continue;
      }
      // A chapter needs a real interval: a `[0.0004s]` duration rounds to zero at centisecond precision, and a
      // non-finite start or end — a segment after one whose duration overflowed — serializes as `null`.
      const endSec = segment.startSec + segment.durationSec;
      if (!Number.isFinite(segment.startSec) || !Number.isFinite(endSec) || endSec <= segment.startSec) {
        notes.push(`"${ep.node.title}": segment "${segment.title || 'the opening'}" has no positive finite duration, so it takes no chapter`);
        continue;
      }
      chapters.push({
        startTime: segment.startSec,
        title: segment.title !== '' ? segment.title : episodeTitle(ep),
        endTime: endSec,
      });
    }
    chapterCount += chapters.length;
    if (chapters.length === 0) {
      notes.push(`"${ep.node.title}": no segment could be written as a chapter, so it writes no chapters document`);
      continue;
    }
    files.push({
      name: episodeFileName(request.base, 'chapters', 'json', episodes, ep),
      mimeType: 'application/json+chapters',
      text: JSON.stringify({ version: '1.2.0', chapters }, null, 2) + '\n',
    });
  }
  if (chapterCount === 0) {
    throw new MediaRefusedError('chapters-json', [
      'no episode in the selection holds a segment whose timing writes a chapter, so there is nothing to compile',
      ...notes,
    ]);
  }
  const wordCount = episodes.reduce((sum, ep) => sum + speakableLines(ep.parsed).reduce((s, { line }) => s + line.words, 0), 0);
  return { files: distinctFileNames(files), blockCount: chapterCount, chapterCount: 0, sceneCount: episodes.length, wordCount, skippedDocs: [], notes };
}

/**
 * A shot with no metadata on record lists with every column but its number blank, and the renderer writes it so. The
 * log says so, because a shot the writer filled in and the store did not keep looks the same as one nobody filled in.
 */
function bareShotNotes(request: MediaRequest, consequence = 'its columns are blank'): string[] {
  const shots = shotsInBinderOrder(request.state, request.includeRootIds);
  const numbers = exportNumbers(shots);
  return shots
    .filter((node) => {
      const raw = shotFieldOf(node);
      return raw === undefined || raw === null;
    })
    .map((node) => `shot ${numbers.get(node.id) ?? 0}: no shot metadata is on record, so ${consequence}`);
}

/* ------------------------------------------------------------------ *
 * The production format: the contact sheet (storyboard.md §6)
 * ------------------------------------------------------------------ */

/** The header the contact sheet prints on each page, filled from the template variables (storyboard.md §6). */
export const CONTACT_SHEET_HEADER = '{project} — {storyboard} — {date}';

/**
 * Whether a stored picture can be drawn on the sheet: PNG and JPEG are embedded, and a WebP when the compile can transcode it
 * (the bytes decide that at draw time, not the name); a WebP without a transcoder and a missing picture show the caption.
 */
function sheetImageStatus(assets: ReadonlyMap<string, AssetRecord>, assetId: string, canTranscode: boolean): SheetImageStatus {
  const record = assets.get(assetId);
  if (record === undefined) {
    return { drawn: false, note: `image ${assetId} is not in assets/, so its cards show the caption` };
  }
  if (!canTranscode && /\.webp$/i.test(record.fileName)) {
    return { drawn: false, note: `image ${assetId} is a WebP file, which the PDF cannot embed, so its cards show the caption` };
  }
  return { drawn: true };
}

/**
 * The contact sheet as a PDF: a grid of shot cards in binder order, each with its picture, number chip, spec row and action
 * lines, paginated on A4 or US Letter (storyboard.md §6). The page plan is made here, synchronously, so the gate (a selection
 * with no shot) refuses before anything is reserved; the picture bytes are read and the PDF is drawn when the file renders.
 */
function contactSheetOutput(request: MediaRequest): MediaOutput {
  const shots = shotsInBinderOrder(request.state, request.includeRootIds);
  if (shots.length === 0) {
    throw new MediaRefusedError('contact-sheet-pdf', ['the selection holds no shot, so there is no contact sheet to draw']);
  }
  const pageSize = request.pageSize ?? 'A4';
  const paper = request.paperFrames === true;
  const planned = planContactSheet(request.state, request.includeRootIds, (assetId) => sheetImageStatus(request.assets, assetId, request.transcodePicture !== undefined), {
    pageSize,
    headerTemplate: CONTACT_SHEET_HEADER,
    project: request.title,
    date: request.date,
    ...(paper ? { paperFrames: true } : {}),
  });
  const readAsset = request.readAsset;
  // The contact sheet is a visual document, so its emoji are in colour unless the recipe says otherwise. A host with no colour file
  // keeps the black-and-white sheet it always wrote, and says so only when the recipe asked for colour.
  const colour = (request.colourEmoji ?? colourEmojiDefault('contact-sheet-pdf')) && (request.loadColourEmoji !== undefined || request.colourEmoji === true);
  const notes = [...planned.notes];
  if (readAsset === undefined && planned.pictures.size > 0) {
    notes.push('contact sheet: this compile cannot read the pictures, so every card shows its caption');
  }
  const pages = planned.plan.pages.length;
  notes.push(`contact sheet: ${pages} ${pages === 1 ? 'page' : 'pages'} of ${planned.plan.cardsPerPage} shots each, ${pageSize}`);
  if (paper) notes.push('contact sheet: paper frames, so each card is an empty frame to draw in and no picture is drawn');
  const at = new Date(request.at ?? Date.now());
  const title = planned.plan.pages[0]?.title.text ?? request.title;
  return {
    files: [
      {
        name: `${request.base} (${paper ? 'paper frames' : 'contact sheet'}).pdf`,
        mimeType: PDF_MIME,
        bytes: () =>
          drawContactSheet({
            plan: planned.plan,
            pictures: readAsset === undefined ? new Map() : planned.pictures,
            readPicture: async (assetId) => {
              const record = request.assets.get(assetId);
              if (readAsset === undefined || record === undefined) return null;
              return readAsset(`assets/${record.fileName}`);
            },
            title,
            ...(request.author.trim() === '' ? {} : { author: request.author }),
            ...(request.loadFallbackFont === undefined ? {} : { loadFallbackFont: request.loadFallbackFont }),
            ...(request.loadBoldFallbackFont === undefined ? {} : { loadBoldFallbackFont: request.loadBoldFallbackFont }),
            ...(request.loadEmojiFont === undefined ? {} : { loadEmojiFont: request.loadEmojiFont }),
            ...(colour ? { colourEmoji: true } : {}),
            ...(colour && request.loadColourEmoji !== undefined ? { loadColourEmoji: request.loadColourEmoji } : {}),
            ...(request.loadArabicFont === undefined ? {} : { loadArabicFont: request.loadArabicFont }),
            ...(request.loadHebrewFont === undefined ? {} : { loadHebrewFont: request.loadHebrewFont }),
            ...(request.loadIndicFonts === undefined ? {} : { loadIndicFonts: request.loadIndicFonts }),
            ...(request.transcodePicture === undefined ? {} : { transcodePicture: request.transcodePicture }),
            ...(request.language === undefined ? {} : { language: request.language }),
            at,
          }),
      },
    ],
    blockCount: shots.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [...notes, ...(paper ? [] : bareShotNotes(request, 'its card shows its number and "No image", with no camera details or action'))],
  };
}

/**
 * The comic as a PDF (comics.md §5): one PDF page per comic page of the selection, at trim plus bleed. The pages are read here, so
 * the gate (a selection with no comic page, or with pages of two comics) refuses before anything is reserved; the pictures are read
 * and the PDF is drawn when the file renders.
 */
function comicPdfOutput(request: MediaRequest): MediaOutput {
  const selected = selectComic(request.state, request.includeRootIds, request.title);
  if (!selected.ok) throw new MediaRefusedError('comic-pdf', selected.reasons);
  const { notes: bookNotes } = selected.comic;
  const book =
    request.readingDirection === undefined
      ? selected.comic.book
      : { ...selected.comic.book, settings: { ...selected.comic.book.settings, readingDirection: request.readingDirection } };
  const paper = request.paperFrames === true;
  const readAsset = request.readAsset;
  const notes = [...bookNotes];
  const hasPictures = book.pages.some((entry) => entry.page.panels.some((panel) => panel.assetId !== undefined));
  if (!paper && readAsset === undefined && hasPictures) {
    notes.push('comic PDF: this compile cannot read the pictures, so every panel is drawn as a grey frame');
  }
  const at = new Date(request.at ?? Date.now());
  return {
    files: [
      {
        name: `${request.base} (${paper ? 'comic paper frames' : 'comic'}).pdf`,
        mimeType: PDF_MIME,
        // Loaded on demand so the comic renderer and its lettering stay out of the app's first download.
        bytes: async () => {
          const { drawComicPdf } = await import('./render-comic-pdf.js');
          return drawComicPdf({
            book,
            readPicture: async (assetId) => {
              const record = request.assets.get(assetId);
              if (readAsset === undefined || record === undefined) return null;
              return readAsset(`assets/${record.fileName}`);
            },
            title: book.title,
            ...(request.author.trim() === '' ? {} : { author: request.author }),
            at,
            mode: paper ? 'paper-frame' : 'full-art',
            ...(request.bleed === undefined ? {} : { bleed: request.bleed }),
            ...(request.cropMarks === undefined ? {} : { cropMarks: request.cropMarks }),
            ...(request.loadComicFont === undefined ? {} : { loadComicFont: request.loadComicFont }),
            ...(request.loadFallbackFont === undefined ? {} : { loadFallbackFont: request.loadFallbackFont }),
            ...(request.loadEmojiFont === undefined ? {} : { loadEmojiFont: request.loadEmojiFont }),
            ...(request.loadArabicFont === undefined ? {} : { loadArabicFont: request.loadArabicFont }),
            ...(request.loadHebrewFont === undefined ? {} : { loadHebrewFont: request.loadHebrewFont }),
            ...(request.loadIndicFonts === undefined ? {} : { loadIndicFonts: request.loadIndicFonts }),
            ...(request.transcodePicture === undefined ? {} : { transcodePicture: request.transcodePicture }),
            ...(request.language === undefined ? {} : { language: request.language }),
          });
        },
      },
    ],
    blockCount: book.pages.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes,
  };
}

const comicCbzOutput = (request: MediaRequest): MediaOutput => comicRasterOutput(request, 'cbz');
const comicEpubOutput = (request: MediaRequest): MediaOutput => comicRasterOutput(request, 'comic-epub');

/**
 * The comic's two raster formats (comics.md §5, D12): the CBZ, and the fixed-layout EPUB made from the same page pictures. A host with no
 * canvas has no `rasterizeComic` and is refused first of all, before the selection is read or a name is reserved, so nothing is written; the
 * gates that follow are the comic PDF's (a selection with no page, or with pages of two comics), and an EPUB's own (a persistent identifier).
 * The pages are drawn when the file renders, in the queue, one at a time.
 */
function comicRasterOutput(request: MediaRequest, format: 'cbz' | 'comic-epub'): MediaOutput {
  const rasterizer = request.rasterizeComic;
  if (rasterizer === undefined) throw new ComicRasterUnavailableError();
  const label = format === 'cbz' ? 'comic CBZ' : 'comic EPUB';
  const selected = selectComic(request.state, request.includeRootIds, request.title, label);
  if (!selected.ok) throw new MediaRefusedError(format, selected.reasons);
  const identifier = request.identifier?.trim() ?? '';
  if (format === 'comic-epub' && identifier === '') throw new NoPersistentIdentifierError();
  const book =
    request.readingDirection === undefined
      ? selected.comic.book
      : { ...selected.comic.book, settings: { ...selected.comic.book.settings, readingDirection: request.readingDirection } };
  const notes = [...selected.comic.notes];
  const readAsset = request.readAsset;
  if (readAsset === undefined && book.pages.some((entry) => entry.page.panels.some((panel) => panel.assetId !== undefined))) {
    notes.push(`${label}: this compile cannot read the pictures, so every panel is drawn as a grey frame`);
  }
  const language = request.language?.trim() ?? '';
  if (format === 'comic-epub' && language === '') {
    notes.push('comic EPUB: the project has no language on record, so dc:language is "en" (set one in the project panel)');
  }
  const at = new Date(request.at ?? Date.now());
  const direction = book.settings.readingDirection;
  return {
    files: [
      {
        name: `${request.base} (comic).${format === 'cbz' ? 'cbz' : 'epub'}`,
        mimeType: format === 'cbz' ? CBZ_MIME : EPUB_MIME,
        bytes: async () => {
          const signal = request.comicRasterSignal?.();
          const raster = await rasterizeComicBook({
            rasterizer,
            settings: book.settings,
            pages: book.pages,
            language: language === '' ? 'en' : language,
            readPicture: async (assetId) => {
              const record = request.assets.get(assetId);
              if (readAsset === undefined || record === undefined) return null;
              return readAsset(`assets/${record.fileName}`);
            },
            ...(signal === undefined ? {} : { signal }),
          });
          const first = raster.pages[0];
          const summary = `${label}: ${raster.pages.length} ${raster.pages.length === 1 ? 'page' : 'pages'} as JPEG, ${first?.height ?? 0} px tall${direction === 'rtl' ? ', right to left' : ''}`;
          // Loaded on demand, so the writers stay out of the app's first download.
          if (format === 'cbz') {
            const { renderCbz } = await import('./render-cbz.js');
            const contents = await renderCbz({
              title: book.title,
              ...(request.title.trim() === '' ? {} : { series: request.title }),
              ...(request.author.trim() === '' ? {} : { author: request.author }),
              ...(language === '' ? {} : { language }),
              readingDirection: direction,
              pages: raster.pages,
              mtime: at,
            });
            return { contents, notes: [summary, ...raster.notes] };
          }
          const { renderComicEpub } = await import('./render-comic-epub.js');
          const contents = await renderComicEpub({
            title: book.title,
            author: request.author,
            language: language === '' ? 'en' : language,
            identifier: identifierUrn(identifier),
            modified: at.toISOString().replace(/\.\d{3}Z$/, 'Z'),
            mtime: at,
            readingDirection: direction,
            pages: raster.pages.map((page, index) => ({ raster: page, page: (book.pages[index] as ComicPdfPageInput).page })),
          });
          return { contents, notes: [summary, ...raster.notes] };
        },
      },
    ],
    blockCount: book.pages.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes,
  };
}

/* ------------------------------------------------------------------ *
 * The AI-video format: the prompt pack (video-prompt-pack.md §5)
 * ------------------------------------------------------------------ */

/**
 * The script text a shot covers, each range labelled with its scene's title. The text is the anchor's captured
 * text: the pack does not re-resolve the anchor against the current body (edit-anchors.md §3 owns that).
 */
function coveredOf(state: ProjectState, dialogue: readonly DialogueCoverage[] | undefined): CoveredScript[] {
  return (dialogue ?? []).map((coverage) => ({ label: titleOf(state, coverage.docId), text: coverage.anchor.exact }));
}

/**
 * The stored prompt records of one shot, kept when they have the shape the pack reads. A record that does not
 * is left out and named in the notes, so a hand-edited value cannot reach the vendor mapping as a crash.
 */
function vendorRecordsOf(raw: readonly unknown[] | undefined, shotId: string, notes: string[]): VideoShotRef[] {
  const records: VideoShotRef[] = [];
  for (const item of raw ?? []) {
    if (isPlainObject(item) && typeof item.vendor === 'string' && typeof item.mode === 'string' && isPlainObject(item.prompt)) {
      records.push({ ...item, references: Array.isArray(item.references) ? item.references : [] } as unknown as VideoShotRef);
    } else {
      notes.push(`shot ${shotId}: a prompt record that is not in the prompt pack's shape was left out`);
    }
  }
  return records;
}

/** The storyboard the pack reads, built from the project: the selected shots, the tree, the codex and the assets. */
function storyboardOf(request: MediaRequest, notes: string[]): StoryboardSnapshot {
  const shots = selectedNodes(request.state, request.includeRootIds)
    .filter((node) => isShotNode(node))
    .map((node): ShotNode => {
      const read = readShotMeta(shotFieldOf(node));
      const shotSize = read.meta.shotSize ?? unknownString(read.unknownValues.shotSize);
      const cameraAngle = read.meta.cameraAngle ?? unknownString(read.unknownValues.cameraAngle);
      const cameraMovement = read.meta.cameraMovement ?? unknownString(read.unknownValues.cameraMovement);
      return {
        id: node.id,
        covered: coveredOf(request.state, read.meta.dialogue),
        vendorRefs: vendorRecordsOf(read.meta.vendorRefs, node.id, notes),
        ...(read.meta.action === undefined ? {} : { action: read.meta.action }),
        ...(read.meta.imageAlt === undefined ? {} : { imageAlt: read.meta.imageAlt }),
        ...(shotSize === undefined ? {} : { shotSize }),
        ...(cameraAngle === undefined ? {} : { cameraAngle }),
        ...(cameraMovement === undefined ? {} : { cameraMovement }),
        ...(read.meta.lens === undefined ? {} : { lens: read.meta.lens }),
        ...(read.meta.durationSec === undefined ? {} : { durationSec: read.meta.durationSec }),
      };
    });
  return {
    tree: request.state.manifest.tree,
    shots,
    codex: request.state.manifest.codex ?? [],
    assets: request.assets,
  };
}

function unknownString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * The three pack artifacts, the JSON, the Markdown and the CSV, from one run (video-prompt-pack.md §5). The
 * gate is the pack's own, and it is fail-closed: a run with any error row writes nothing, and the rows are named.
 * A warning does not stop it, and it goes into the log.
 */
function promptPackOutput(request: MediaRequest): MediaOutput {
  const vendor = request.vendor;
  if (vendor === undefined || vendor.trim() === '') {
    throw new MediaRefusedError('promptpack', ['the recipe names no vendor template, and a prompt pack is written for one (its templateId)']);
  }
  const template = templateById(vendor);
  if (template === undefined) {
    throw new MediaRefusedError('promptpack', [
      `"${vendor}" is not an installed vendor template. The installed templates are ${VIDEO_TEMPLATE_IDS.join(', ')}`,
    ]);
  }
  const notes: string[] = [];
  const run = preparePack(storyboardOf(request, notes), vendor);
  if (run.shots.length === 0) {
    throw new MediaRefusedError('promptpack', [`no shot in the selection has a prompt for ${template.displayName} yet`]);
  }
  const json = renderPromptPack(run, 'json');
  const markdown = renderPromptPack(run, 'markdown');
  const csv = renderPromptPack(run, 'csv');
  if (!json.ok || !markdown.ok || !csv.ok) {
    throw new MediaRefusedError(
      'promptpack',
      json.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message),
    );
  }
  return {
    files: [
      { name: fileNameFor(vendor, 'json'), mimeType: JSON_MIME, text: json.text },
      { name: fileNameFor(vendor, 'markdown'), mimeType: 'text/markdown;charset=utf-8', text: markdown.text },
      { name: fileNameFor(vendor, 'csv'), mimeType: CSV_MIME, text: csv.text },
    ],
    blockCount: run.shots.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes: [...notes, ...json.issues.map((issue) => `${issue.severity}: ${issue.message}`)],
  };
}

/* ------------------------------------------------------------------ *
 * The timeline (timeline.md §8): CSV, XLSX, SVG and PDF
 * ------------------------------------------------------------------ */

/** The four renderers' shared input, from the request: the state, the selection and the project language. */
function timelineInputOf(request: MediaRequest): TimelineTableInput & { readonly language?: string } {
  return {
    state: request.state,
    includeRootIds: request.includeRootIds,
    ...(request.language === undefined ? {} : { language: request.language }),
  };
}

/** The gate every timeline format shares: a selection with no scene has no timeline to write. */
function timelineGate(format: string, table: TimelineTable): void {
  if (table.rows.length === 0) {
    throw new MediaRefusedError(format, ['the selection holds no scene, so there is no timeline to write']);
  }
}

/** `timeline-csv` (timeline.md §8): one row per scene in canonical logical order, guarded against formulas. */
function timelineCsvOutput(request: MediaRequest): MediaOutput {
  const table = timelineTable(timelineInputOf(request));
  timelineGate('timeline-csv', table);
  return {
    files: [{ name: `${request.base} (timeline).csv`, mimeType: CSV_MIME, text: timelineCsv(table) }],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.rows.length,
    wordCount: table.model.items.filter((item) => item.kind === 'scene').reduce((sum, item) => sum + item.measure, 0),
    skippedDocs: [],
    notes: [...table.notes],
  };
}

/** `timeline-xlsx` (timeline.md §8): the CSV's rows through the one workbook writer, days as number cells. */
function timelineXlsxOutput(request: MediaRequest): MediaOutput {
  const { sheet, table, notes } = timelineSheet(timelineInputOf(request), request.title);
  timelineGate('timeline-xlsx', table);
  return {
    files: [xlsxFile(`${request.base} (timeline).xlsx`, sheet)],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.rows.length,
    wordCount: table.model.items.filter((item) => item.kind === 'scene').reduce((sum, item) => sum + item.measure, 0),
    skippedDocs: [],
    notes,
  };
}

/** `timeline-svg` (timeline.md §8): the drawn axis as a text SVG, in the project language's direction. */
function timelineSvgOutput(request: MediaRequest): MediaOutput {
  const output = renderTimelineSvg(timelineInputOf(request));
  if (output.chips === 0) {
    throw new MediaRefusedError('timeline-svg', ['the selection holds no scene, so there is no timeline to draw']);
  }
  return {
    files: [{ name: `${request.base} (timeline).svg`, mimeType: SVG_MIME, text: output.svg }],
    blockCount: output.chips,
    chapterCount: 0,
    sceneCount: output.chips,
    wordCount: 0,
    skippedDocs: [],
    notes: [...output.notes],
  };
}

/**
 * `timeline-pdf` (timeline.md §8): the paginated landscape PDF. The plan runs here, so a selection with no scene
 * refuses before anything is reserved; the drawing — and the font it needs — waits for the file's render.
 */
function timelinePdfOutput(request: MediaRequest): MediaOutput {
  const table = timelineTable(timelineInputOf(request));
  timelineGate('timeline-pdf', table);
  const input = timelineInputOf(request);
  const pageSize = request.pageSize ?? 'A4';
  const notes = [...table.notes];
  // Pictures are read only when the recipe asks, and a compile with no way to read them says so instead of drawing frames.
  const readAsset = request.readAsset;
  const thumbnails =
    request.timelinePictures === true && readAsset !== undefined ? { readAsset, process: request.processPicture } : undefined;
  if (request.timelinePictures === true && readAsset === undefined) {
    notes.push('timeline PDF: this compile cannot read the pictures, so no thumbnails are drawn');
  }
  return {
    files: [
      {
        name: `${request.base} (timeline).pdf`,
        mimeType: PDF_MIME,
        bytes: async () => {
          const { drawTimelinePdf } = await import('./render-timeline-pdf.js');
          const drawn = await drawTimelinePdf({
            ...input,
            title: request.title,
            ...(request.author === '' ? {} : { author: request.author }),
            at: new Date(request.at ?? Date.now()),
            pageSize,
            ...(thumbnails === undefined ? {} : { thumbnails }),
            ...(request.loadFallbackFont === undefined ? {} : { loadFallbackFont: request.loadFallbackFont }),
            ...(request.loadEmojiFont === undefined ? {} : { loadEmojiFont: request.loadEmojiFont }),
            ...(request.loadArabicFont === undefined ? {} : { loadArabicFont: request.loadArabicFont }),
            ...(request.loadHebrewFont === undefined ? {} : { loadHebrewFont: request.loadHebrewFont }),
            ...(request.loadIndicFonts === undefined ? {} : { loadIndicFonts: request.loadIndicFonts }),
          });
          return { contents: drawn.contents, notes: drawn.notes };
        },
      },
    ],
    blockCount: table.rows.length,
    chapterCount: 0,
    sceneCount: table.rows.length,
    wordCount: table.model.items.filter((item) => item.kind === 'scene').reduce((sum, item) => sum + item.measure, 0),
    skippedDocs: [],
    notes,
  };
}

/* ------------------------------------------------------------------ *
 * The podcast feed (`podcast-rss`, av-script.md §5)
 * ------------------------------------------------------------------ */

/**
 * The podcast feed: one file for the selection's episodes, RSS 2.0 with the itunes and podcastindex namespaces.
 * The channel is the episodes' single show — a selection spanning more than one show is refused, as is one with
 * no episode, since the other media formats refuse an empty read.
 */
function podcastRssOutput(request: MediaRequest): MediaOutput {
  const nodes = selectedNodes(request.state, request.includeRootIds).filter((node) => isEpisodeDocument(node));
  if (nodes.length === 0) {
    throw new MediaRefusedError('podcast-rss', ['the selection holds no episode, so there is nothing to compile']);
  }
  const shows = new Map<string | undefined, ReturnType<typeof showFolderOf>>();
  for (const node of nodes) {
    const show = showFolderOf(request.state, node.id);
    shows.set(show?.id, show);
  }
  if (shows.size > 1) {
    const names = [...shows.values()].map((show) => (show === undefined ? 'no show folder' : `"${show.title}"`)).join(' and ');
    throw new MediaRefusedError('podcast-rss', [`the selection's episodes sit in more than one show (${names}) — a feed is one show's channel, so compile one show's episodes at a time`]);
  }
  const notes: string[] = [];
  const episodes: PodcastEpisode[] = [];
  for (const node of nodes) {
    const show = showFolderOf(request.state, node.id);
    const showRead = show === undefined ? { meta: {} as ShowMeta, notices: [] as readonly string[] } : readShowMeta(show.showMeta);
    const metaRead = readEpisodeMeta(node.episodeMeta);
    const parsed = parseEpisode(getBody(request.state, node.id), {
      show: showRead.meta,
      codex: request.state.manifest.codex ?? [],
    });
    notes.push(...showRead.notices.map((note) => `"${node.title}": ${note}`));
    notes.push(...metaRead.notices.map((note) => `"${node.title}": ${note}`));
    notes.push(...parsed.notices.map((notice) => `"${node.title}" line ${notice.line}: ${notice.message}`));
    episodes.push({
      docId: node.id,
      title: node.title,
      ...(node.publish === undefined ? {} : { publish: node.publish }),
      durationSec: parsed.totals.seconds,
      meta: metaRead.meta,
    });
  }
  const firstShow = shows.values().next().value;
  const channelRead = firstShow === undefined ? { meta: {} as ShowMeta, notices: [] as readonly string[] } : readShowMeta(firstShow.showMeta);
  notes.push(...channelRead.notices.map((note) => `"${firstShow!.title}": ${note}`));
  const description = channelRead.meta.description ?? (firstShow !== undefined && firstShow.synopsis !== '' ? firstShow.synopsis : undefined);
  if (channelRead.meta.link === undefined) {
    throw new MediaRefusedError('podcast-rss', ['the show names no home link — RSS 2.0 needs the channel\'s <link>, so set one on the show (script.setShowMeta) and compile again']);
  }
  let language = channelRead.meta.language ?? request.language;
  const wellFormed = (tag: string | undefined): tag is string => {
    try { new Intl.Locale(tag as string); return true; } catch { return false; }
  };
  if (language !== undefined && !wellFormed(language)) {
    notes.push(`language ${JSON.stringify(language)} is not a well-formed tag, so the channel's <language> falls back to the project's language`);
    language = wellFormed(request.language) ? request.language : undefined;
  }
  const rendered = renderPodcastRss({
    channel: {
      ...(firstShow === undefined ? {} : { id: firstShow.id }),
      title: channelRead.meta.feedTitle ?? firstShow?.title ?? request.title,
      ...(description === undefined ? {} : { description }),
      ...(language === undefined ? {} : { language }),
      ...(channelRead.meta.link === undefined ? {} : { link: channelRead.meta.link }),
      ...(channelRead.meta.category === undefined ? {} : { category: channelRead.meta.category }),
      ...(channelRead.meta.explicit === undefined ? {} : { explicit: channelRead.meta.explicit }),
      ...(channelRead.meta.fundingUrl === undefined ? {} : { fundingUrl: channelRead.meta.fundingUrl }),
      hasArtwork: channelRead.meta.imageAssetId !== undefined,
    },
    episodes,
  });
  return {
    files: [{ name: `${request.base}.rss.xml`, mimeType: 'application/rss+xml', text: rendered.xml }],
    blockCount: episodes.length,
    chapterCount: 0,
    sceneCount: episodes.length,
    wordCount: 0,
    skippedDocs: [],
    notes: [...notes, ...rendered.notes],
  };
}
