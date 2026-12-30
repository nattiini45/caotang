/**
 * Manifest schema v1 — [project-format.md §2](docs/architecture/project-format.md).
 *
 * Transcribed from the spec, including the additive-by-construction fields
 * (codex, filters, goals, node timestamps, media-track types) and the
 * unknown-tolerant rules that make them safe.
 */

import type { CitationStyleId, CodexDetailField, ProjectHook, ProjectMacro, RecipeScriptFont, SceneNumbersOption } from '@caotang/bus';
import type { ReviewEntry } from '@caotang/review';

import type { AssetRecord, ReadAssetLink, ReadAssetRecord } from '@caotang/pictures';

import type { PermissionRule } from './agent-rules.js';

export type { AssetRecord, ProjectHook, ProjectMacro };

export const APP_ID = 'caotang';
export const CODEX_DETAILS_FORMAT_VERSION = 2;
export const CODEX_REFERENCES_FORMAT_VERSION = 3;
export const CODEX_RELATIONS_FORMAT_VERSION = 4;
/** halls.md §4.3: an entry of a type an older build would coerce to `other`. */
export const CODEX_TYPES_FORMAT_VERSION = 5;
export const FORMAT_VERSION = CODEX_TYPES_FORMAT_VERSION;

/** The codex types appended after `other` (halls.md §4.3); a project holding one is written at v5. */
const V5_CODEX_TYPES: ReadonlySet<string> = new Set(['source', 'term', 'authority']);

/** The lowest version a manifest's content needs, newest first: the first that applies wins. */
const VERSION_NEEDS: ReadonlyArray<readonly [number, (manifest: Manifest) => boolean]> = [
  [CODEX_TYPES_FORMAT_VERSION, (m) => m.codex?.some((entry) => V5_CODEX_TYPES.has(entry.type)) ?? false],
  [CODEX_RELATIONS_FORMAT_VERSION, (m) => m.codex?.some((entry) => (entry.relations?.length ?? 0) > 0) ?? false],
  [CODEX_REFERENCES_FORMAT_VERSION, (m) => m.codex?.some((entry) => (entry.references?.length ?? 0) > 0) ?? false],
  [CODEX_DETAILS_FORMAT_VERSION, (m) => (m.codexDetailFields?.length ?? 0) > 0 || (m.codex?.some((entry) => entry.details !== undefined) ?? false)],
];

export function requiredManifestVersion(manifest: Manifest): number {
  const need = VERSION_NEEDS.find(([, needs]) => needs(manifest));
  return need === undefined ? manifest.formatVersion : Math.max(manifest.formatVersion, need[0]);
}

/** Fixed roots, reserved and not deletable. */
export const FIXED_ROOT_IDS = ['root', 'manuscript', 'research'] as const;

export interface ProjectIdentity {
  /** "p_" + 10 base32 — generated once, immutable */
  id: string;
  name: string;
  createdAt: string;
  modifiedAt: string;
  /**
   * BCP-47 language tag, the source of EPUB's `dc:language` ([epub-metadata.md](docs/architecture/epub-metadata.md)).
   * Additive in format v1; absent means the export derives it from the app locale.
   */
  language?: string;
  /**
   * The EPUB unique identifier: `urn:uuid:…`, generated once and never regenerated, and
   * an optional ISBN (`urn:isbn:…`). Additive in format v1 (epub-metadata.md).
   */
  identifier?: { uuid: string; isbn?: string | null };
  /** An `assets/` file id used as the cover, or null for none (epub-metadata.md). */
  coverAssetId?: string | null;
  /**
   * The author, shown on the title page and as the EPUB `dc:creator` and the DOCX creator (exporter.md §2, {author}).
   * Additive in format v1; absent or empty means the exports carry no byline.
   */
  author?: string;
}

