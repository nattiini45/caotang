/**
 * The exporter — [exporter.md §4](../../../docs/architecture/exporter.md), and the port the bus's `export.compile`
 * and `export.compileSelection` call. It compiles the prose formats (Markdown, plain text, DOCX, EPUB) and the
 * media-track formats (screenplay Fountain, FDX and PDF, the dialogue table and compiled Ink, the shot list and the
 * video prompt pack — the one-source compile, see `media.ts`).
 *
 * Two entry points share one plan, so they cannot disagree about what a compile is:
 *
 * - {@link ExporterService.compile} is the §4 API. It runs stages 1–3 and returns the blob (or blobs) for a
 *   download. It writes nothing.
 * - {@link ExporterService.commandPort} is what the bus calls. It runs stages 1–2 synchronously (the digest, the
 *   output names, and every media gate), then queues stages 3–4 behind the apply (see `emit.ts` for why it is a
 *   queue). It writes `exports/`.
 *
 * Both build their plan with the same function and render through the same dispatcher inside
 * {@link createExporter}, so the blob a user downloads and the file the bus writes are produced by one code path.
 * The media renderers are synchronous, so a media compile renders inside the plan and its gates refuse before
 * anything is reserved; the DOCX and EPUB renderers and the PDF's font are dynamically imported, so those files render in the queue.
 */

import { ApplyRefusal, DEFAULT_RECIPE_NAME, type CommandError } from '@caotang/bus';
import { ArtifactNotFoundError, EXPORTS_DIR, FIXED_ROOT_IDS, identifierUrn, type ArtifactFs, type ProjectState } from '@caotang/store';
import { PDF_MIME, type PdfFontLoaders } from '@caotang/screenplay';
import type { AssetRecord } from '@caotang/video-prompt-pack';
import type { ComicLetteringFontLoader, FontLoader } from '@caotang/pdf-fonts';
import { extensionOfMime, isAssetId, planPicture, finishPassthrough, sniffPicture, PictureRefusal, type ProcessPicture, type PictureBytes } from '@caotang/pictures';
import type { PictureTranscoder } from './render-contact-sheet.js';
import type { IndicFontLoaders } from './indic-font.js';
import { CBZ_MIME, type ComicRasterizer } from './comic-raster.js';
import { parseProse, type ImageRef } from './prose.js';
import { figureSourcesOf, formatBytes, resolveFigures, usedAssetFilesOf, type FigureHost, type FigurePack, type FigureRecord } from './figures.js';
import { copySpec, docxSpec, epubCoverSpec, epubSpec, profileForSource, type FigureTargetSpec } from './picture-profile.js';
import { createEmitter, isSkippedRendered, splitRendered, type ByteArtifacts, type Emitter, type EmitFailure, type RenderedContents } from './emit.js';
import type { ExportJob } from './export-job.js';
import {
  ExportUnavailableError,
  MediaRefusedError,
  NoPersistentIdentifierError,
  UnknownExportFormatError,
  UnknownRecipeError,
  UnknownSelectionNodeError,
} from './errors.js';
import { flatten, type FlattenResult } from './flatten.js';
import { SCENE_STYLE_ROWS, droppedStyleNotes, type SceneStyleRow } from './scene-style.js';
import { imageSizeOf } from './image-size.js';
import type { CoherenceReportWords } from './coherence-report.js';
import { renderMedia, type MediaFile } from './media.js';
import { bibliographyHeading, boilerplateFor } from './boilerplate.js';
import { citationPlanOf, readsCitations, renderCompileCitations, rewriteInputBlocks, type CitationPlan } from './citations.js';
import type { StyleFileReader } from '@caotang/csl';
import { renderDocx, DOCX_MIME } from './render-docx.js';
import { renderEpub, EPUB_MIME, type EpubCover, type EpubInput } from './render-epub.js';
import { XLSX_MIME } from './render-xlsx.js';
import { renderHtmlArticle, type PublishMeta } from './render-html.js';
import { renderAtom, renderRss, type FeedItem } from './render-feed.js';
import { renderMarkdown, renderText } from './render-text.js';
import type { RenderInput } from './render-input.js';
import { drawProsePdf, layoutProsePdf, prepareProsePdf, type ProsePdfOptions } from './render-prose-pdf.js';
import { DEFAULT_TEMPLATE_ID, fileStem, resolveTemplate, type ExportTemplate } from './template.js';
import {
  hasTextProof,
  isBinaryFormat,
  isExportFormat,
  isMediaFormat,
  type CompileLogEntry,
  type ExportCommandDigest,
  type ExportCommandOutcome,
  type ExportCommandPortShape,
  type ExportCommandRequest,
  type ExportFile,
  type ExportFormat,
  type ExportPreviewFacts,
  type ExportPreviewRequest,
  type ExportMetadataInput,
  type ExportRecipe,
  type CompileOptions,
  type FlatBlock,
  type ExportResult,
  type ExportSelection,
  type Exporter,
  type ExporterClock,
  type MediaFormat,
  type PictureExportMode,
} from './types.js';

export interface ExporterOptions {
  /** The project being compiled, read at each call — the state changes between commands. */
  readonly readState: () => ProjectState;
  /** `exports/` and the compile log. The same folder the store writes. */
  readonly artifacts: ArtifactFs;
  /** Where DOCX and EPUB artifacts go. Without it, those two are compiled for download only. */
  readonly bytes?: ByteArtifacts;
  readonly clock?: ExporterClock;
  /**
   * The project's EPUB and byline fields, read from the state each compile (epub-metadata.md). An EPUB compile with no
   * identifier is refused, because an identifier is never derived. An absent language falls back to "en", and the
   * compile log says so. The app supplies these from the manifest; without this callback every field is absent.
   */
  readonly metadata?: (state: ProjectState) => ExportMetadataInput;
  /**
   * The stored images, by asset id, with their file names (storyboard.md §2.1). The shot list's image column and
   * the prompt pack's reference files read them. Read synchronously, like `metadata`: a compile is synchronous
   * (exporter.md §2), and the app lists the asset folder asynchronously. Without it, every shot's image reads as
   * having no file, which the pack and the list both say.
   */
  readonly assets?: (state: ProjectState) => ReadonlyMap<string, AssetRecord>;
  /**
   * Reads one file of the project's `assets/` store by its path, or gives `null` when the store does not hold it. The cover
   * is read through it (epub-metadata.md): the app passes its project asset store, so a cover comes from wherever the
   * writer's import put it, the project folder or this page's memory. Without it, the cover is read from `artifacts`.
   */
  readonly readAsset?: (path: string) => Promise<Uint8Array | null>;
  /**
   * Reads the PDF fallback font (Noto Sans Mono CJK SC, `@caotang/font-noto-cjk`) for the screenplay PDF's and the contact
   * sheet's text outside Latin script. The app fetches it from its own origin; Node reads it from `@caotang/font-noto-cjk`
   * (`@caotang/pdf-fonts/node-loader`). It is called only when a file holds such text. Without it, that text is drawn as `?`,
   * and the compile log says so.
   */
  readonly loadFallbackFont?: FontLoader;
  /**
   * Reads the Bold of the PDF fallback font (Noto Sans Mono CJK SC Bold, `@caotang/font-noto-cjk`), the same way, for text the CJK
   * font sets (Han, kana, Hangul, Greek, Cyrillic) in a bold place; Arabic, Hebrew, the Indic scripts and emoji keep their own fonts there.
   * The contact sheet reads it only when its title, page label or a number chip holds such text; the screenplay PDF draws nothing in
   * bold and does not read it. Without it, that text is the regular weight thickened by a stroke, and the compile log says so.
   */
  readonly loadBoldFallbackFont?: FontLoader;
  /**
   * Reads the PDF emoji font (Noto Emoji, monochrome, `@caotang/font-noto-emoji`) for emoji, the same way: the app from its
   * own origin, Node from the package. It is called only when a file holds an emoji. Without it, emoji are drawn as `?`, and
   * the compile log says so.
   */
  readonly loadEmojiFont?: FontLoader;
  /**
   * Reads the colour emoji file (`@caotang/font-noto-color-emoji`), the same way. It is called only when Colour emoji is on (the recipe's
   * `colourEmoji`, or the format's default) and a file holds an emoji. Without it, or when it cannot be read, emoji print in the black-and-white
   * font, and the compile log says so.
   */
  readonly loadColourEmoji?: FontLoader;
  /**
   * Reads Noto Sans Arabic (`@caotang/font-noto-arabic`) and Noto Sans Hebrew (`@caotang/font-noto-hebrew`) for both PDFs' Arabic,
   * Persian, Urdu and Hebrew text, the same way. Each is called only when a file holds its script. Without one, that script is drawn
   * as `?`, and the compile log says so.
   */
  readonly loadArabicFont?: FontLoader;
  readonly loadHebrewFont?: FontLoader;
  /**
   * Reads the Indic Noto Sans fonts (`@caotang/font-noto-devanagari` and the other `@caotang/font-noto-*` script packages), one loader
   * per script (`indic-font.ts`), for the Indic text the PDFs draw: Devanagari (Hindi, Marathi, Nepali, Sanskrit), Bengali, Gurmukhi,
   * Gujarati, Odia, Tamil, Telugu, Kannada, Malayalam and Sinhala. A script's loader is called only when a file holds it. Without
   * one, that script is drawn as `?`, and the compile log says so.
   */
  readonly loadIndicFonts?: IndicFontLoaders;
  /**
   * Reads Comic Neue and Bangers (`@caotang/font-comic-lettering`) for the comic PDF's lettering, one face at a time. The app fetches
   * them from its own origin; Node reads them from the package (`@caotang/pdf-fonts/node-loader`). Called only when a balloon has text.
   * Without it, a comic with lettering is refused at render with a message that says so.
   */
  readonly loadComicFont?: ComicLetteringFontLoader;
  /**
   * Draws a comic page to a JPEG on a canvas, for the CBZ and the fixed-layout comic EPUB (comics.md §5, D12). Only the app passes one, through
   * `apps/desktop/src/media/comic-raster.ts`. Node hosts (the CLI, the SDK and the MCP server) pass none, and a compile of either format is
   * refused there, before anything is reserved, with the remedy of exporting from the app. No Node rasterizer is added.
   */
  readonly rasterizeComic?: ComicRasterizer;
  /** The signal the page raster of a compile is cancelled by, read when its file renders, so a cancel reaches the compile in flight. Absent is never cancelled. */
  readonly comicRasterSignal?: () => AbortSignal | undefined;
  /**
   * Decodes a WebP picture to PNG for the contact sheet, whose PDF embeds only PNG and JPEG: the app draws it on a canvas, Node
   * decodes it with `@jsquash/webp` (`@caotang/exporter/picture-transcoder-node`). It is called once per picture, and only for a
   * WebP. Without it, a WebP picture's cards show the caption, and the compile log says so.
   */
  readonly transcodePicture?: PictureTranscoder;
  /**
   * The host's `ProcessPicture` — the app's canvas implementation (`processPictureInBrowser`),
   * Node's codecs (`processPictureInNode` from `@caotang/exporter/picture-process-node`). The prose
   * formats convert their figures through it under the target's profile (pictures.md §4, §6.4.1):
   * a profile that needs a transcode on a host without one is refused with its remedy, never
   * embedded unscaled. A `preserve` profile with nothing to change runs without it (the metadata
   * strip is pure), so a Markdown copy works on any host.
   */
  readonly processPicture?: ProcessPicture;
  /**
   * The scene styles and the formats that express them (exporter.md §2, Per-scene styling). Absent is the build's own rows
   * (`section`, in all four prose formats); a test supplies a row a format lacks to reach the compile log's dropped-style note.
   */
  readonly sceneStyles?: readonly SceneStyleRow[];
  /**
   * The coherence report's writer-facing words in the interface language, read at each compile so a language switch reaches the next
   * report (i18n.md §7.1). Absent is English, which every headless host keeps; the JSON report and the project's own text are never affected.
   */
  readonly reportWords?: () => CoherenceReportWords;
  /**
   * Reads one file of the citation style set (csl.md §14), at a path relative to `@caotang/csl`'s package root: `styles/apa.csl`,
   * `styles/locales/locales-en-US.xml`. The app fetches them from its own origin, Node reads them from the package. Without it a
   * compile whose recipe names a citation style still writes, and its log says the style could not be read.
   */
  readonly readCitationStyle?: StyleFileReader;
}

