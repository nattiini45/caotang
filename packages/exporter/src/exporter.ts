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

import { ApplyRefusal, type CommandError } from '@caotang/bus';
import { readEntry, type ReviewEntry } from '@caotang/review';
import { ArtifactNotFoundError, identifierUrn, type ArtifactFs, type ProjectState } from '@caotang/store';
import type { AssetRecord } from '@caotang/video-prompt-pack';
import type { ComicLetteringFontLoader, FontLoader } from '@caotang/pdf-fonts';
import type { ProcessPicture } from '@caotang/pictures';
import type { StyleFileReader } from '@caotang/csl';
import type { PictureTranscoder } from './render-contact-sheet.js';
import type { IndicFontLoaders } from './indic-font.js';
import type { ComicRasterizer } from './comic-raster.js';
import { createEmitter, isSkippedRendered, splitRendered, type ByteArtifacts, type Emitter, type EmitFailure } from './emit.js';
import type { ExportJob } from './export-job.js';
import { publishBusPlan, requestOfDispatch, type ExportDispatch } from './bus.js';
import { MediaRefusedError, NoPersistentIdentifierError, UnknownExportFormatError } from './errors.js';
import { artifactName, hasTextProof } from './format-registry.js';
import { type SceneStyleRow } from './scene-style.js';
import type { CoherenceReportWords } from './coherence-report.js';
import { draftOf, planMedia } from './compile-plan.js';
import { recipesOf, resolveRequest } from './recipes.js';
import { definedOf, pdfFontLoaders } from './media/shared.js';
import { boilerplateFor } from './boilerplate.js';
import { citationPlanOf, readsCitations } from './citations.js';
import {
  coverSourceOf,
  feedPlanOf,
  htmlPlanOf,
  outputTitle,
  picturesPlanOf,
  requireKnownNodes,
  type BusPlan,
  type CompilePlan,
  type EpubFacts,
  type PlanRequest,
  type ProsePdfPlan,
  type RenderedFile,
} from './plan.js';
import { proseFilesOf } from './prose-render.js';
import type { RenderInput } from './render-input.js';
import { layoutProsePdf, type ProsePdfOptions } from './render-prose-pdf.js';
import { fileStem } from './template.js';
import {
  isExportFormat,
  isMediaFormat,
  type CompileLogEntry,
  type ExportCommandOutcome,
  type ExportCommandPortShape,
  type ExportCommandRequest,
  type ExportFile,
  type ExportFormat,
  type ExportPreviewFacts,
  type ExportMetadataInput,
  type ExportResult,
  type Exporter,
  type ExporterClock,
} from './types.js';

export { EXPORT_MIME } from './format-registry.js';
export { recipesOf };
export type { ExportDispatch } from './bus.js';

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