/** exporter.md §2's `ExportRecipe.options`: the per-recipe switches a compile reads. Every key is optional. */
export interface ExportRecipeOptions {
  /** The title page. Absent = the template's default. */
  titlePage?: boolean;
  /** The contents list where the format has one. Absent = the template's default. */
  toc?: boolean;
  /** Overrides the project author for this recipe only. */
  author?: string;
  /**
   * The academic template's title-page lines (exporter.md §2, Export templates). Each is printed under the title when it has
   * text and left out when it does not; the title page's date is always the compile day.
   */
  institution?: string;
  course?: string;
  supervisor?: string;
  /** The academic Deckblatt's further lines (exporter.md §2): Fachsemester, Modul, Semester and Matrikelnummer. Each prints when it has text. */
  subjectSemester?: string;
  module?: string;
  semester?: string;
  matriculationNumber?: string;
  /** A front-matter page's own wording, as Markdown (exporter.md §2); left out when empty. */
  abstract?: string;
  abbreviations?: string;
  /** The back-matter appendix's own wording (exporter.md §2); left out when empty. */
  appendix?: string;
  /** The declaration page's own wording, the writer's own (exporter.md §2). The page prints its heading and signature line even when this is empty. */
  declaration?: string;
  /** The declaration page's heading, over the project language's word (exporter.md §2). */
  declarationHeading?: string;
  /** The front matter lists the scenes' figures and tables (exporter.md §2). Absent = off. */
  listOfFigures?: boolean;
  listOfTables?: boolean;
  /** The book ends with the declaration page: its heading, the writer's wording and a signature line (exporter.md §2). Absent = off. */
  declarationPage?: boolean;
  /** `roman-arabic` numbers the front matter in lower roman and restarts the body at 1 (exporter.md §2). Absent = the format's own. Only DOCX reads it. */
  pageNumbering?: 'roman-arabic';
  /** The dialogue table's character limit (dialogue-narrative.md §4). Absent = no limit. */
  charLimit?: number;
  /** The screenplay PDF's scene numbers (screenplay.md §5.3). Absent = off. */
  sceneNumbers?: SceneNumbersOption;
  /** `(MORE)` and `(CONT'D)` across a page break in the screenplay PDF (screenplay.md §5.3). Absent = on. */
  continued?: boolean;
  /** The paper of the screenplay PDF (screenplay.md §5.3) and the contact sheet (storyboard.md §6). Absent = Letter for the first, A4 for the second. */
  pageSize?: 'A4' | 'Letter';
  /** The screenplay PDF's Latin face (screenplay.md §5.3). Absent = courier-prime. */
  scriptFont?: RecipeScriptFont;
  /** The contact sheet prints blank numbered frames to draw on (storyboard.md §6). Absent = off. */
  paperFrames?: boolean;
  /** Emoji print in colour in the screenplay PDF and the contact sheet (screenplay.md §5.3). Absent = the format's default: off for the screenplay PDF, on for the contact sheet. */
  colourEmoji?: boolean;
  /** The comic PDF carries its bleed (comics.md §5). Absent = on. A comic's reading direction is its book's, never a recipe's. */
  bleed?: boolean;
  /** The comic PDF draws crop marks outside the bleed (comics.md §5). Absent = off. */
  cropMarks?: boolean;
  /** The contents heading this recipe writes, over the project language's word (i18n.md §7.1). Absent = the language's own. */
  contentsLabel?: string;
  /**
   * How the prose exports treat the pictures placed in the bodies (pictures.md §4): Markdown reads `copy` (default),
   * `link` or `drop`; plain text reads `placeholder` (default) or `drop`.
   */
  pictures?: 'copy' | 'link' | 'drop' | 'placeholder';
  /** The EPUB's image long edge in pixels (pictures.md §4). Absent = 1600, never upscaled. */
  epubImageMaxPx?: number;
  /** Keep WebP pictures as WebP in the EPUB (Apple Books only). Absent = off. Only `epub` reads it. */
  epubKeepWebp?: boolean;
  /** Keep the pictures' private metadata in the exports. Absent = stripped on export. */
  keepPictureMetadata?: boolean;
  /** The timeline PDF draws each scene's pictures as thumbnails (timeline.md §9.1). Absent = off. Only `timeline-pdf` reads it. */
  timelinePictures?: boolean;
  /**
   * Where the prose formats put a footnote's text (exporter.md §3, the footnote engine): `footnote` (absent = this) at the
   * page's foot in DOCX and at the chapter's end in EPUB and plain text; `endnote` at the document's end in DOCX and the
   * book's end in EPUB and plain text. Markdown always keeps `[^n]` as written and never reads it.
   */
  notes?: 'footnote' | 'endnote';
  /** The teleprompter's wrap width in characters per line (av-script.md §5). Absent = the compile's default. Only `teleprompter` reads it. */
  teleprompterWidth?: number;
  /** The HTML article emits the YAML block a static-site generator reads (web-publishing.md §3). Absent = off. Only `html` reads it. */
  frontMatter?: boolean;
  /** The HTML article as a full document or as a fragment for a site template (web-publishing.md §3). Absent = standalone. Only `html` reads it. */
  htmlMode?: 'standalone' | 'fragment';
  /** The stylesheet the writer's site serves, emitted as the article's `<link rel="stylesheet">` (web-publishing.md §3). Only `html` reads it. */
  css?: string;
  /** The site's absolute https address: RSS's channel link and Atom's feed id (web-publishing.md §3). A feed compile refuses without it. Only `rss` and `atom` read it. */
  siteUrl?: string;
  /** `pdfa-2u` writes the prose PDF as PDF/A-2u (exporter.md §3): XMP metadata, an sRGB output intent, Unicode maps and a structure tree. Absent = a plain PDF. Only `prose-pdf` reads it. */
  pdfProfile?: 'pdfa-2u';
  /**
   * The citation style this recipe's compiles render the bodies' `[@key]` citations in (csl.md §14, halls.md §8.1). Absent: a body's
   * brackets stay as the writer wrote them, and no bibliography is written.
   */
  citationStyle?: CitationStyleId;
}

