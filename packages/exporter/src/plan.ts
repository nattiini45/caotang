/**
 * A prose compile's plan ([exporter.md §2](../../../docs/architecture/exporter.md)): the shapes a plan takes, and the parts of a
 * prose plan that are read from the project rather than rendered — the HTML articles and the feed (web-publishing.md §3), the
 * pictures' policy (pictures.md §4) and the EPUB cover (epub-metadata.md). Every refusal here is raised before anything is reserved.
 */

import { FIXED_ROOT_IDS, type ProjectState } from '@caotang/store';
import type { PdfFontLoaders } from '@caotang/screenplay';
import { IMAGE_FORMATS, isAssetId } from '@caotang/pictures';
import { MediaRefusedError, UnknownSelectionNodeError } from './errors.js';
import type { CitationPlan } from './citations.js';
import type { RenderedContents } from './emit.js';
import { figureSourcesOf, type FigureHost, type FigurePack, type FigureRecord } from './figures.js';
import type { FlattenResult } from './flatten.js';
import type { MediaFile } from './media.js';
import { copySpec, docxSpec, epubSpec, type FigureTargetSpec } from './picture-profile.js';
import type { ImageRef } from './prose.js';
import type { FeedItem } from './render-feed.js';
import type { PublishMeta } from './render-html.js';
import type { RenderInput } from './render-input.js';
import type { layoutProsePdf, ProsePdfOptions } from './render-prose-pdf.js';
import { fileStem } from './template.js';
import type { CompileLogEntry, CompileOptions, ExportFormat, ExportSelection, FlatBlock, PictureExportMode } from './types.js';

