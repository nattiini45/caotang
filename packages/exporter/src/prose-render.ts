/**
 * Stage 3 for the prose formats ([exporter.md §2](../../../docs/architecture/exporter.md)): the files a prose plan writes and the
 * renderer each format runs. Async as a whole, because the DOCX and EPUB libraries and the PDF's fonts are loaded lazily.
 */

import type { StyleFileReader } from '@caotang/csl';
import { extensionOfMime, finishPassthrough, mimeOfExtension, PictureRefusal, planPicture, sniffPicture, type PictureBytes } from '@caotang/pictures';
import { bibliographyHeading, boilerplateFor } from './boilerplate.js';
import { renderCompileCitations, rewriteInputBlocks } from './citations.js';
import { resolveCrossReferences } from './crossref.js';
import type { RenderedContents } from './emit.js';
import { figureSourcesOf, formatBytes, resolveFigures, usedAssetFilesOf, type FigurePack } from './figures.js';
import { EXPORT_MIME } from './format-registry.js';
import { imageSizeOf } from './image-size.js';
import { epubCoverSpec, profileForSource } from './picture-profile.js';
import { parseProse } from './prose.js';
import type { HtmlPlan, ProsePlan, RenderedFile } from './plan.js';
import { renderDocx } from './render-docx.js';
import { renderEpub, type EpubCover, type EpubInput } from './render-epub.js';
import { renderAtom, renderRss } from './render-feed.js';
import { renderHtmlArticle } from './render-html.js';
import type { RenderInput } from './render-input.js';
import type { FlatBlock } from './types.js';
import { drawProsePdf, prepareProsePdf } from './render-prose-pdf.js';
import { renderMarkdown, renderText } from './render-text.js';
import type { ExportFormat } from './types.js';

/**
 * The files a prose plan writes, each with the name it asks for and a way to render it. The HTML article is a file per document; a
 * feed is one file; every other prose format is its artifact, named by `proseName` — plus, for a Markdown copy, one file per used
 * picture at `<base>.assets/<file>` (pictures.md §4), rendered from the same resolved pack.
 */