/**
 * A named, saved export configuration (exporter.md §2). Additive in format v1: a
 * project that never saved one has no `recipes` key at all.
 */
export interface ExportRecipe {
  name: string;
  includeRootIds: string[];
  format: string;
  templateId?: string;
  /** Additive: a recipe saved before options existed has none, and reads as "the template's defaults". */
  options?: ExportRecipeOptions;
}

/** v0.2 media-track widenings are loaders-tolerant: unknown types are kept, never dropped. */
export type NodeType = 'root' | 'folder' | 'document' | (string & {});

export interface TreeNode {
  id: string;
  parentId: string | null;
  type: NodeType;
  title: string;
  /** gap-encoded sibling order, multiples of 10 */
  order: number;
  /** vocabulary id or null; unknown values are kept and shown as an "unknown" chip */
  status: string | null;
  label: string | null;
  /** max 32 entries, each ≤ 64 chars */
  keywords: string[];
  /** ≤ 2000 chars */
  synopsis: string;
  /** ≤ 50_000 chars, plain Markdown, not a docs/ file in v0.1 */
  notes: string;
  /** additive — absent = node never matches date criteria */
  createdAt?: string;
  /** additive — app-owned; structure ops deliberately do not bump it */
  updatedAt?: string;
  /**
   * The media-track kind marker (project-format.md §2, media note): `screenplay` or `av-script` on a document,
   * `storyboard` or `show` on a folder, `branching` on a dialogue container. Absent on a plain node. Typed as a string because a later kind must
   * load as a kept, unknown value, not a refused one.
   */
  kind?: string;
  /**
   * The scene's export style (exporter.md §2, Per-scene styling): `normal` or `section`. Absent is `normal`. Typed as a string
   * because a later style must load as a kept, unknown value; the exporter renders one it does not know as `normal`.
   */
  style?: string;
  /**
   * A shot's stored metadata (storyboard.md §2.2). The store carries it as an object and does not read its fields:
   * `@caotang/storyboard` owns the vocabulary, and it checks what it reads.
   */
  shot?: Record<string, unknown>;
  /** A dialogue container's metadata (dialogue-narrative.md §2.1): speaker, locBaseline, engineTarget, autoLineIds. */
  dialogue?: Record<string, unknown>;
  /** Kept in the binder but left out of every compile (import-scrivener.md, decision: Scrivener IncludeInCompile = No). Additive in format v1; absent means included. */
  excludeFromCompile?: boolean;
  /**
   * A comic folder's book settings (comics.md §2). The store carries it as an object and does not read its fields:
   * `@caotang/comic` owns the vocabulary, loads it tolerantly and validates it on a write.
   */
  comic?: Record<string, unknown>;
  /** A comic page's stored value: its size, layout and panels (comics.md §2), carried unread like {@link TreeNode.comic}. */
  comicPage?: Record<string, unknown>;
  /**
   * A show folder's settings (av-script.md §2): feed title, description, default speaker, speech rate, cue vocabulary and
   * the feed's channel fields. The store carries it as an object and does not read its fields: `@caotang/script` does.
   */
  showMeta?: Record<string, unknown>;
  /** An episode document's settings (av-script.md §2): the enclosure, episode and season numbers, and two feed URLs. */
  episodeMeta?: Record<string, unknown>;
  /**
   * A document's publish metadata (web-publishing.md §2): slug, `publishedAt`, tags, `canonical`, `description` and
   * `layout`, tolerant of unknown keys. A document with no `publishedAt` is a draft; there is no separate flag. The
   * store carries it as an object and does not read its fields: the web-publishing exports do.
   */
  publish?: Record<string, unknown>;
}