/** A bus export command as a caller dispatches it: its name, and the params the bus validated for it. */
export interface ExportDispatch {
  readonly name: 'export.compile' | 'export.compileSelection';
  readonly params: Readonly<Record<string, unknown>>;
}

/** The exporter as a service: the §4 interface, plus what an app needs to run it. */
export interface ExporterService extends Exporter {
  /** Resolves once `exports/` has been listed. The bus port refuses until then. */
  ready(): Promise<void>;
  /** Resolves when every queued write, log append and removal has settled. */
  idle(): Promise<void>;
  /** Failures recorded by the queue, in the order they ran. */
  failures(): readonly EmitFailure[];
  job(id: string): ExportJob | undefined;
  settled(id: string): Promise<ExportJob>;
  /** The store-facing port: pass it as `createProjectCommandRegistry({ exporter })`. */
  commandPort(): ExportCommandPortShape;
  /**
   * The refusal the compile would get if its dispatch ran now against `state`, or `undefined` when it would be made. Nothing is reserved
   * or written: the apply's own checks run, and stop before the first name is reserved. `at` is the clock reading the apply would pass.
   * A caller that asks the writer first uses this, so the question is asked only for a compile that would be made (the MCP server's
   * write-confirm). A failure that is not a refusal is a defect, and it is thrown.
   */
  refusalOf(state: ProjectState, dispatch: ExportDispatch, at: number): CommandError | undefined;
}

/**
 * The port request a bus export dispatch makes. This is the mapping the store's export applies make (store commands.ts): a whole-manuscript
 * command names the manuscript and passes its recipe through, and a part command names its nodes. The params are the bus's, already checked.
 */
function requestOfDispatch(dispatch: ExportDispatch, at: number): ExportCommandRequest {
  const params = dispatch.params;
  const selection: ExportCommandRequest['selection'] =
    dispatch.name === 'export.compileSelection'
      ? { kind: 'nodes', includeRootIds: Array.isArray(params['includeRootIds']) ? params['includeRootIds'].map(String) : [] }
      : { kind: 'manuscript' };
  return {
    selection,
    format: String(params['format']),
    ...(typeof params['recipeName'] === 'string' ? { recipeName: params['recipeName'] } : {}),
    ...(typeof params['templateId'] === 'string' ? { templateId: params['templateId'] } : {}),
    at,
  };
}

/** The recipe a project that predates recipes holds (exporter.md §4). Its name is the bus's, which the bus checks an export against. */
const DEFAULT_RECIPE: ExportRecipe = {
  name: DEFAULT_RECIPE_NAME,
  includeRootIds: ['manuscript'],
  format: 'docx',
  templateId: DEFAULT_TEMPLATE_ID,
  options: {},
};

/** The extension each format's artifact takes. A prompt pack's canonical artifact is its JSON. */
const EXTENSION: Record<ExportFormat, string> = {
  md: 'md',
  txt: 'txt',
  docx: 'docx',
  epub: 'epub',
  fountain: 'fountain',
  fdx: 'fdx',
  'ink-json': 'json',
  'dialogue-csv': 'csv',
  'shot-list-csv': 'csv',
  promptpack: 'json',
  'coherence-md': 'md',
  'coherence-json': 'json',
  'dialogue-xlsx': 'xlsx',
  'shot-list-xlsx': 'xlsx',
  pdf: 'pdf',
  'contact-sheet-pdf': 'pdf',
  'comic-pdf': 'pdf',
  'timeline-csv': 'csv',
  'timeline-xlsx': 'xlsx',
  'timeline-svg': 'svg',
  'timeline-pdf': 'pdf',
  cbz: 'cbz',
  'comic-epub': 'epub',
  'vo-script-csv': 'csv',
  'vo-script-xlsx': 'xlsx',
  'show-notes': 'md',
  'transcript-md': 'md',
  teleprompter: 'txt',
  vtt: 'vtt',
  'chapters-json': 'json',
  html: 'html',
  rss: 'rss.xml',
  atom: 'atom.xml',
  'podcast-rss': 'rss.xml',
  'prose-pdf': 'pdf',
};

/**
 * The MIME type each format's artifact carries. Exported so that a UI offering a format reads its type from here,
 * rather than keeping a table of its own that can fall behind `EXPORT_FORMATS`.
 */
export const EXPORT_MIME: Readonly<Record<ExportFormat, string>> = {
  md: 'text/markdown;charset=utf-8',
  txt: 'text/plain;charset=utf-8',
  docx: DOCX_MIME,
  epub: EPUB_MIME,
  fountain: 'text/plain;charset=utf-8',
  fdx: 'application/xml',
  'ink-json': 'application/json',
  'dialogue-csv': 'text/csv;charset=utf-8',
  'shot-list-csv': 'text/csv;charset=utf-8',
  promptpack: 'application/json',
  'coherence-md': 'text/markdown;charset=utf-8',
  'coherence-json': 'application/json',
  'dialogue-xlsx': XLSX_MIME,
  'shot-list-xlsx': XLSX_MIME,
  pdf: PDF_MIME,
  'contact-sheet-pdf': PDF_MIME,
  'comic-pdf': PDF_MIME,
  'timeline-csv': 'text/csv;charset=utf-8',
  'timeline-xlsx': XLSX_MIME,
  'timeline-svg': 'image/svg+xml',
  'timeline-pdf': PDF_MIME,
  cbz: CBZ_MIME,
  'comic-epub': EPUB_MIME,
  'vo-script-csv': 'text/csv;charset=utf-8',
  'vo-script-xlsx': XLSX_MIME,
  'show-notes': 'text/markdown;charset=utf-8',
  'transcript-md': 'text/markdown;charset=utf-8',
  teleprompter: 'text/plain;charset=utf-8',
  vtt: 'text/vtt;charset=utf-8',
  'chapters-json': 'application/json+chapters',
  html: 'text/html;charset=utf-8',
  rss: 'application/rss+xml',
  atom: 'application/atom+xml',
  'podcast-rss': 'application/rss+xml',
  'prose-pdf': PDF_MIME,
};

