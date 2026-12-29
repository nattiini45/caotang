/**
 * The plan builders the exporter service calls (exporter.md §2): the draft facts of a prose compile (the flatten, the
 * template and the style notes) and a media format's plan (its synchronous renderer, so its refusals and counts are known
 * in the plan). `plan.ts` holds the plan shapes and the project readers; `exporter.ts` owns the service, builds the
 * prose plan around these and stages the render.
 */

import type { ProjectState } from '@caotang/store';
import type { AssetRecord } from '@caotang/video-prompt-pack';

import type { ExporterOptions } from './exporter.js';
import { flatten, type FlattenMatter, type FlattenResult } from './flatten.js';
import { readsImages } from './format-registry.js';
import { renderMedia } from './media.js';
import { definedOf } from './media/shared.js';
import type { MediaPlan, PlanRequest } from './plan.js';
import { SCENE_STYLE_ROWS, droppedStyleNotes } from './scene-style.js';
import { resolveTemplate, type ExportTemplate } from './template.js';
import type { CompileLogEntry, MediaFormat } from './types.js';

const NO_ASSETS: ReadonlyMap<string, AssetRecord> = new Map();

/** The facts of a prose compile's draft that the plan and a preview share. */
export interface DraftFacts {
  readonly template: ExportTemplate;
  readonly titlePage: boolean;
  readonly flat: FlattenResult;
  readonly tocIncluded: boolean;
  readonly notes: readonly string[];
}

/**
 * Stages 1 and 2 of a prose compile, and the facts of its log row that follow from them. The plan and {@link ExporterService.preview} both
 * call this, so the Draft is built from the same flatten, the same template and the same options as the compile, and cannot disagree with it.
 */
export function draftOf(
  options: Pick<ExporterOptions, 'sceneStyles'>,
  state: ProjectState,
  request: Pick<PlanRequest, 'selection' | 'format' | 'templateId' | 'options'>,
): DraftFacts {
  const { template, note: templateNote } = resolveTemplate(request.templateId);
  const titlePage = request.options.titlePage ?? template.titlePage;
  const wantToc = request.options.toc ?? template.toc;

  const styleRows = options.sceneStyles ?? SCENE_STYLE_ROWS;
  const o = request.options;
  const matter: FlattenMatter = {
    ...(o.abstract === undefined ? {} : { abstract: o.abstract }),
    ...(o.abbreviations === undefined ? {} : { abbreviations: o.abbreviations }),
    ...(o.appendix === undefined ? {} : { appendix: o.appendix }),
    ...(o.declaration === undefined ? {} : { declaration: o.declaration }),
    ...(o.declarationHeading === undefined ? {} : { declarationHeading: o.declarationHeading }),
    ...(o.listOfFigures === undefined ? {} : { listOfFigures: o.listOfFigures }),
    ...(o.listOfTables === undefined ? {} : { listOfTables: o.listOfTables }),
    ...(o.declarationPage === undefined ? {} : { declarationPage: o.declarationPage }),
  };
  const flat = flatten(state, request.selection, { titlePage, sceneStyles: styleRows, matter });
  // EPUB always carries a contents document (nav.xhtml, §3a), so its flag is on
  // whenever it has a chapter or a part to list; the other formats follow the recipe.
  const headings = flat.chapterCount + flat.partCount;
  // An article has no contents list: the `html` writer writes one file per document, each its own piece.
  const tocIncluded = request.format === 'epub' ? headings > 0 : request.format !== 'txt' && request.format !== 'html' && wantToc && headings > 0;

  const notes: string[] = [...flat.notes];
  if (templateNote !== undefined) notes.push(templateNote);
  notes.push(...droppedStyleNotes(flat.blocks, request.format, styleRows));
  return { template, titlePage, flat, tocIncluded, notes };
}

/** A media format's plan: its renderer runs now, because every media renderer is synchronous. */
export function planMedia(
  options: ExporterOptions,
  readAsset: (path: string) => Promise<Uint8Array | null>,
  state: ProjectState,
  request: PlanRequest,
  common: { readonly format: MediaFormat; readonly title: string; readonly author: string; readonly date: string; readonly language?: string; readonly identifier?: string },
): MediaPlan {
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
    // Only the shot list (CSV or XLSX) and the prompt pack name stored images, so only they ask for them: a folder whose images
    // cannot be listed refuses those three formats, and a script or a dialogue table still compiles.
    assets: readsImages(common.format) ? (options.assets?.(state) ?? NO_ASSETS) : NO_ASSETS,
    // The contact sheet reads its pictures' bytes when its file renders, from the same store the cover is read from.
    readAsset,
    // The recipe's own options: the screenplay PDF's scene numbers and continuation marks (screenplay.md §5.3), the paper and the
    // faces, the comic's bleed, crop marks and reading direction, and Colour emoji, whose absence is each format's own default.
    ...definedOf(request.options, [
      'sceneNumbers',
      'continued',
      'pageSize',
      'scriptFont',
      'paperFrames',
      'bleed',
      'cropMarks',
      'timelinePictures',
      'readingDirection',
      'colourEmoji',
    ]),
    // The host's fonts, picture converters and comic rasterizer.
    ...definedOf(options, [
      'processPicture',
      'loadComicFont',
      'rasterizeComic',
      'comicRasterSignal',
      'loadFallbackFont',
      'loadBoldFallbackFont',
      'loadEmojiFont',
      'loadColourEmoji',
      'loadArabicFont',
      'loadHebrewFont',
      'loadIndicFonts',
      'transcodePicture',
    ]),
    ...(common.format !== 'comic-epub' || common.identifier === undefined ? {} : { identifier: common.identifier }),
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
}