export function proseFilesOf(compiled: ProsePlan, proseName: string, readCitationStyle: StyleFileReader): RenderedFile[] {
  if (compiled.format === 'html' && compiled.html !== undefined) return htmlFilesOf(compiled.html);
  if ((compiled.format === 'rss' || compiled.format === 'atom') && compiled.feed !== undefined) {
    const feed = compiled.feed;
    const renderFeed = compiled.format === 'rss' ? renderRss : renderAtom;
    return [
      {
        name: proseName,
        mimeType: EXPORT_MIME[compiled.format],
        render: async () => {
          const rendered = renderFeed({
            siteUrl: feed.siteUrl,
            channelTitle: feed.channelTitle,
            ...(feed.channelDescription === undefined ? {} : { channelDescription: feed.channelDescription }),
            lang: feed.lang,
            author: feed.author,
            at: compiled.at,
            items: feed.items,
          });
          return { contents: rendered.xml, notes: [...rendered.notes] };
        },
      },
    ];
  }
  const files: RenderedFile[] = [{ name: proseName, mimeType: EXPORT_MIME[compiled.format], render: () => renderProse(compiled, readCitationStyle) }];
  if (compiled.format === 'md' && compiled.pictures?.mode === 'copy') {
    for (const file of usedAssetFilesOf(compiled.flat.blocks)) {
      files.push({
        name: `${compiled.base}.assets/${file}`,
        mimeType: mimeOfExtension(file.slice(file.lastIndexOf('.') + 1)) ?? 'application/octet-stream',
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

/** The HTML article's files, one per document (web-publishing.md §3). */
function htmlFilesOf(html: HtmlPlan): RenderedFile[] {
  return html.articles.map((article) => ({
    name: `${article.name}.html`,
    mimeType: EXPORT_MIME.html,
    render: async () => {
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
      return { contents: text, notes: [] };
    },
  }));
}

/** One prose compile's picture resolution, run once however many files the compile writes. */
function ensureFigurePack(compiled: ProsePlan): Promise<FigurePack> {
  const pictures = compiled.pictures;
  if (pictures === undefined) return Promise.resolve({ figures: new Map(), images: [], notes: [] });
  pictures.pack ??= resolveFigures(pictures.refs, pictures.host, pictures.spec);
  return pictures.pack;
}

type ProseRenderer = (compiled: ProsePlan, input: RenderInput, notes: string[]) => Promise<RenderedContents>;

/** Each single-artifact prose format's renderer. The two string renderers are called directly; the rest load their engines lazily. */
const PROSE_RENDERERS: Partial<Record<ExportFormat, ProseRenderer>> = {
  md: async (_compiled, input, notes) => ({ contents: renderMarkdown(input, notes), notes }),
  txt: async (_compiled, input, notes) => ({ contents: renderText(input), notes }),
  docx: async (_compiled, input, notes) => ({ contents: await renderDocx(input, notes), notes }),
  epub: renderEpubArtifactFor,
  'prose-pdf': renderProsePdfFor,
};

/**
 * Stage 3's rendering for a prose format. The figures are resolved here, once per compile, and handed to the renderer with the
 * input; what resolution learns (a missing file, a missing alt, the export's image weight and its five heaviest pictures) goes into
 * the notes, which land in the compile log.
 */
async function renderProse(compiled: ProsePlan, readCitationStyle: StyleFileReader): Promise<RenderedContents> {
  const renderer = PROSE_RENDERERS[compiled.format];
  if (renderer === undefined) throw new Error(`"${compiled.format}" is not a prose format, so it has no prose renderer`);
  const notes: string[] = [];
  // Cross-references first: a format that numbers a caption in the text changes the body title the figure pack reads.
  const crossed = crossReferenceInput(compiled, notes);
  const pack = await ensureFigurePack(compiled);
  notes.push(...pack.notes);
  const cited = await citedInput(compiled, crossed, notes, readCitationStyle);
  // A review entry's offsets are into the stored body (review.md), so a DOCX compile that rewrote a body hands the
  // renderer the text those offsets are into as well; nothing else reads it.
  const reviewBodies = compiled.format === 'docx' && cited.review !== undefined ? storedBodiesOf(compiled.input.blocks) : undefined;
  return renderer(compiled, { ...cited, figures: pack, ...(reviewBodies === undefined ? {} : { reviewBodies }) }, notes);
}

/** Every scene's stored body, by document id: the text a review entry's offsets are into. */
function storedBodiesOf(blocks: readonly FlatBlock[]): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const block of blocks) if (block.kind === 'scene') out.set(block.docId, block.body);
  return out;
}

/**
 * The compile's cross-references (exporter.md §2): labels numbered in document order, every `@kind:name` reference rewritten to
 * the label's text, and the plan the renderers format captions and lists with. A compile whose bodies write no label and no
 * reference is handed back unchanged, so it compiles to the file it always did. The DOCX keeps the labels in its bodies, whose
 * SEQ fields number the captions; every other format has the number written into the text here.
 */
function crossReferenceInput(compiled: ProsePlan, notes: string[]): RenderInput {
  const input = compiled.input;
  const words = input.boilerplate ?? boilerplateFor(undefined);
  const result = resolveCrossReferences({ blocks: input.blocks, words, keepsLabels: compiled.format === 'docx' });
  notes.push(...result.notes);
  if (!result.used) return input;
  const rewritten = rewriteInputBlocks(input, result.bodies);
  // The Markdown and EPUB renderers take a figure's caption from the resolved pack, so when the rewrite numbered a caption
  // in the placement title the pack is rebuilt from the rewritten bodies.
  if (rewritten.blocks !== input.blocks && compiled.pictures !== undefined) compiled.pictures.refs = figureSourcesOf(rewritten.blocks);
  return { ...rewritten, crossref: result.plan };
}

/**
 * The compile's scenes with their `[@key]` citations rendered (csl.md §14), and the bibliography the format appends. The style and
 * its locale files are loaded through the host's reader once, and every format then sees the same bodies — so a note style's
 * markers are the footnote definitions the prose pipeline reads back, whichever file is written.
 *
 * A compile with no citation style, or whose bodies write no citation, is handed back unchanged and the `csl` package is never
 * loaded.
 */
async function citedInput(compiled: ProsePlan, base: RenderInput, notes: string[], readCitationStyle: StyleFileReader): Promise<RenderInput> {
  const plan = compiled.citations;
  if (plan === undefined) return base;
  const rendered = await renderCompileCitations(base.blocks, {
    plan,
    read: readCitationStyle,
    // A note style's markers number through the book, and the notes the bodies already carry come first.
    firstNote: 1,
  });
  notes.push(...rendered.notes);
  if (rendered.bibliography === '') return rewriteInputBlocks(base, rendered.bodies);
  const boilerplate = base.boilerplate ?? boilerplateFor(undefined);
  return rewriteInputBlocks(base, rendered.bodies, {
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