const NO_ASSETS: ReadonlyMap<string, AssetRecord> = new Map();

/**
 * Whether a media format names the project's stored images: the shot list's image column, the prompt pack's references and the
 * contact sheet's pictures.
 */
function readsImages(format: MediaFormat): boolean {
  return format === 'shot-list-csv' || format === 'shot-list-xlsx' || format === 'promptpack' || format === 'contact-sheet-pdf' || format === 'comic-pdf' || format === 'cbz' || format === 'comic-epub';
}

const systemClock: ExporterClock = { now: () => Date.now() };

/**
 * The recipes a project holds (exporter.md §2): the manifest's `recipes[]`, read from the state each compile. A project
 * that predates recipes holds the one default; a project whose recipes were all deleted holds none, and says so. A
 * recipe whose format this build does not compile is left out, because it could not be run.
 */
export function recipesOf(state: ProjectState): readonly ExportRecipe[] {
  const stored = state.manifest.recipes;
  if (stored === undefined) return [DEFAULT_RECIPE];
  const recipes: ExportRecipe[] = [];
  for (const recipe of stored) {
    if (!isExportFormat(recipe.format)) continue;
    recipes.push({
      name: recipe.name,
      includeRootIds: [...recipe.includeRootIds],
      format: recipe.format,
      ...(recipe.templateId === undefined ? {} : { templateId: recipe.templateId }),
      ...(recipe.options === undefined ? {} : { options: { ...recipe.options } }),
    });
  }
  return recipes;
}