export interface VocabularyTerm {
  id: string;
  name: string;
  color: string;
}

export interface Derived {
  /** rebuildable, allowed stale — never a reason to reject a manifest */
  wordCounts: Record<string, number>;
  computedAt: string;
  /** The words rule the counts were made with (word-count.ts); absent means 1. An older cache is rebuilt once, never a newer one. */
  ruleVersion?: number;
}

export type CodexIncludePolicy = 'always' | 'detected' | 'never' | 'manual';

/** codex.md §2's `EntrySource`; the offsets and time are optional so an older manifest still loads. */
/**
 * codex.md §2's `EntrySource`. `from`, `to` and `extractedAt` are in the spec, and
 * they are optional here so a manifest written before they were kept still loads;
 * the serializer writes whichever are present, so a citation is not shortened on
 * the way to disk.
 */
export interface CodexSource {
  docId: string;
  quote: string;
  from?: number;
  to?: number;
  extractedAt?: string;
}

/**
 * A `source` entry's bibliography line (halls.md §4.3, csl.md §14): what `[@key]` resolves to before the source shelf exists.
 * Every field is the writer's, and an absent one is left out of the rendered citation rather than invented.
 */
export interface CodexCitation {
  /** The key a `[@key]` names. Absent: the entry is not cited by key, and no `[@` resolves to it. */
  bibliographyKey?: string;
  /** CSL's item type for the work (`book`, `article-journal`, `chapter`, `report`, `thesis`, `webpage`, `legal_case`, `legislation`). Absent: `book`. */
  type?: string;
  /** The authors, `"Ada Example"` or `"Example, Ada"`, and `"{An Organisation}"` for a name that is whole. */
  authors?: string[];
  /** The year of publication. */
  year?: number;
  /** The work's own title, when the entry's name is not it. Fallback: the entry's `name`. */
  title?: string;
  publisher?: string;
}