export interface PlanRequest {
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
export interface ProsePlan extends PlanCommon {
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
export interface ProsePdfPlan {
  readonly opts: ProsePdfOptions;
  readonly layout: ReturnType<typeof layoutProsePdf>;
  /** The host's font loaders, from the service options — the same fields `preparePdf` reads for the screenplay PDF. */
  readonly loaders: PdfFontLoaders;
}

/** One feed's shape: the channel facts and the candidate items, drafts among them (the render skips and names them). */
export interface FeedPlan {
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
export interface HtmlPlan {
  readonly standalone: boolean;
  readonly frontMatter: boolean;
  /** The stylesheet address the recipe names, emitted as `<link rel="stylesheet">` (web-publishing.md §3). */
  readonly css?: string;
  readonly lang: string;
  readonly articles: readonly HtmlArticlePlan[];
}

/** One prose compile's picture resolution: built at plan time (synchronously), run once at render. */
export interface ProsePictures {
  /** The `pictures` mode this compile runs (`copy`/`link`/`drop` for Markdown, `placeholder`/`drop` for text). */
  readonly mode: PictureExportMode;
  /** The Markdown copy's assets folder beside the export: `<base>.assets`. Copy mode only. */
  readonly assetsDir?: string;
  /** The target's profile (pictures.md §4) plus whether bytes are embedded at all (plain text embeds none). */
  readonly spec: FigureTargetSpec & { readonly embed: boolean };
  /** The project's asset bytes, the host's transcoder and the registry records. */
  readonly host: FigureHost;
  /** Every figure placement in the flat blocks, in document order. Replaced by the cross-reference step when it numbers a caption in the body, so the pack reads the numbered caption. */
  refs: ImageRef[];
  /** Set on first render: one resolution serves every file of the compile. */
  pack?: Promise<FigurePack>;
}

/** A media compile: the files its renderer produced in the plan, each with the name it is written under. */
export interface MediaPlan extends PlanCommon {
  readonly kind: 'media';
  readonly files: readonly MediaFile[];
}

export type CompilePlan = ProsePlan | MediaPlan;

/** What a bus compile plans before anything is reserved: the format, the file stem it is named by, and the plan. */
export interface BusPlan {
  readonly format: ExportFormat;
  readonly base: string;
  readonly compiled: CompilePlan;
}

/** One file a compile writes, before its name is reserved: what it is called, what it is, and how it renders. */
export interface RenderedFile {
  readonly name: string;
  readonly mimeType: string;
  /** Rendering is async for DOCX, EPUB, XLSX and the PDFs, so it runs inside the queue, in order. A text media file is already text. */
  readonly render: () => Promise<RenderedContents>;
}

export interface EpubFacts {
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

/** How a prose format reads the recipe's `pictures` option (pictures.md §4). */
interface PicturePolicy {
  /** The mode when the recipe names none. */
  readonly initial: PictureExportMode;
  /** The modes the format honours as asked. */
  readonly honours: readonly PictureExportMode[];
  /** The nearest mode for one it does not honour, and the log note that names it; a format with one mode says nothing. */
  readonly nearest: PictureExportMode;
  readonly unread?: (asked: string) => string;
  /** The target's profile under the mode, and whether the bytes are embedded at all. */
  readonly spec: (options: CompileOptions, keepMetadata: boolean, mode: PictureExportMode) => FigureTargetSpec & { readonly embed: boolean };
}

/** The prose formats that place pictures. The HTML article, the feeds and the prose PDF place none. */
const PICTURE_POLICY: Partial<Record<ExportFormat, PicturePolicy>> = {
  md: {
    initial: 'copy',
    honours: ['copy', 'link', 'drop'],
    nearest: 'drop',
    unread: (asked) => `md: the pictures option '${asked}' is a plain-text one, so the pictures are left out with their text in their place`,
    spec: (_options, keepMetadata, mode) => ({ ...copySpec({ keepMetadata }), embed: mode === 'copy' }),
  },
  txt: {
    initial: 'placeholder',
    honours: ['placeholder', 'drop'],
    nearest: 'placeholder',
    unread: (asked) => `txt: the pictures option '${asked}' is a Markdown one, so a [Picture: …] line is written for each picture`,
    spec: (_options, keepMetadata) => ({ ...copySpec({ keepMetadata }), embed: false }),
  },
  docx: { initial: 'placeholder', honours: [], nearest: 'placeholder', spec: (_options, keepMetadata) => ({ ...docxSpec({ keepMetadata }), embed: true }) },
  epub: {
    initial: 'placeholder',
    honours: [],
    nearest: 'placeholder',
    spec: (options, keepMetadata) => ({ ...epubSpec({ maxPx: options.epubImageMaxPx, keepWebp: options.epubKeepWebp, keepMetadata }), embed: true }),
  },
};

/**
 * The picture half of a prose plan (pictures.md §4): the mode the recipe asks for, the assets folder a Markdown copy
 * writes, and the resolution plan the render runs. A mode the format does not read is honoured as its nearest mode and
 * named in the log, so a recipe saved for one format compiles under another without losing its meaning.
 */
export function picturesPlanOf(
  state: ProjectState,
  request: PlanRequest,
  blocks: readonly FlatBlock[],
  host: Pick<FigureHost, 'readAsset' | 'process'>,
): { readonly mode?: PictureExportMode; readonly assetsDir?: string; readonly notes: string[]; readonly plan?: ProsePictures } {
  const policy = PICTURE_POLICY[request.format];
  if (policy === undefined) return { notes: [] };
  const asked = request.options.pictures;
  const honoured = asked === undefined || policy.honours.includes(asked);
  const mode = honoured ? (asked ?? policy.initial) : policy.nearest;
  const notes = !honoured && asked !== undefined && policy.unread !== undefined ? [policy.unread(asked)] : [];
  const records = new Map<string, FigureRecord>();
  for (const record of state.manifest.assets ?? []) {
    if (typeof record?.id === 'string' && isAssetId(record.id)) records.set(record.id, record as FigureRecord);
  }
  const assetsDir = request.format === 'md' && mode === 'copy' ? `${request.base}.assets` : undefined;
  const plan: ProsePictures = {
    mode,
    ...(assetsDir === undefined ? {} : { assetsDir }),
    spec: policy.spec(request.options, request.options.keepPictureMetadata ?? false, mode),
    host: { ...host, records },
    refs: figureSourcesOf(blocks),
  };
  return { mode, ...(assetsDir === undefined ? {} : { assetsDir }), notes, plan };
}

/**
 * The documents an `html` compile writes one file each for (web-publishing.md §3): the flat blocks' scenes, named by
 * the document's slug or its title made safe, each carrying the `publish` record its node holds. Two documents that
 * resolve to the same stem are told apart by a `-2`/`-3` suffix, so the group reservation never sees a duplicate.
 */
export function htmlPlanOf(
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
export function feedPlanOf(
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

/**
 * The cover a project names, read from its `assets/` store when the EPUB renders. The file's extension is not stored in
 * the manifest, so each image type is probed in turn. A cover the store does not hold is left out, not refused: the book
 * is still a valid EPUB without one (epub-metadata.md: an absent cover emits no cover property).
 */
export function coverSourceOf(
  readAsset: (path: string) => Promise<Uint8Array | null>,
  coverAssetId: string | null | undefined,
): CoverSource | undefined {
  if (coverAssetId === undefined || coverAssetId === null || !isAssetId(coverAssetId)) return undefined;
  return {
    async read() {
      // The image types an EPUB cover can be, in the order their extensions are probed.
      for (const kind of Object.values(IMAGE_FORMATS)) {
        const bytes = await readAsset(`assets/${coverAssetId}.${kind.extension}`);
        if (bytes !== null) return { bytes, extension: kind.extension, mime: kind.mime };
      }
      return undefined;
    },
  };
}

/**
 * Refuses a selection that names a node the tree does not hold. The recipe path refuses an unknown node as `not-found`
 * before the plan, and the selection path agrees here: an id that resolves to nothing would otherwise compile a
 * title-page-only artifact and report success. A fixed root (`root`, `manuscript`, `research`) is always a node.
 */
export function requireKnownNodes(state: ProjectState, includeRootIds: readonly string[]): void {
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
export function outputTitle(state: ProjectState, includeRootIds: readonly string[], projectTitle: string): string {
  if (includeRootIds.length === 0) return projectTitle;
  if (includeRootIds.length > 1) return `${projectTitle} (selection)`;
  const id = includeRootIds[0];
  if (id === 'root' || id === 'manuscript') return projectTitle;
  const node = state.manifest.tree.find((candidate) => candidate.id === id);
  return node?.title ?? projectTitle;
}