export function createExporter(options: ExporterOptions): ExporterService {
  const clock = options.clock ?? systemClock;
  /**
   * The citation style set's files, read through the host's reader. A host that passes none gets a reader that fails for every path,
   * so a compile whose recipe names a style still writes and its log names the file it could not read — never a thrown compile.
   */
  const citationFileReader: StyleFileReader = options.readCitationStyle ?? ((path) => Promise.reject(new Error(`${path} cannot be read: this host gives the exporter no citation style reader`)));
  const readAsset = options.readAsset ?? ((path: string) => readArtifactBytes(options.artifacts, path));
  const emitter: Emitter = createEmitter({
    artifacts: options.artifacts,
    ...(options.bytes === undefined ? {} : { bytes: options.bytes }),
  });

  /**
   * The picture half of a prose plan (pictures.md §4): the mode the recipe asks for, the assets folder a Markdown copy
   * writes, and the resolution plan the render runs. A mode the format does not read is honoured as its nearest mode and
   * named in the log, so a recipe saved for one format compiles under another without losing its meaning.
   */
  const picturesPlanOf = (
    state: ProjectState,
    request: PlanRequest,
    blocks: readonly FlatBlock[],
    base: string,
  ): { readonly mode?: PictureExportMode; readonly assetsDir?: string; readonly notes: string[]; readonly plan?: ProsePictures } => {
    const format = request.format;
    if (format !== 'md' && format !== 'txt' && format !== 'docx' && format !== 'epub') return { notes: [] };
    const asked = request.options.pictures;
    let mode: PictureExportMode;
    const notes: string[] = [];
    if (format === 'md') {
      if (asked === undefined || asked === 'copy' || asked === 'link' || asked === 'drop') mode = asked ?? 'copy';
      else {
        mode = 'drop';
        notes.push(`md: the pictures option '${asked}' is a plain-text one, so the pictures are left out with their text in their place`);
      }
    } else if (format === 'txt') {
      if (asked === undefined || asked === 'placeholder' || asked === 'drop') mode = asked ?? 'placeholder';
      else {
        mode = 'placeholder';
        notes.push(`txt: the pictures option '${asked}' is a Markdown one, so a [Picture: …] line is written for each picture`);
      }
    } else {
      mode = 'placeholder';
    }
    const keepMetadata = request.options.keepPictureMetadata ?? false;
    let spec: FigureTargetSpec & { readonly embed: boolean };
    if (format === 'epub') {
      spec = { ...epubSpec({ maxPx: request.options.epubImageMaxPx, keepWebp: request.options.epubKeepWebp, keepMetadata }), embed: true };
    } else if (format === 'docx') {
      spec = { ...docxSpec({ keepMetadata }), embed: true };
    } else if (format === 'md' && mode === 'copy') {
      spec = { ...copySpec({ keepMetadata }), embed: true };
    } else {
      spec = { ...copySpec({ keepMetadata }), embed: false };
    }
    const records = new Map<string, FigureRecord>();
    for (const record of state.manifest.assets ?? []) {
      if (typeof record?.id === 'string' && isAssetId(record.id)) records.set(record.id, record as FigureRecord);
    }
    const plan: ProsePictures = {
      mode,
      ...(format === 'md' && mode === 'copy' ? { assetsDir: `${base}.assets` } : {}),
      spec,
      host: { readAsset, process: options.processPicture, records },
      refs: figureSourcesOf(blocks),
    };
    return { mode, ...(plan.assetsDir === undefined ? {} : { assetsDir: plan.assetsDir }), notes, plan };
  };

  /**
   * Everything a compile needs that can be known without awaiting. A media compile renders here too, so its gates
   * refuse here, before anything is reserved or queued.
   */
  const plan = (state: ProjectState, request: PlanRequest): CompilePlan => {
    const metadata = options.metadata?.(state) ?? {};
    const title = state.manifest.project.name;
    const author = request.options.author ?? metadata.author ?? '';
    const at = new Date(request.at);
    const date = localDayOf(at);

    if (isMediaFormat(request.format)) {
      const language = metadata.language?.trim();
      return planMedia(state, request, {
        format: request.format,
        title,
        author,
        date,
        ...(language === undefined || language === '' ? {} : { language }),
        ...(metadata.identifier === undefined ? {} : { identifier: metadata.identifier }),
      });
    }

    const { template, flat, tocIncluded, notes: draftNotes } = draftOf(state, request);
    const chapterCount = flat.chapterCount;
    const notes: string[] = [...draftNotes];
    let epub: EpubFacts | undefined;
    if (request.format === 'epub') {
      // Refused here, before anything is reserved or queued, so a refusal writes nothing.
      if (metadata.identifier === undefined || metadata.identifier.trim() === '') {
        throw new NoPersistentIdentifierError();
      }
      const language = metadata.language?.trim() ?? '';
      if (language === '') {
        notes.push('epub: the project has no language on record, so dc:language is "en" (set one in the project panel)');
      }
      const cover = coverSourceOf(readAsset, metadata.coverAssetId);
      epub = {
        language: language === '' ? 'en' : language,
        // The stored identifier in its URN form: the same string on every pack, which is the persistence rule.
        identifier: identifierUrn(metadata.identifier.trim()),
        ...(metadata.isbn === undefined || metadata.isbn === '' ? {} : { isbn: metadata.isbn }),
        ...(cover === undefined ? {} : { cover }),
      };
    }

    // The HTML article is one file per document (web-publishing.md §3), each named by its slug or its title, each
    // carrying its publish record. A compile that names no document with a body is refused before anything is reserved.
    const html = request.format === 'html' ? htmlPlanOf(state, flat.blocks, request.options, metadata.language) : undefined;
    if (request.format === 'html' && html !== undefined && html.articles.length === 0) {
      throw new MediaRefusedError('html', ['the selection holds no document with a body, so there is no article to write']);
    }

    // A feed is one file for the whole selection (web-publishing.md §3): its channel is the recipe's folder, its
    // items every document the flatten kept, drafts among them (the render skips and names them). Its `siteUrl` is
    // required — RSS's channel link and Atom's feed id — and absent or not absolute https it refuses here, before
    // anything is reserved.
    const feed = request.format === 'rss' || request.format === 'atom'
      ? feedPlanOf(state, request.format, flat.blocks, request.options, request.selection.includeRootIds, metadata.language)
      : undefined;

    // The pictures the bodies place (pictures.md §4): the mode, the assets folder a copy writes beside the file, and the
    // resolution plan (the host, the target's profile and the placements) the render runs.
    const pictures = picturesPlanOf(state, request, flat.blocks, request.base);
    notes.push(...pictures.notes);

    // The bodies' `[@key]` citations (csl.md §14): the recipe names one style, the plan records it with the codex's sources, and
    // the render resolves them. A recipe that names none, or a compile whose bodies write no `[@`, keeps every body's bytes and
    // never loads the style set.
    const citations = readsCitations(request.format) ? citationPlanOf(state, request.options.citationStyle, flat.blocks, metadata.language) : undefined;

    const boilerplate = boilerplateFor(metadata.language, { contents: request.options.contentsLabel });
    const input: RenderInput = {
      blocks: flat.blocks,
      title,
      author,
      date,
      template,
      toc: tocIncluded && request.format !== 'epub',
      contentsLabel: boilerplate.contents,
      boilerplate,
      ...(request.options.notes === undefined ? {} : { notes: request.options.notes }),
      ...(pictures.mode === undefined ? {} : { pictures: pictures.mode }),
      ...(pictures.assetsDir === undefined ? {} : { assetsDir: pictures.assetsDir }),
    };

    // The prose PDF (exporter.md §3): laid out at plan time, so a compile that prints nothing is refused
    // before anything is reserved, and the fonts are loaded when the file renders, not before.
    let prosePdf: ProsePdfPlan | undefined;
    if (request.format === 'prose-pdf') {
      const pdfOpts: ProsePdfOptions = {
        ...(metadata.language === undefined ? {} : { language: metadata.language }),
        ...(request.options.pageSize === undefined ? {} : { pageSize: request.options.pageSize }),
        ...(request.options.scriptFont === undefined ? {} : { scriptFont: request.options.scriptFont }),
        ...(request.options.colourEmoji === undefined ? {} : { colourEmoji: request.options.colourEmoji }),
        ...(request.options.notes === undefined ? {} : { notes: request.options.notes }),
        ...(request.options.pdfProfile === undefined ? {} : { profile: request.options.pdfProfile }),
      };
      // PDF/A embeds every font it names, so the base-14 Courier cannot write it (exporter.md §3).
      if (pdfOpts.profile !== undefined && pdfOpts.scriptFont === 'courier') {
        throw new MediaRefusedError('prose-pdf', ['pdf: PDF/A embeds every font it names, so the Courier face cannot write it — pick Courier Prime or Cousine']);
      }
      const layout = layoutProsePdf(input, pdfOpts);
      if (layout.scriptPageCount === 0) {
        throw new MediaRefusedError('prose-pdf', ['the selection holds no text that prints, so there is nothing to print']);
      }
      notes.push(...layout.notes);
      const loaders: PdfFontLoaders = {
        ...(options.loadFallbackFont === undefined ? {} : { cjk: options.loadFallbackFont }),
        ...(options.loadEmojiFont === undefined ? {} : { emoji: options.loadEmojiFont }),
        ...(options.loadColourEmoji === undefined ? {} : { colourEmoji: options.loadColourEmoji }),
        ...(options.loadArabicFont === undefined ? {} : { arabic: options.loadArabicFont }),
        ...(options.loadHebrewFont === undefined ? {} : { hebrew: options.loadHebrewFont }),
        ...(options.loadIndicFonts === undefined ? {} : { indic: options.loadIndicFonts }),
      };
      prosePdf = { opts: pdfOpts, layout, loaders };
    }

    const entry: Omit<CompileLogEntry, 'output'> = {
      at: at.toISOString(),
      recipe: request.recipe,
      format: request.format,
      blockCount: flat.blocks.length,
      chapterCount,
      sceneCount: flat.sceneCount,
      wordCount: flat.wordCount,
      skippedDocs: flat.skippedDocs,
      tocIncluded,
      notes,
    };

    return {
      kind: 'prose',
      format: request.format,
      input,
      flat,
      entry,
      title,
      epub,
      html,
      feed,
      prosePdf,
      at: request.at,
      base: request.base,
      pictures: pictures.plan,
      ...(citations === undefined ? {} : { citations }),
    };
  };

  /**
   * Stages 1 and 2 of a prose compile, and the facts of its log row that follow from them. The plan and {@link ExporterService.preview} both
   * call this, so the Draft is built from the same flatten, the same template and the same options as the compile, and cannot disagree with it.
   */
  const draftOf = (
    state: ProjectState,
    request: Pick<PlanRequest, 'selection' | 'format' | 'templateId' | 'options'>,
  ): {
    readonly template: ExportTemplate;
    readonly titlePage: boolean;
    readonly flat: FlattenResult;
    readonly tocIncluded: boolean;
    readonly notes: readonly string[];
  } => {
    const { template, note: templateNote } = resolveTemplate(request.templateId);
    const titlePage = request.options.titlePage ?? template.titlePage;
    const wantToc = request.options.toc ?? template.toc;

    const styleRows = options.sceneStyles ?? SCENE_STYLE_ROWS;
    const flat = flatten(state, request.selection, { titlePage, sceneStyles: styleRows });
    // EPUB always carries a contents document (nav.xhtml, §3a), so its flag is on
    // whenever it has a chapter or a part to list; the other formats follow the recipe.
    const headings = flat.chapterCount + flat.partCount;
    // An article has no contents list: the `html` writer writes one file per document, each its own piece.
    const tocIncluded = request.format === 'epub' ? headings > 0 : request.format !== 'txt' && request.format !== 'html' && wantToc && headings > 0;

    const notes: string[] = [...flat.notes];
    if (templateNote !== undefined) notes.push(templateNote);
    notes.push(...droppedStyleNotes(flat.blocks, request.format, styleRows));
    return { template, titlePage, flat, tocIncluded, notes };
  };

  /** A media format's plan: its renderer runs now, because every media renderer is synchronous. */
  const planMedia = (
    state: ProjectState,
    request: PlanRequest,
    common: { readonly format: MediaFormat; readonly title: string; readonly author: string; readonly date: string; readonly language?: string; readonly identifier?: string },
  ): MediaPlan => {
    // A prompt pack's templateId names a vendor, not a layout template, so only the other media formats resolve one.
    const resolved = resolveTemplate(request.format === 'promptpack' ? undefined : request.templateId);
    const titlePage = request.options.titlePage ?? resolved.template.titlePage;
    const output = renderMedia({
      state,
      format: common.format,
      includeRootIds: request.selection.includeRootIds,
      title: common.title,
      author: common.author,
      date: common.date,
      titlePage,
      base: request.base,
      ...(request.templateId === undefined ? {} : { vendor: request.templateId }),
      // The recipe's character limit reaches the dialogue table (dialogue-narrative.md §4), as CSV or as a spreadsheet.
      charLimit: request.options.charLimit ?? null,
      // The teleprompter's wrap width in characters (av-script.md §5). Absent is the compile's own default. Only `teleprompter` reads it.
      teleprompterWidth: request.options.teleprompterWidth ?? null,
      // The screenplay PDF's scene numbers and continuation marks (screenplay.md §5.3). Only `pdf` reads them.
      ...(request.options.sceneNumbers === undefined ? {} : { sceneNumbers: request.options.sceneNumbers }),
      ...(request.options.continued === undefined ? {} : { continued: request.options.continued }),
      // Only the shot list (CSV or XLSX) and the prompt pack name stored images, so only they ask for them: a folder whose images
      // cannot be listed refuses those three formats, and a script or a dialogue table still compiles.
      assets: readsImages(common.format) ? (options.assets?.(state) ?? NO_ASSETS) : NO_ASSETS,
      // The contact sheet reads its pictures' bytes when its file renders, from the same store the cover is read from.
      readAsset,
      ...(request.options.pageSize === undefined ? {} : { pageSize: request.options.pageSize }),
      ...(request.options.scriptFont === undefined ? {} : { scriptFont: request.options.scriptFont }),
      ...(request.options.paperFrames === undefined ? {} : { paperFrames: request.options.paperFrames }),
      ...(request.options.bleed === undefined ? {} : { bleed: request.options.bleed }),
      ...(request.options.cropMarks === undefined ? {} : { cropMarks: request.options.cropMarks }),
      ...(request.options.timelinePictures === undefined ? {} : { timelinePictures: request.options.timelinePictures }),
      ...(options.processPicture === undefined ? {} : { processPicture: options.processPicture }),
      ...(request.options.readingDirection === undefined ? {} : { readingDirection: request.options.readingDirection }),
      ...(options.loadComicFont === undefined ? {} : { loadComicFont: options.loadComicFont }),
      ...(options.rasterizeComic === undefined ? {} : { rasterizeComic: options.rasterizeComic }),
      ...(options.comicRasterSignal === undefined ? {} : { comicRasterSignal: options.comicRasterSignal }),
      ...(common.format !== 'comic-epub' || common.identifier === undefined ? {} : { identifier: common.identifier }),
      // Colour emoji (screenplay.md §5.3, storyboard.md §6). Absent is each format's own default, which media.ts applies.
      ...(request.options.colourEmoji === undefined ? {} : { colourEmoji: request.options.colourEmoji }),
      ...(options.loadFallbackFont === undefined ? {} : { loadFallbackFont: options.loadFallbackFont }),
      ...(options.loadBoldFallbackFont === undefined ? {} : { loadBoldFallbackFont: options.loadBoldFallbackFont }),
      ...(options.loadEmojiFont === undefined ? {} : { loadEmojiFont: options.loadEmojiFont }),
      ...(options.loadColourEmoji === undefined ? {} : { loadColourEmoji: options.loadColourEmoji }),
      ...(options.loadArabicFont === undefined ? {} : { loadArabicFont: options.loadArabicFont }),
      ...(options.loadHebrewFont === undefined ? {} : { loadHebrewFont: options.loadHebrewFont }),
      ...(options.loadIndicFonts === undefined ? {} : { loadIndicFonts: options.loadIndicFonts }),
      ...(options.transcodePicture === undefined ? {} : { transcodePicture: options.transcodePicture }),
      ...(common.language === undefined ? {} : { language: common.language }),
      ...(options.reportWords === undefined ? {} : { reportWords: options.reportWords() }),
      at: request.at,
    });
    const notes = [...output.notes];
    if (resolved.note !== undefined) notes.push(resolved.note);
    const entry: Omit<CompileLogEntry, 'output'> = {
      at: new Date(request.at).toISOString(),
      recipe: request.recipe,
      format: common.format,
      blockCount: output.blockCount,
      chapterCount: output.chapterCount,
      sceneCount: output.sceneCount,
      wordCount: output.wordCount,
      skippedDocs: [...output.skippedDocs],
      tocIncluded: false,
      notes,
    };
    return { kind: 'media', format: common.format, entry, title: common.title, at: request.at, files: output.files };
  };

  /** A recipe the state holds, by name. An unknown name is refused with the names that exist, so the caller can correct it. */
  const recipeNamed = (state: ProjectState, name: string): ExportRecipe => {
    const all = recipesOf(state);
    const found = all.find((recipe) => recipe.name === name);
    if (found === undefined) throw new UnknownRecipeError(name, all.map((recipe) => recipe.name));
    return found;
  };

  const exporter: ExporterService = {
    async compile(selection, format, templateId) {
      if (!isExportFormat(format)) throw new UnknownExportFormatError(format);
      const state = options.readState();
      requireKnownNodes(state, selection.includeRootIds);
      const label = selection.includeRootIds.includes('manuscript') ? 'manuscript' : 'selection';
      const base = fileStem(
        outputTitle(state, selection.includeRootIds, state.manifest.project.name),
        boilerplateFor(state.manifest.project.language).untitled,
      );
      const compiled = plan(state, {
        selection,
        format,
        templateId,
        options: {},
        recipe: label,
        base,
        at: clock.now(),
      });
      const files: ExportFile[] = [];
      // A render can add a note the plan could not know (the cover's size, a missing picture), and the log says so as the bus's compile does.
      const notes: string[] = [];
      for (const file of filesOf(compiled, `${base}.${EXTENSION[format]}`)) {
        const raw = await file.render();
        // A file whose render skipped it (a picture the project does not hold, in a Markdown copy) is not part of the download.
        if (isSkippedRendered(raw)) {
          notes.push(...raw.notes);
          continue;
        }
        const rendered = splitRendered(raw);
        notes.push(...rendered.notes);
        files.push({
          fileName: file.name,
          mimeType: file.mimeType,
          blob: new Blob([rendered.contents as BlobPart], { type: file.mimeType }),
        });
      }
      const first = files[0];
      if (first === undefined) throw new Error(`the ${format} compile produced no file`);
      return {
        format,
        fileName: first.fileName,
        mimeType: first.mimeType,
        blob: first.blob,
        files,
        log: { ...compiled.entry, notes: [...compiled.entry.notes, ...notes], output: null },
      } satisfies ExportResult;
    },

    preview(request) {
      const state = options.readState();
      try {
        const resolved = resolveRequest(state, request);
        const planRequest: PlanRequest = { ...resolved.plan, at: clock.now() };
        if (isMediaFormat(resolved.format)) {
          // A media format does not flatten into blocks of its own: it renders in the plan, so its gates refuse here and the entry has its counts.
          const { entry } = plan(state, planRequest);
          return { kind: 'media', ...factsOf(resolved.format, entry) };
        }
        // The Draft stops short of the plan's artifact checks (an EPUB's identifier, its cover): it is the content, which the compile would write.
        const { flat, titlePage, tocIncluded, notes } = draftOf(state, planRequest);
        return {
          kind: 'draft',
          blocks: flat.blocks,
          titlePage,
          ...factsOf(resolved.format, { ...flat, blockCount: flat.blocks.length, tocIncluded, notes }),
        };
      } catch (error) {
        if (error instanceof ApplyRefusal) return { kind: 'refused', error: error.error };
        throw error;
      }
    },

    async proof(request) {
      const state = options.readState();
      try {
        // The request resolves as the compile's does, so a request the compile would refuse is refused here too, whatever its format.
        const resolved = resolveRequest(state, request);
        // A binary container has no Proof here, and nothing is rendered for it.
        if (!hasTextProof(resolved.format)) return { kind: 'none', format: resolved.format };
        // The compile's own plan and renderer: the Proof is the file the compile would write.
        const compiled = plan(state, { ...resolved.plan, at: clock.now() });
        const [first, ...rest] = filesOf(compiled, `${resolved.base}.${EXTENSION[resolved.format]}`);
        if (first === undefined) throw new Error(`the ${resolved.format} compile produced no file`);
        const rendered = splitRendered(await first.render());
        // The compile refuses to write a text format that rendered as bytes (emit.ts), so the Proof does not show it as text either.
        if (typeof rendered.contents !== 'string') throw new Error(`${resolved.format} rendered as bytes, which is a renderer defect`);
        return {
          kind: 'text',
          format: resolved.format,
          fileName: first.name,
          mimeType: first.mimeType,
          text: rendered.contents,
          otherFiles: rest.map((file) => file.name),
        };
      } catch (error) {
        if (error instanceof ApplyRefusal) return { kind: 'refused', error: error.error };
        throw error;
      }
    },

    listRecipes: () => [...recipesOf(options.readState())],

    ready: () => emitter.ready(),
    idle: () => emitter.idle(),
    failures: () => emitter.failures(),
    job: (id) => emitter.job(id),
    settled: (id) => emitter.settled(id),

    commandPort: () => ({
      compile(state, request) {
        return compileForBus(state, request);
      },
    }),

    refusalOf(state, dispatch, at) {
      try {
        planForBus(state, requestOfDispatch(dispatch, at));
        return undefined;
      } catch (error) {
        if (error instanceof ApplyRefusal) return error.error;
        throw error;
      }
    },
  };

  /**
   * The synchronous half of a bus compile, shared by the apply and by {@link ExporterService.refusalOf}: every refusal the compile can
   * raise (the format, the recipe, the binary byte store, and each gate of the plan), and the plan itself. Nothing is reserved or written.
   */
  function planForBus(state: ProjectState, request: ExportCommandRequest): BusPlan {
    const { format, base, plan: planRequest } = resolveRequest(state, request);
    return { format, base, compiled: plan(state, { ...planRequest, at: request.at }) };
  }

  /**
   * Everything a bus compile decides from its request, before it plans: the format, the recipe, the nodes, the template, the options and
   * the file stem. The compile and {@link ExporterService.preview} both resolve through this, so a recipe is read the same way by each. Each
   * refusal it raises is raised before anything is reserved or written.
   */
  function resolveRequest(
    state: ProjectState,
    request: ExportPreviewRequest,
  ): { readonly format: ExportFormat; readonly base: string; readonly plan: Omit<PlanRequest, 'at'> } {
    if (!isExportFormat(request.format)) throw new UnknownExportFormatError(request.format);
    const format = request.format;
    if (isBinaryFormat(format) && options.bytes === undefined) throw new ExportUnavailableError(format);

    // A recipe supplies the selection, template and options; the command's own
    // format is the output format, so one recipe can be compiled to any format.
    const recipe = request.recipeName === undefined ? undefined : recipeNamed(state, request.recipeName);
    // A part names its nodes itself, so only a whole-manuscript compile takes its selection from the recipe. A recipe on a part
    // supplies the options and the template, and the part is still the nodes the command named.
    const includeRootIds =
      request.selection.kind === 'nodes'
        ? [...request.selection.includeRootIds]
        : recipe !== undefined
          ? recipe.includeRootIds
          : ['manuscript'];
    requireKnownNodes(state, includeRootIds);
    const label = request.recipeName ?? (request.selection.kind === 'manuscript' ? 'manuscript' : 'selection');
    // A whole-manuscript compile under a named recipe is named by the recipe, except the default one: that recipe is the book itself,
    // so its file is the book's title, which is what a compile without a recipe has always been named. A part is named for what it
    // holds, so a recipe does not rename it.
    const namedByRecipe = recipe !== undefined && request.selection.kind === 'manuscript' && recipe.name !== DEFAULT_RECIPE.name;
    const untitled = boilerplateFor(state.manifest.project.language).untitled;
    const base = namedByRecipe ? fileStem(recipe.name) : fileStem(outputTitle(state, includeRootIds, state.manifest.project.name), untitled);

    return {
      format,
      base,
      plan: {
        selection: { includeRootIds: [...includeRootIds] },
        format,
        templateId: request.templateId ?? recipe?.templateId,
        options: recipe?.options ?? {},
        recipe: label,
        base,
      },
    };
  }

  function compileForBus(state: ProjectState, request: ExportCommandRequest): ExportCommandOutcome {
    const { format, base, compiled } = planForBus(state, request);
    const entry = { ...compiled.entry, notes: [...compiled.entry.notes, ...(request.notes?.() ?? [])] };

    // The names are reserved together, and only after the plan has accepted the compile: a refused plan reserves nothing.
    const placed = emitter.reserveGroup(filesOf(compiled, `${base}.${EXTENSION[format]}`));
    // A slugged article's file name IS its front-matter route: under `frontMatter` an occupied name
    // cannot take a suffix — `post-2.html` would still declare `permalink: post`. Refuse the route's
    // collision rather than write a second file claiming it.
    if (compiled.kind === 'prose' && compiled.format === 'html' && compiled.html?.frontMatter === true) {
      const articles = compiled.html.articles;
      const occupied = placed.filter((file, i) => articles[i]?.slugged === true && file.path !== `${EXPORTS_DIR}/${file.name}`);
      if (occupied.length > 0) {
        emitter.restoreAll(placed.map((file) => file.path));
        const names = occupied.slice(0, 3).map((file) => `"${file.name.replace(/\.html$/, '')}"`);
        throw new MediaRefusedError('html', [
          `the route ${names.join(', ')} is already taken by an export — a second file would publish the same permalink; remove the older export and compile again`,
        ]);
      }
    }
    const paths = placed.map((file) => file.path);
    const job = emitter.publishFiles({
      files: placed.map((file) => ({ path: file.path, format, render: file.render })),
      entry,
    });

    const digest: ExportCommandDigest = {
      jobId: job.id,
      status: 'queued',
      format,
      output: paths[0] ?? '',
      chapterCount: compiled.entry.chapterCount,
      sceneCount: compiled.entry.sceneCount,
      blockCount: compiled.entry.blockCount,
      wordCount: compiled.entry.wordCount,
      skippedDocs: [...compiled.entry.skippedDocs],
      tocIncluded: compiled.entry.tocIncluded,
      notes: [...entry.notes],
      ...(paths.length > 1 ? { outputs: paths } : {}),
    };
    return {
      digest,
      restoreLabel: `delete ${paths.join(', ')}`,
      restore: () => emitter.restoreAll(paths),
    };
  }

  /**
   * The files a plan writes, each with the name it asks for and a way to render it. A prose compile is its artifact,
   * named by `proseName` and rendered by the format's renderer — plus, for a Markdown copy, one file per used
   * picture at `<base>.assets/<file>` (pictures.md §4), rendered from the same resolved pack; a media compile's
   * files are already rendered.
   */
  function filesOf(compiled: CompilePlan, proseName: string): RenderedFile[] {
    if (compiled.kind === 'prose') {
      if (compiled.format === 'html' && compiled.html !== undefined) {
        const html = compiled.html;
        return html.articles.map((article) => ({
          name: `${article.name}.html`,
          mimeType: EXPORT_MIME.html,
          render: async () => {
            const notes: string[] = [];
            const parsed = parseProse(article.body);
            const text = renderHtmlArticle({
              title: article.title,
              blocks: parsed.blocks,
              ...(parsed.notes.size === 0 ? {} : { notes: parsed.notes }),
              ...(article.publish === undefined ? {} : { publish: article.publish }),
              standalone: html.standalone,
              frontMatter: html.frontMatter,
              ...(html.css === undefined ? {} : { css: html.css }),
              lang: html.lang,
            });
            return { contents: text, notes };
          },
        }));
      }
      if ((compiled.format === 'rss' || compiled.format === 'atom') && compiled.feed !== undefined) {
        const feed = compiled.feed;
        const at = compiled.at;
        return [
          {
            name: proseName,
            mimeType: EXPORT_MIME[compiled.format],
            render: async () => {
              const rendered =
                compiled.format === 'rss'
                  ? renderRss({ siteUrl: feed.siteUrl, channelTitle: feed.channelTitle, ...(feed.channelDescription === undefined ? {} : { channelDescription: feed.channelDescription }), lang: feed.lang, author: feed.author, at, items: feed.items })
                  : renderAtom({ siteUrl: feed.siteUrl, channelTitle: feed.channelTitle, ...(feed.channelDescription === undefined ? {} : { channelDescription: feed.channelDescription }), lang: feed.lang, author: feed.author, at, items: feed.items });
              return { contents: rendered.xml, notes: [...rendered.notes] };
            },
          },
        ];
      }
      const files: RenderedFile[] = [{ name: proseName, mimeType: EXPORT_MIME[compiled.format], render: () => renderProse(compiled, citationFileReader) }];
      if (compiled.format === 'md' && compiled.pictures?.mode === 'copy') {
        for (const file of usedAssetFilesOf(compiled.flat.blocks)) {
          files.push({
            name: `${compiled.base}.assets/${file}`,
            mimeType: mimeOfFileName(file),
            render: async () => {
              const pack = await ensureFigurePack(compiled);
              const image = pack.images.find((candidate) => candidate.name === file);
              if (image === undefined) {
                return { skip: true, notes: [`markdown: ${file} is placed in the manuscript but its file is not in assets/, so no copy is written for it`] };
              }
              return image.bytes;
            },
          });
        }
      }
      return files;
    }
    // A text file is already rendered; a binary file (a spreadsheet, a PDF) renders in the queue, where its engine is loaded.
    return compiled.files.map((file) => ({
      name: file.name,
      mimeType: file.mimeType,
      render: file.bytes !== undefined ? file.bytes : async () => file.text,
    }));
  }

  return exporter;
}