const systemClock: ExporterClock = { now: () => Date.now() };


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
      return planMedia(options, readAsset, state, request, {
        format: request.format,
        title,
        author,
        date,
        ...(language === undefined || language === '' ? {} : { language }),
        ...(metadata.identifier === undefined ? {} : { identifier: metadata.identifier }),
      });
    }

    const { template, flat, tocIncluded, notes: draftNotes } = draftOf(options, state, request);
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
    const pictures = picturesPlanOf(state, request, flat.blocks, { readAsset, process: options.processPicture });
    notes.push(...pictures.notes);

    // The bodies' `[@key]` citations (csl.md §14): the recipe names one style, the plan records it with the codex's sources, and
    // the render resolves them. A recipe that names none, or a compile whose bodies write no `[@`, keeps every body's bytes and
    // never loads the style set.
    const citations = readsCitations(request.format) ? citationPlanOf(state, request.options.citationStyle, flat.blocks, metadata.language) : undefined;

    const boilerplate = boilerplateFor(metadata.language, { contents: request.options.contentsLabel });
    // The pending review each document still holds (review.md), which only a DOCX compile carries: tracked changes and
    // comments are Word's own, and every other format writes the accepted body as it stands.
    const review = request.format === 'docx' ? reviewEntriesOf(state) : undefined;
    const input: RenderInput = {
      blocks: flat.blocks,
      title,
      author,
      ...(request.options.institution === undefined ? {} : { institution: request.options.institution }),
      ...(request.options.course === undefined ? {} : { course: request.options.course }),
      ...(request.options.supervisor === undefined ? {} : { supervisor: request.options.supervisor }),
      ...(request.options.subjectSemester === undefined ? {} : { subjectSemester: request.options.subjectSemester }),
      ...(request.options.module === undefined ? {} : { module: request.options.module }),
      ...(request.options.semester === undefined ? {} : { semester: request.options.semester }),
      ...(request.options.matriculationNumber === undefined ? {} : { matriculationNumber: request.options.matriculationNumber }),
      ...(request.options.pageNumbering === undefined ? {} : { pageNumbering: request.options.pageNumbering }),
      ...(request.options.pageSize === undefined ? {} : { pageSize: request.options.pageSize }),
      date,
      template,
      toc: tocIncluded && request.format !== 'epub',
      contentsLabel: boilerplate.contents,
      boilerplate,
      ...(request.options.notes === undefined ? {} : { notes: request.options.notes }),
      ...(pictures.mode === undefined ? {} : { pictures: pictures.mode }),
      ...(pictures.assetsDir === undefined ? {} : { assetsDir: pictures.assetsDir }),
      ...(review === undefined ? {} : { review }),
    };

    // The prose PDF (exporter.md §3): laid out at plan time, so a compile that prints nothing is refused
    // before anything is reserved, and the fonts are loaded when the file renders, not before.
    let prosePdf: ProsePdfPlan | undefined;
    if (request.format === 'prose-pdf') {
      const pdfOpts: ProsePdfOptions = {
        ...(metadata.language === undefined ? {} : { language: metadata.language }),
        ...definedOf(request.options, ['pageSize', 'scriptFont', 'colourEmoji', 'notes']),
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
      prosePdf = { opts: pdfOpts, layout, loaders: pdfFontLoaders(options) };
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
      for (const file of filesOf(compiled, base)) {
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
        const resolved = resolveRequest(options, state, request);
        const planRequest: PlanRequest = { ...resolved.plan, at: clock.now() };
        if (isMediaFormat(resolved.format)) {
          // A media format does not flatten into blocks of its own: it renders in the plan, so its gates refuse here and the entry has its counts.
          const { entry } = plan(state, planRequest);
          return { kind: 'media', ...factsOf(resolved.format, entry) };
        }
        // The Draft stops short of the plan's artifact checks (an EPUB's identifier, its cover): it is the content, which the compile would write.
        const { flat, titlePage, tocIncluded, notes } = draftOf(options, state, planRequest);
        return {
          kind: 'draft',
          blocks: flat.blocks,
          titlePage,
          ...factsOf(resolved.format, { ...flat, blockCount: flat.blocks.length, tocIncluded, notes }),
        };
      } catch (error) {
        return { kind: 'refused', error: refusalIn(error) };
      }
    },

    async proof(request) {
      const state = options.readState();
      try {
        // The request resolves as the compile's does, so a request the compile would refuse is refused here too, whatever its format.
        const resolved = resolveRequest(options, state, request);
        // A binary container has no Proof here, and nothing is rendered for it.
        if (!hasTextProof(resolved.format)) return { kind: 'none', format: resolved.format };
        // The compile's own plan and renderer: the Proof is the file the compile would write.
        const compiled = plan(state, { ...resolved.plan, at: clock.now() });
        const [first, ...rest] = filesOf(compiled, resolved.base);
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
        return { kind: 'refused', error: refusalIn(error) };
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
        return refusalIn(error);
      }
    },
  };

  /**
   * The synchronous half of a bus compile, shared by the apply and by {@link ExporterService.refusalOf}: every refusal the compile can
   * raise (the format, the recipe, the binary byte store, and each gate of the plan), and the plan itself. Nothing is reserved or written.
   */
  function planForBus(state: ProjectState, request: ExportCommandRequest): BusPlan {
    const { format, base, plan: planRequest } = resolveRequest(options, state, request);
    return { format, base, compiled: plan(state, { ...planRequest, at: request.at }) };
  }


  function compileForBus(state: ProjectState, request: ExportCommandRequest): ExportCommandOutcome {
    const busPlan = planForBus(state, request);
    return publishBusPlan(emitter, busPlan, filesOf(busPlan.compiled, busPlan.base), request.notes?.() ?? []);
  }

  /**
   * The files a plan writes, each with the name it asks for and a way to render it. A prose compile's files are named under the stem
   * `base` (`prose-render.ts`); a media compile's files are already named, and its text files already rendered.
   */
  function filesOf(compiled: CompilePlan, base: string): RenderedFile[] {
    if (compiled.kind === 'prose') return proseFilesOf(compiled, artifactName(base, compiled.format), citationFileReader);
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
 * Each document's pending review, by document id (review.md), read through the entry reader so a half-written entry is
 * never trusted. `undefined` when the project holds none, so the plan is the one it always was.
 */
function reviewEntriesOf(state: ProjectState): ReadonlyMap<string, ReviewEntry> | undefined {
  const held = state.manifest.review;
  if (held === undefined) return undefined;
  const entries = new Map<string, ReviewEntry>();
  for (const [docId, value] of Object.entries(held)) {
    const entry = readEntry(value);
    if (entry !== null) entries.set(docId, entry);
  }
  return entries.size === 0 ? undefined : entries;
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

/** The refusal an apply would get for `error`; anything that is not a refusal is a defect, and it is thrown on. */
function refusalIn(error: unknown): CommandError {
  if (error instanceof ApplyRefusal) return error.error;
  throw error;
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