export interface CodexEntry {
  id: string;
  name: string;
  aliases: string[];
  type: string;
  description: string;
  includePolicy: CodexIncludePolicy;
  caseSensitive: boolean;
  exclude: string[];
  /** node ids this entry is attached to */
  attachments: string[];
  keywords: string[];
  /**
   * Visual reference asset ids in `assets/` (video-prompt-pack.md §3): the images a prompt pack sends with a shot that
   * mentions this entry. Additive in format v1; absent reads as none, and the serializer omits the key when there are none.
   */
  visualRefs?: string[];
  /**
   * The citation fields a `source` entry carries (halls.md §4.3, csl.md §14): the bibliography line `[@key]` resolves to. They are
   * additive in format v1 and absent on every other type, so an entry that is not a source is byte-identical to before.
   */
  citation?: CodexCitation;
  details?: Record<string, unknown>;
  references?: unknown[];
  /** codex.md §2.3: outgoing relations to other entries, each `{ id, targetId, label? }`. */
  relations?: unknown[];
  /** additive (codex.md §10 K4) — missing on load = 'manual' */
  origin: 'manual' | 'agent' | 'import';
  sources: CodexSource[];
  /** Optional: the redundancy file carries no timestamps, so an entry the §5.4 rebuild restores has none, and none is invented. */
  /**
   * Optional, unlike codex.md §2's type. codex.md §3 fixes the redundancy file's
   * key list at nine keys — timestamps are not among them — so an entry restored
   * by the §5.4 rebuild genuinely has no known creation time. Absent means
   * "never recorded", and the serializer then omits the key, exactly as it does
   * for the additive `tree[].createdAt`. Stamping the recovery instant instead
   * would put a factually wrong date on a year-old entry.
   */
  createdAt?: string;
  updatedAt?: string;
}

/**
 * A saved binder filter (binder-filters §2). `root` is the scope restriction; absent means both roots are searched.
 * The furniture package reads the criteria, so the store keeps them as the JSON the writer saved.
 */