/**
 * The documents an `html` compile writes one file each for (web-publishing.md §3): the flat blocks' scenes, named by
 * the document's slug or its title made safe, each carrying the `publish` record its node holds. Two documents that
 * resolve to the same stem are told apart by a `-2`/`-3` suffix, so the group reservation never sees a duplicate.
 */
function htmlPlanOf(
  state: ProjectState,
  blocks: readonly FlatBlock[],
  options: CompileOptions,
  language: string | undefined,
): HtmlPlan {
  const taken = new Set<string>();
  const articles: HtmlArticlePlan[] = [];
  const frontMatter = options.frontMatter ?? false;
  const slugs = new Map<string, string>();
  for (const block of blocks) {
    if (block.kind !== 'scene') continue;
    const publish = state.manifest.tree.find((node) => node.id === block.docId)?.publish;
    const slug = typeof publish?.['slug'] === 'string' && publish['slug'] !== '' ? publish['slug'] : undefined;
    // A front-matter slug is the route a static site serves the article under: two documents sharing
    // it would get distinct files but one permalink, so the compile refuses rather than diverging.
    // Compared exactly — hosts that distinguish `Post` from `post` serve both routes.
    if (frontMatter && slug !== undefined) {
      const owner = slugs.get(slug);
      if (owner !== undefined) {
        throw new MediaRefusedError('html', [
          `"${owner}" and "${block.title}" share the slug "${slug}", so their front matter would publish the same permalink`,
        ]);
      }
      slugs.set(slug, block.title);
    }
    const stem = fileStem(slug ?? block.title);
    let name = stem;
    // Compared without case: two stems that differ only in case share a file on a synced folder.
    for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${stem}-${n}`;
    // A synced folder holds a file name of at most 255 bytes: the stem, `.html` and a collision
    // suffix must fit inside it — a name that cannot is refused rather than failing at write time.
    if (new TextEncoder().encode(`${name}.html`).length > 255) {
      throw new MediaRefusedError('html', [
        `"${block.title}" asks for the file "${name}.html", which is more than a folder's 255-byte name limit — shorten the title or the slug`,
      ]);
    }
    taken.add(name.toLowerCase());
    articles.push({
      name,
      docId: block.docId,
      title: block.title,
      body: block.body,
      slugged: slug !== undefined,
      ...(publish === undefined ? {} : { publish }),
    });
  }
  return {
    standalone: options.htmlMode !== 'fragment',
    frontMatter,
    ...(options.css === undefined || options.css === '' ? {} : { css: options.css }),
    lang: language ?? 'en',
    articles,
  };
}

/**
 * A feed compile's shape (web-publishing.md §3): the recipe's `siteUrl`, checked to be an absolute `https` address or
 * the compile is refused; the channel from the folder the selection names (the project's name for a fixed root); and
 * every document the flatten kept, drafts among them, in binder order.
 */
function feedPlanOf(
  state: ProjectState,
  format: 'rss' | 'atom',
  blocks: readonly FlatBlock[],
  options: CompileOptions,
  includeRootIds: readonly string[],
  language: string | undefined,
): FeedPlan {
  const siteUrl = options.siteUrl;
  // The same bar `binder.setPublish` holds a canonical to: a string the WHATWG parser would rewrite
  // (a control character or space) is refused, then the address must parse as https with a host and
  // no credentials — the feed's <link> and every entry id are built on it verbatim.
  const siteOk =
    typeof siteUrl === 'string' &&
    ![...siteUrl].some((ch) => ch <= ' ') &&
    (() => {
      try {
        const url = new URL(siteUrl);
        return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === '';
      } catch {
        return false;
      }
    })();
  if (!siteOk) {
    throw new MediaRefusedError(format, [
      'the recipe needs the siteUrl option: the site\'s absolute https address, like https://example.com — set it on the recipe and compile again',
    ]);
  }
  const root = includeRootIds[0] === undefined ? undefined : state.manifest.tree.find((node) => node.id === includeRootIds[0]);
  const rootIsFixed = root !== undefined && (FIXED_ROOT_IDS as readonly string[]).includes(root.id);
  const items: FeedItem[] = [];
  for (const block of blocks) {
    if (block.kind !== 'scene') continue;
    const publish = state.manifest.tree.find((node) => node.id === block.docId)?.publish;
    items.push({
      docId: block.docId,
      title: block.title,
      body: block.body,
      ...(publish === undefined ? {} : { publish }),
    });
  }
  const channelTitle = root === undefined || rootIsFixed ? state.manifest.project.name : root.title;
  return {
    siteUrl,
    channelTitle,
    ...(root !== undefined && root.synopsis !== '' ? { channelDescription: root.synopsis } : {}),
    lang: language ?? 'en',
    // Atom requires a byline: the recipe's author override, the project's author, then the channel itself.
    author: options.author ?? state.manifest.project.author ?? channelTitle,
    items,
  };
}