export interface SavedFilter {
  id: string;
  name: string;
  root?: 'manuscript' | 'research';
  criteria: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/**
 * A project goal (goals-progress §2.2). This is the spec's shape. The pre-spec `name` and `target`-only record is
 * gone, because its serializer wrote `"name": undefined` for a goal of the spec's shape, which is not valid JSON.
 */
export interface ProjectGoal {
  id: string;
  nodeId: string;
  /** `words`, `chars` (goals-progress §9.2), or estimated `pages` (goals-progress §11). Absent (an older manifest) means words. */
  metric: 'words' | 'chars' | 'pages';
  /** `project` (the default, absent when unset), or a weekly or monthly session window (goals-progress §9.3). */
  kind?: 'project' | 'weekly' | 'monthly';
  /**
   * A weekly goal's reset weekday (0 Sunday to 6 Saturday) or a monthly goal's reset day (1 to 28, or `last`), goals-progress §9.3.
   * Absent (and absent in every manifest written before it existed) means the default: the locale's first weekday, or the 1st.
   */
  resetDay?: number | 'last';
  /** What a section limit leaves out of its count (goals-progress §11). Absent means nothing is left out. */
  exclude?: ('footnotes' | 'references' | 'appendix' | 'captions')[];
  comparator: 'at-least' | 'at-most' | 'about';
  target: number;
  /** A calendar date, `YYYY-MM-DD`. Absent means open-ended. */
  deadline?: string;
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * The timeline's lens setting (timeline.md §3.8): which lens names the story's days, and the project's own calendar when it has one.
 * The calendar is kept as the JSON the writer's editor saved, because its schema belongs to `@caotang/timeline`, which sits above
 * the store; a definition from a newer build is therefore kept as it is and used only by a build that can read it.
 */
export interface ProjectTimelineSettings {
  /** `day` is the built-in lens; `calendar` is the project's calendar. Absent means the calendar when there is one, else the day lens. */
  lens?: 'day' | 'calendar';
  /** A version-1 calendar definition (`CalendarDefinition`), or the definition of a later version. */
  calendar?: Record<string, unknown>;
}

/** halls.md §4.1: the project's hall. `id` and `starter` may name a hall or starter a newer build defines; both are kept as written. */
export interface ProjectHall {
  id: string;
  /** The hall definition's version applied last; an integer ≥ 1. */
  version: number;
  /** The starter inside the hall, 1–40 characters. */
  starter?: string;
}

export interface Manifest {
  app: typeof APP_ID;
  formatVersion: number;
  project: ProjectIdentity;
  vocabulary: {
    statuses: VocabularyTerm[];
    labels: VocabularyTerm[];
  };
  tree: TreeNode[];
  derived: Derived;
  /** additive in v1; absent = empty codex */
  codex?: CodexEntry[];
  codexDetailFields?: CodexDetailField[];
  /** additive in v1 (binder-filters.md); absent = no saved queries */
  filters?: SavedFilter[];
  /** additive in v1 (goals-progress.md); absent = no goals */
  goals?: ProjectGoal[];
  /** additive in v1 (exporter.md §2); absent = no saved recipes */
  recipes?: ExportRecipe[];
  /**
   * additive in v1 (extensibility.md §10): the names of the skills the writer turned off, sorted. Absent = every skill is on. A skill
   * that is on is still not offered to the agent until the writer has reviewed it, and the review is not kept here.
   */
  disabledSkills?: string[];
  /**
   * additive in v1 (extensibility.md §10): the writer's macros, plan templates over registry tools, changed only by `macro.save` and
   * `macro.delete`. Absent = no macros. The shape is the bus's, which the load and the commands both check.
   */
  macros?: ProjectMacro[];
  /**
   * additive in v1 (agent-harness.md §4, Rules): the writer's rules for the agent that travel with the folder. Only `deny` and `ask` rules are
   * read, so a project file can restrict the agent and never grant it power. Absent = no rules.
   *
   * `hooks` (hooks.md): the writer's checks for the agent's calls, changed only by `hook.save` and `hook.delete`; only the `check` handler
   * is read from a file. Any other key under `agent` is kept as read and written back, so a newer build's key survives this build's save.
   */
  agent?: { rules?: PermissionRule[]; hooks?: ProjectHook[]; [other: string]: unknown };
  /**
   * additive in v1 (halls.md §4.1): the hall the writer chose and the version of its definition applied last. An id or starter this build
   * does not know is kept as written. Absent = no hall; a hall-less project writes no key.
   */
  hall?: ProjectHall;
  /**
   * additive in v1 (halls.md §4.1): the writer's display word for a codex type, keyed by the type's canonical id. A label never changes
   * the stored `entry.type`. A key that is not a codex type is dropped on load with a warning. Absent or empty writes no key.
   */
  codexTypeLabels?: Record<string, string>;
  /**
   * additive in v1 (review.md): each document's pending review, by document id — the suggestions and comments a redline left, as
   * offsets into that document's stored body. Absent = nothing pending anywhere; a document whose last suggestion was settled holds no
   * entry. An entry this build cannot read is dropped on load with a warning, as an unknown codex type label is; an id that is not a
   * document is kept as written and read by nobody.
   */
  review?: Record<string, ReviewEntry>;
  /** additive in v1 (timeline.md §3.8): the lens and the custom calendar. Absent = the built-in day lens. */
  timeline?: ProjectTimelineSettings;
  /**
   * additive in v1 (pictures.md §2.1): one record per picture file. Absent = no records yet; a used file with no record is given one by the
   * backfill. A record from a newer build keeps the fields this build does not know.
   */
  assets?: ReadAssetRecord[];
  /** additive in v1 (pictures.md §2.1): where a picture is placed, with one gap-ordered list per target. Absent = no links. */
  assetLinks?: ReadAssetLink[];
  /**
   * Entries of assets[] or assetLinks[] that could not be read, exactly as they were stored. Never a manifest key: the serializer writes
   * them back into their own array, so a record this build cannot read survives a save (pictures.md §2.1 load rules).
   */
  unreadableAssets?: unknown[];
  unreadableAssetLinks?: unknown[];
}