/** The MIME type of an `assets/` file name, from its extension. */
function mimeOfFileName(file: string): string {
  const extension = file.slice(file.lastIndexOf('.') + 1);
  return extension === 'png' ? 'image/png' : extension === 'jpg' ? 'image/jpeg' : extension === 'webp' ? 'image/webp' : 'application/octet-stream';
}

/** One prose compile's picture resolution, run once however many files the compile writes. */
function ensureFigurePack(compiled: ProsePlan): Promise<FigurePack> {
  const pictures = compiled.pictures;
  if (pictures === undefined) return Promise.resolve({ figures: new Map(), images: [], notes: [] });
  pictures.pack ??= resolveFigures(pictures.refs, pictures.host, pictures.spec);
  return pictures.pack;
}

/**
 * Stage 3's rendering for a prose format. Async as a whole, because the DOCX and EPUB libraries are loaded lazily;
 * the two string renderers are called directly. The figures are resolved here, once per compile, and handed to the
 * renderer with the input; what resolution learns (a missing file, a missing alt, the export's image weight and its
 * five heaviest pictures) goes into the notes, which land in the compile log.
 */
async function renderProse(compiled: ProsePlan, readCitationStyle: StyleFileReader): Promise<RenderedContents> {
  const notes: string[] = [];
  const pack = await ensureFigurePack(compiled);
  notes.push(...pack.notes);
  const cited = await citedInput(compiled, notes, readCitationStyle);
  const input: RenderInput = { ...cited, figures: pack };
  switch (compiled.format) {
    case 'md':
      return { contents: renderMarkdown(input, notes), notes };
    case 'txt':
      return { contents: renderText(input), notes };
    case 'docx':
      return { contents: await renderDocx(input), notes };
    case 'epub':
      return renderEpubArtifactFor(compiled, input, notes);
    case 'prose-pdf':
      return renderProsePdfFor(compiled, input, notes);
    default:
      throw new Error(`"${compiled.format}" is not a prose format, so it has no prose renderer`);
  }
}

/**
 * The compile's scenes with their `[@key]` citations rendered (csl.md §14), and the bibliography the format appends. The style and
 * its locale files are loaded through the host's reader once, and every format then sees the same bodies — so a note style's
 * markers are the footnote definitions the prose pipeline reads back, whichever file is written.
 *
 * A compile with no citation style, or whose bodies write no citation, is handed back unchanged and the `csl` package is never
 * loaded.
 */
async function citedInput(compiled: ProsePlan, notes: string[], readCitationStyle: StyleFileReader): Promise<RenderInput> {
  const plan = compiled.citations;
  if (plan === undefined) return compiled.input;
  const rendered = await renderCompileCitations(compiled.input.blocks, {
    plan,
    read: readCitationStyle,
    // A note style's markers number through the book, and the notes the bodies already carry come first.
    firstNote: 1,
  });
  notes.push(...rendered.notes);
  if (rendered.bibliography === '') return rewriteInputBlocks(compiled.input, rendered.bodies);
  const boilerplate = compiled.input.boilerplate ?? boilerplateFor(undefined);
  return rewriteInputBlocks(compiled.input, rendered.bodies, {
    heading: bibliographyHeading(boilerplate),
    markdown: rendered.bibliography,
  });
}

/** The prose PDF's render: the fonts load now, the layout the plan kept is recomputed against the measured text. */
async function renderProsePdfFor(compiled: ProsePlan, input: RenderInput, notes: string[]): Promise<{ readonly contents: Uint8Array; readonly notes: readonly string[] }> {
  if (compiled.prosePdf === undefined) throw new Error('a prose PDF reached the renderer without its plan');
  const prepared = await prepareProsePdf(input, compiled.prosePdf.opts, compiled.prosePdf.loaders);
  notes.push(...prepared.colourNotes);
  return { contents: drawProsePdf(prepared), notes };
}

async function renderEpubArtifactFor(compiled: ProsePlan, input: RenderInput, notes: string[]): Promise<{ readonly contents: Uint8Array; readonly notes: readonly string[] }> {
  // plan() refuses an EPUB with no identifier, so reaching here without one is a defect.
  if (compiled.epub === undefined) throw new Error('an EPUB reached the renderer without its planned identifier');
  const at = new Date(compiled.at);
  const named = compiled.epub.cover !== undefined;
  const raw = compiled.epub.cover === undefined ? undefined : await compiled.epub.cover.read();
  // The cover takes the same transcode as the figures (pictures.md §4): ≤ 1600 px, flattened, sRGB, stripped, WebP
  // converted unless the writer opted in. A cover the host cannot prepare is left out with a note, as a missing one is.
  const cover = raw === undefined ? undefined : await coverForEpub(raw, compiled, notes);
  const epubInput: EpubInput = {
    ...input,
    language: compiled.epub.language,
    identifier: compiled.epub.identifier,
    ...(compiled.epub.isbn === undefined ? {} : { isbn: compiled.epub.isbn }),
    ...(cover === undefined ? {} : { cover }),
    modified: at.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    mtime: at,
  };
  // A cover the project names but the store does not hold is left out of the book (an EPUB is valid without one), and
  // the log says so: the writer set a cover, so a silent drop would look like the cover was never read. This is the
  // named-but-missing case; a project that names no cover (`named` false) is epub-metadata.md's "no cover, no warning".
  if (cover === undefined) {
    if (named) notes.push('epub: the project has a cover asset on record but its file is not in assets/, so the book has no cover');
  } else {
    notes.push(...coverNotesFor(cover.bytes));
    notes.push(`epub: the cover weighs ${formatBytes(cover.bytes.length)}`);
  }
  return { contents: await renderEpub(epubInput), notes };
}

/** The cover as the EPUB carries it: transcoded under the EPUB profile, or the stored bytes when nothing is to change. */
async function coverForEpub(
  raw: { readonly bytes: Uint8Array; readonly extension: string; readonly mime: string },
  compiled: ProsePlan,
  notes: string[],
): Promise<EpubCover | undefined> {
  const spec = compiled.pictures?.spec;
  const sniffed = sniffPicture(raw.bytes);
  if (spec === undefined || !sniffed.ok) return { extension: raw.extension, mime: raw.mime, bytes: raw.bytes };
  // The cover is capped at its own 2560 px edge, not the figures' 1600 (picture-profile.ts `epubCoverSpec`).
  const profile = profileForSource(sniffed.mime, raw.bytes, epubCoverSpec({ keepWebp: spec.keepWebp, keepMetadata: !spec.stripMetadata }));
  try {
    const plan = planPicture(raw.bytes, profile);
    let out: PictureBytes;
    if (plan.kind === 'passthrough') {
      out = finishPassthrough(raw.bytes, plan, profile);
    } else {
      const process = compiled.pictures?.host.process;
      if (process === undefined) {
        throw new PictureRefusal('unsupported-profile', 'This host cannot convert pictures, and the cover needs converting.', 'Open the project in Caotang and export there.');
      }
      out = await process({ bytes: raw.bytes, mime: sniffed.mime, width: plan.source.width, height: plan.source.height }, profile);
    }
    return { extension: extensionOfMime(out.mime), mime: out.mime, bytes: out.bytes };
  } catch (error) {
    if (error instanceof PictureRefusal) {
      notes.push(`epub: the cover could not be prepared (${error.message}), so the book has no cover`);
      return undefined;
    }
    throw error;
  }
}

/** The short side a cover is asked to reach for the big retailers (epub-metadata.md, the retail-distribution gap). */
const RETAIL_COVER_SHORT_SIDE = 1400;

/**
 * The log note for a cover below the common retail minimum, or none. A cover whose size its header does not give gets no note: the
 * note reports a size that was read, and it does not guess one.
 */
function coverNotesFor(bytes: Uint8Array): string[] {
  const size = imageSizeOf(bytes);
  if (size === undefined) return [];
  const shortSide = Math.min(size.width, size.height);
  if (shortSide >= RETAIL_COVER_SHORT_SIDE) return [];
  return [
    `epub: cover below common retail minimums (its short side is ${shortSide} px, and retailers usually ask for at least ${RETAIL_COVER_SHORT_SIDE} px)`,
  ];
}

/** The facts of a log row that a preview reports: the compile's own numbers, so the two can be set side by side. */
function factsOf(
  format: ExportFormat,
  row: Pick<CompileLogEntry, 'blockCount' | 'chapterCount' | 'sceneCount' | 'wordCount' | 'skippedDocs' | 'tocIncluded' | 'notes'>,
): ExportPreviewFacts {
  return {
    format,
    blockCount: row.blockCount,
    chapterCount: row.chapterCount,
    sceneCount: row.sceneCount,
    wordCount: row.wordCount,
    skippedDocs: [...row.skippedDocs],
    tocIncluded: row.tocIncluded,
    notes: [...row.notes],
  };
}

interface PlanRequest {
  readonly selection: ExportSelection;
  readonly format: ExportFormat;
  readonly templateId?: string;
  readonly options: CompileOptions;
  readonly recipe: string;
  /** The file stem a single-file artifact is named by. */
  readonly base: string;
  readonly at: number;
}

/** What every plan carries: the log row it will write, and the title and time it was made at. */
interface PlanCommon {
  readonly format: ExportFormat;
  readonly entry: Omit<CompileLogEntry, 'output'>;
  readonly title: string;
  readonly at: number;
}

/** A prose compile: the flattened blocks, which stage 3 renders for the format. */
interface ProsePlan extends PlanCommon {
  readonly kind: 'prose';
  readonly input: RenderInput;
  readonly flat: FlattenResult;
  /** The file stem the compile's files are named by. */
  readonly base: string;
  /** The pictures the bodies place: the host, the target's profile and the placements, resolved once at render. */
  readonly pictures?: ProsePictures;
  /** Present for an EPUB only: the identifier and language its package document carries. */
  readonly epub?: EpubFacts;
  /** Present for the HTML article only: the documents it writes a file each for, and its recipe options (web-publishing.md §3). */
  readonly html?: HtmlPlan;
  /** Present for the feeds only: the channel facts and every document the selection holds, drafts included (web-publishing.md §3). */
  readonly feed?: FeedPlan;
  /** Present for the prose PDF only: its recipe options and the layout the plan computed (exporter.md §3). */
  readonly prosePdf?: ProsePdfPlan;
  /** Present when the recipe names a citation style and a body writes `[@key]` (csl.md §14). */
  readonly citations?: CitationPlan;
}

/** The prose PDF's planned half: the recipe options it reads and the layout the plan's gate refused or accepted. */
interface ProsePdfPlan {
  readonly opts: ProsePdfOptions;
  readonly layout: ReturnType<typeof layoutProsePdf>;
  /** The host's font loaders, from the service options — the same fields `preparePdf` reads for the screenplay PDF. */
  readonly loaders: PdfFontLoaders;
}

/** One feed's shape: the channel facts and the candidate items, drafts among them (the render skips and names them). */
interface FeedPlan {
  readonly siteUrl: string;
  readonly channelTitle: string;
  readonly channelDescription?: string;
  readonly lang: string;
  /** RFC 4287's required byline: the recipe's `author`, the project's author, or the channel title. */
  readonly author: string;
  readonly items: readonly FeedItem[];
}

/** One document's article file, as the html compile knows it from the flat blocks and the manifest. */
interface HtmlArticlePlan {
  /** The file stem, unique within the compile: the document's slug, else its title made safe. */
  readonly name: string;
  readonly docId: string;
  readonly title: string;
  readonly body: string;
  /** A `publish.slug` set on the document — the article's file name is the route it publishes. */
  readonly slugged: boolean;
  /** The document's `publish` record, when it has one (web-publishing.md §2). */
  readonly publish?: PublishMeta;
}

/** The HTML article compile's shape: one file per document, under the recipe's frontMatter/htmlMode/css options. */
interface HtmlPlan {
  readonly standalone: boolean;
  readonly frontMatter: boolean;
  /** The stylesheet address the recipe names, emitted as `<link rel="stylesheet">` (web-publishing.md §3). */
  readonly css?: string;
  readonly lang: string;
  readonly articles: readonly HtmlArticlePlan[];
}

/** One prose compile's picture resolution: built at plan time (synchronously), run once at render. */
interface ProsePictures {
  /** The `pictures` mode this compile runs (`copy`/`link`/`drop` for Markdown, `placeholder`/`drop` for text). */
  readonly mode: PictureExportMode;
  /** The Markdown copy's assets folder beside the export: `<base>.assets`. Copy mode only. */
  readonly assetsDir?: string;
  /** The target's profile (pictures.md §4) plus whether bytes are embedded at all (plain text embeds none). */
  readonly spec: FigureTargetSpec & { readonly embed: boolean };
  /** The project's asset bytes, the host's transcoder and the registry records. */
  readonly host: FigureHost;
  /** Every figure placement in the flat blocks, in document order. */
  readonly refs: readonly ImageRef[];
  /** Set on first render: one resolution serves every file of the compile. */
  pack?: Promise<FigurePack>;
}



/** A media compile: the files its renderer produced in the plan, each with the name it is written under. */
interface MediaPlan extends PlanCommon {
  readonly kind: 'media';
  readonly files: readonly MediaFile[];
}

type CompilePlan = ProsePlan | MediaPlan;

/** What a bus compile plans before anything is reserved: the format, the file stem it is named by, and the plan. */
interface BusPlan {
  readonly format: ExportFormat;
  readonly base: string;
  readonly compiled: CompilePlan;
}

/** One file a compile writes, before its name is reserved: what it is called, what it is, and how it renders. */
interface RenderedFile {
  readonly name: string;
  readonly mimeType: string;
  /** Rendering is async for DOCX, EPUB, XLSX and the PDFs, so it runs inside the queue, in order. A text media file is already text. */
  readonly render: () => Promise<RenderedContents>;
}

interface EpubFacts {
  readonly language: string;
  readonly identifier: string;
  /** `urn:isbn:` form, when the writer gave one. */
  readonly isbn?: string;
  /** The cover, when the project names one that is in `assets/`. Its bytes are read when the EPUB renders. */
  readonly cover?: CoverSource;
}

/** A cover the project names: its asset id, and how to read its bytes (asynchronously, inside the queue). */
interface CoverSource {
  read(): Promise<{ readonly bytes: Uint8Array; readonly extension: string; readonly mime: string } | undefined>;
}

/** The three image types an EPUB cover can be, in the order their extensions are probed. */
const COVER_KINDS = [
  { extension: 'png', mime: 'image/png' },
  { extension: 'jpg', mime: 'image/jpeg' },
  { extension: 'webp', mime: 'image/webp' },
] as const;

/** The shape of an asset id (storyboard.md §2.2). A cover id that does not have it names no file, so it is ignored. */
const ASSET_ID = /^a_[0-9A-HJKMNP-TV-Z]{10}$/;

/**
 * The cover a project names, read from its `assets/` store when the EPUB renders. The file's extension is not stored in
 * the manifest, so each image type is probed in turn. A cover the store does not hold is left out, not refused: the book
 * is still a valid EPUB without one (epub-metadata.md: an absent cover emits no cover property).
 */
function coverSourceOf(
  readAsset: (path: string) => Promise<Uint8Array | null>,
  coverAssetId: string | null | undefined,
): CoverSource | undefined {
  if (coverAssetId === undefined || coverAssetId === null || !ASSET_ID.test(coverAssetId)) return undefined;
  return {
    async read() {
      for (const kind of COVER_KINDS) {
        const bytes = await readAsset(`assets/${coverAssetId}.${kind.extension}`);
        if (bytes !== null) return { bytes, extension: kind.extension, mime: kind.mime };
      }
      return undefined;
    },
  };
}

/** One file of an artifact port, or `null` when the port does not hold it. */
async function readArtifactBytes(artifacts: ArtifactFs, path: string): Promise<Uint8Array | null> {
  try {
    return await artifacts.readBytes(path);
  } catch (error) {
    if (error instanceof ArtifactNotFoundError) return null;
    throw error;
  }
}

/**
 * The calendar day a title page shows, as `YYYY-MM-DD` in the writer's own zone: the device-local day, the rule furniture's `localDayOf`
 * states for "today" (goals-progress.md A3). The exporter does not import furniture, so the rule is written here too. The UTC day is a
 * different day for part of every day in most zones, so a page compiled in the evening west of Greenwich would carry tomorrow's date.
 * The stamps the log and the EPUB's `dcterms:modified` keep, in UTC (epub-metadata.md), are not this function's.
 */
export function localDayOf(at: Date): string {
  const year = String(at.getFullYear()).padStart(4, '0');
  const month = String(at.getMonth() + 1).padStart(2, '0');
  const day = String(at.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Refuses a selection that names a node the tree does not hold. The recipe path refuses an unknown node as `not-found`
 * before the plan, and the selection path agrees here: an id that resolves to nothing would otherwise compile a
 * title-page-only artifact and report success. A fixed root (`root`, `manuscript`, `research`) is always a node.
 */
function requireKnownNodes(state: ProjectState, includeRootIds: readonly string[]): void {
  const known = new Set(state.manifest.tree.map((node) => node.id));
  const unknown = includeRootIds.filter((id) => !known.has(id));
  if (unknown.length > 0) throw new UnknownSelectionNodeError(unknown);
}

/**
 * The name an artifact is given when no recipe names it. A whole-book compile is the
 * project's title, not the title of the folder it is rooted at ("Manuscript"); a part
 * is named for its one node, or for the project and "(selection)" when there are
 * several.
 */
function outputTitle(state: ProjectState, includeRootIds: readonly string[], projectTitle: string): string {
  if (includeRootIds.length === 0) return projectTitle;
  if (includeRootIds.length > 1) return `${projectTitle} (selection)`;
  const id = includeRootIds[0];
  if (id === 'root' || id === 'manuscript') return projectTitle;
  const node = state.manifest.tree.find((candidate) => candidate.id === id);
  return node?.title ?? projectTitle;
}
