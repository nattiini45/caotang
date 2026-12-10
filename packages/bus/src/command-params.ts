/** The param types of every command — §9's "Params (essentials)" column. Re-exported by command.ts. */

import type { CodexDetailChanges, CodexDetailField } from './codex-details.js';
import type { CodexReferenceEdit } from './codex-references.js';
import type { CodexRelationEdit } from './codex-relations.js';
import type { CitationStyleId } from './citation-styles.js';
import type { CoherenceStatusName, ScenePatch } from './coherence.js';
import type {
  BinderDeleteFilterParams,
  BinderSaveFilterParams,
  ProjectDeleteGoalParams,
  ProjectSaveGoalParams,
} from './descriptors-furniture.js';
import type {
  DialogueImportInkParams,
  DialogueSetMetaParams,
  ScreenplayImportParams,
} from './descriptors-script.js';
import type { ProjectSetCalendarParams } from './descriptors-calendar.js';
import type { TimelineApplyParams } from './timeline.js';
import type {
  ComicCreateBookParams,
  ComicDeriveParams,
  ComicLetterParams,
  ComicScriptFromPagesParams,
  ComicSetBookParams,
  ComicSetPageParams,
  ComicSetScriptParams,
} from './descriptors-comic.js';
import type {
  AssetDeleteParams,
  AssetImportBatchParams,
  AssetImportParams,
  AssetLinkParams,
  AssetMakeDocumentLevelParams,
  AssetRelinkParams,
  AssetRepinParams,
  AssetReorderLinksParams,
  AssetSetLinkMetaParams,
  AssetSetMetaParams,
  AssetStoreWorkingCopiesParams,
  AssetSweepParams,
  AssetUnlinkParams,
} from './descriptors-pictures.js';
import type { AssetTranscribeParams } from './descriptors-transcription.js';
import type { ImportTreeParams } from './descriptors-import.js';
import type { HallApplyParams, HallClearParams } from './descriptors-halls.js';
import type { ScriptSetEpisodeMetaParams, ScriptSetShowMetaParams } from './descriptors-av-script.js';
import type { RecipeScriptFont, SceneNumbersOption } from './descriptors-project.js';
import type { HookDraft } from './hook-rules.js';
import type { MacroDraft } from './macro-rules.js';
import type { SourceAnnotateParams, SourceDeleteParams, SourceImportBatchParams, SourceImportParams, SourceReanchorParams, SourceRenameParams, SourceRetextParams, SourceSetMetaParams } from './descriptors-sources.js';


/** The param shape each name validates to — §9's "Params (essentials)" column. */
export interface CommandParams {
  'binder.create': BinderCreateParams;
  'binder.move': BinderMoveParams;
  'binder.rename': BinderRenameParams;
  'binder.setMeta': BinderSetMetaParams;
  'binder.setSynopsis': BinderSetSynopsisParams;
  'binder.setPublish': BinderSetPublishParams;
  'notes.set': NotesSetParams;
  'notes.append': NotesAppendParams;
  'doc.write': DocWriteParams;
  'editor.insert': EditorInsertParams;
  'editor.replaceRange': EditorReplaceRangeParams;
  'codex.upsert': CodexUpsertParams;
  'codex.attach': CodexAttachParams;
  'export.compile': ExportCompileParams;
  'export.compileSelection': ExportCompileSelectionParams;
  'project.deleteNode': ProjectDeleteNodeParams;
  'view.setSelection': ViewSetSelectionParams;
  'view.setActiveDoc': ViewSetActiveDocParams;
  'view.setScroll': ViewSetScrollParams;
  'view.setExpanded': ViewSetExpandedParams;
  'view.setCorkboardScope': ViewSetCorkboardScopeParams;
  'coherence.setSceneMeta': CoherenceSetSceneMetaParams;
  'coherence.setFindingStatus': CoherenceSetFindingStatusParams;
  'coherence.discardRun': CoherenceDiscardRunParams;
  'coherence.addKnowledgeFact': CoherenceAddKnowledgeFactParams;
  'coherence.editKnowledgeFact': CoherenceEditKnowledgeFactParams;
  'coherence.removeKnowledgeFact': CoherenceRemoveKnowledgeFactParams;
  'mcp.invoke': McpInvokeParams;
  'mcp.readResource': McpReadResourceParams;
  'storyboard.create': StoryboardCreateCommandParams;
  'shot.create': ShotCreateCommandParams;
  'shot.setMeta': ShotSetMetaCommandParams;
  'project.rename': ProjectRenameParams;
  'project.restoreRun': ProjectRestoreRunParams;
  'project.setMetadata': ProjectSetMetadataParams;
  'project.importAsset': ProjectImportAssetParams;
  'vocabulary.upsert': VocabularyUpsertParams;
  'vocabulary.remove': VocabularyRemoveParams;
  'recipe.save': RecipeSaveParams;
  'recipe.delete': RecipeDeleteParams;
  'binder.saveFilter': BinderSaveFilterParams;
  'binder.deleteFilter': BinderDeleteFilterParams;
  'project.saveGoal': ProjectSaveGoalParams;
  'project.deleteGoal': ProjectDeleteGoalParams;
  'shot.importImage': ShotImportImageParams;
  'shot.importImages': ShotImportImagesParams;
  'screenplay.import': ScreenplayImportParams;
  'dialogue.importInk': DialogueImportInkParams;
  'dialogue.setMeta': DialogueSetMetaParams;
  'script.setShowMeta': ScriptSetShowMetaParams;
  'script.setEpisodeMeta': ScriptSetEpisodeMetaParams;
  'skill.import': SkillImportParams;
  'skill.write': SkillWriteParams;
  'skill.delete': SkillDeleteParams;
  'skill.setEnabled': SkillSetEnabledParams;
  'extension.install': ExtensionInstallParams;
  'extension.setEnabled': ExtensionSetEnabledParams;
  'extension.remove': ExtensionRemoveParams;
  'timeline.apply': TimelineApplyParams;
  'project.setCalendar': ProjectSetCalendarParams;
  'asset.import': AssetImportParams;
  'asset.importBatch': AssetImportBatchParams;
  'asset.setMeta': AssetSetMetaParams;
  'asset.transcribe': AssetTranscribeParams;
  'asset.setLinkMeta': AssetSetLinkMetaParams;
  'asset.link': AssetLinkParams;
  'asset.unlink': AssetUnlinkParams;
  'asset.makeDocumentLevel': AssetMakeDocumentLevelParams;
  'asset.repin': AssetRepinParams;
  'asset.reorderLinks': AssetReorderLinksParams;
  'asset.delete': AssetDeleteParams;
  'asset.sweep': AssetSweepParams;
  'asset.relink': AssetRelinkParams;
  'asset.storeWorkingCopies': AssetStoreWorkingCopiesParams;
  'source.import': SourceImportParams;
  'source.importBatch': SourceImportBatchParams;
  'source.annotate': SourceAnnotateParams;
  'source.rename': SourceRenameParams;
  'source.setMeta': SourceSetMetaParams;
  'source.delete': SourceDeleteParams;
  'source.retext': SourceRetextParams;
  'source.reanchor': SourceReanchorParams;
  'comic.createBook': ComicCreateBookParams;
  'comic.setBook': ComicSetBookParams;
  'comic.setPage': ComicSetPageParams;
  'comic.setScript': ComicSetScriptParams;
  'comic.scriptFromPages': ComicScriptFromPagesParams;
  'comic.derive': ComicDeriveParams;
  'comic.letter': ComicLetterParams;
  'project.setInstructions': ProjectSetInstructionsParams;
  'memory.write': MemoryWriteParams;
  'memory.forget': MemoryForgetParams;
  'macro.save': MacroSaveParams;
  'macro.delete': MacroDeleteParams;
  'hook.save': HookSaveParams;
  'hook.delete': HookDeleteParams;
  'codex.importBatch': CodexImportBatchParams;
  'binder.importTree': ImportTreeParams;
  'hall.apply': HallApplyParams;
  'hall.clear': HallClearParams;
}

/**
 * `storyboard.create` (storyboard.md §3.1): the `<Scene Title> — Shots` folder. `scene` is the scene facts the plan
 * was made against, which the apply checks, so a scene that moved or changed after the card was shown is refused.
 */
export type StoryboardCreateCommandParams = {
  readonly id: string;
  readonly parentId: string;
  readonly title: string;
  readonly scene: { readonly id: string; readonly parentId: string; readonly revision: number };
};

/** `shot.create` (storyboard.md §3.1): one shot card, carrying its stored metadata. */
export type ShotCreateCommandParams = {
  readonly id: string;
  readonly parentId: string;
  readonly title: string;
  readonly stored: Readonly<Record<string, unknown>>;
};

/**
 * `shot.setMeta` (storyboard.md §3.1): a whole stored `shot` value written over a shot's stored one. `expect` is the
 * value the plan read (`null` when the shot had none), and the apply refuses when it no longer holds, so an undo
 * is simply the same command with the two values swapped.
 */
export type ShotSetMetaCommandParams = {
  readonly nodeId: string;
  readonly stored: Readonly<Record<string, unknown>> | null;
  readonly expect: unknown;
};

/** `shot.importImage` (storyboard.md §3.1): a staged image set as the shot's `image`. Bytes are staged by the host, never params. */
export type ShotImportImageParams = { nodeId: string; stagingId: string };

/** `shot.importImages` (storyboard.md §6): several staged images, each set on its own shot, as one undo group. */
export type ShotImportImagesParams = { items: { nodeId: string; stagingId: string }[] };

/**
 * `codex.importBatch` (codex.md §7.1): entries created with `origin: 'import'`, each attached to the document it cites (`attachTo`) or a
 * page this command creates (`page`, an index into `pages`); `cite` is UTF-16 offsets into that body.
 */
export type CodexImportBatchEntry = {
  name: string;
  aliases?: string[];
  type?: string;
  description?: string;
  includePolicy?: string;
  caseSensitive?: boolean;
  exclude?: string[];
  keywords?: string[];
  /** Outgoing relations this import creates, to entries of this batch or the existing codex, named by their name or alias. */
  relations?: { target: string; label?: string }[];
  attachTo?: string;
  page?: number;
  cite: { from: number; to: number; quote: string };
};
export type CodexImportPage = { title: string; body: string };
export type CodexImportBatchParams = { entries: CodexImportBatchEntry[]; pages?: CodexImportPage[]; parentId?: string };

/** `mcp.invoke` (extensibility.md §6): the shape only; `@caotang/mcp-client` validates and normalizes the call. */
export type McpInvokeParams = {
  readonly serverKey: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly expectedPins?: readonly string[];
};

/** `mcp.readResource` (extensibility.md §6): `pickedBy` is required, and `viaTemplate` names the listed template an unlisted URI comes through. */
export type McpReadResourceParams = {
  readonly serverKey: string;
  readonly uri: string;
  readonly pickedBy: 'writer';
  readonly viaTemplate?: string;
};


/**
 * §9's `binder.setMeta` patch. `status` and `label` take `null` (clear), because project-format §2 types them "vocabulary id or null" and
 * §5's exact inverse of the first status a node gets must be able to write `null`; absence leaves the field alone.
 */
export type MetaPatch = {
  status?: string | null;
  label?: string | null;
  keywords_add?: string[];
  keywords_remove?: string[];
  /** The scene's export style (exporter.md §2): one of `SCENE_STYLES`, or `null` to clear it. `normal` and `null` both read as no style. */
  style?: string | null;
};

/** The scene styles (exporter.md §2, Per-scene styling). A closed vocabulary that grows by spec change; `normal` is the default and the same as absent. */
export const SCENE_STYLES = ['normal', 'section'] as const;

/** One provenance citation (codex.md §2, `EntrySource`): a verbatim slice of a document. The harness supplies them; `origin` is never an op field. */
export type CodexSourceCitation = {
  docId: string;
  quote: string;
  from: number;
  to: number;
  extractedAt: string;
};

/**
 * A `source` entry's citation fields, as `codex.upsert` patches them (halls.md §4.3, csl.md §14): the same keys the entry stores,
 * each `null` meaning "clear it". `bibliographyKey` is the one a `[@key]` resolves to.
 */
export type CodexCitationChanges = {
  bibliographyKey?: string | null;
  type?: string | null;
  authors?: string[] | null;
  year?: number | null;
  title?: string | null;
  publisher?: string | null;
};

export type CodexUpsertOp = {
  action: 'create' | 'update';
  id?: string;
  name?: string;
  aliases?: string[];
  type?: string;
  description?: string;
  includePolicy?: string;
  caseSensitive?: boolean;
  exclude?: string[];
  attachTo?: string[];
  detachFrom?: string[];
  keywords?: string[];
  sources?: CodexSourceCitation[];
  /** video-prompt-pack.md §3: the asset ids of the entry's visual references. An update replaces the list. */
  visualRefs?: string[];
  /** halls.md §4.3, csl.md §14: the bibliography line a `source` entry is cited by. An update patches the keys it names, and `null` clears one. */
  citation?: CodexCitationChanges | null;
  details?: CodexDetailChanges;
  referenceEdits?: CodexReferenceEdit[];
  relationEdits?: CodexRelationEdit[];
};

// Type aliases, not interfaces: an alias gets the implicit index signature `Record<string, unknown>` positions need.

/** `binder.create`: the media track adds node types and `kind`, which the validator pairs with the type (storyboard.md §2.1, screenplay.md §2.1). */
export type BinderCreateParams = {
  parentId: string;
  type: 'folder' | 'document' | 'shot' | 'dialogue' | 'comic-page';
  title: string;
  kind?: 'screenplay' | 'storyboard' | 'branching' | 'show' | 'av-script' | 'comic-script';
};

export type BinderMoveParams = { nodeId: string; newParentId: string; index: number };

export type BinderRenameParams = { nodeId: string; title: string };

export type BinderSetMetaParams = { nodeId: string; patch: MetaPatch };

export type BinderSetSynopsisParams = { nodeId: string; synopsis: string };

/**
 * The fields `binder.setPublish` patches (web-publishing.md §2). A named key sets the field; `null` clears it; a key
 * left out is untouched — the same patch discipline as {@link MetaPatch}. A document with no `publishedAt` is a draft.
 */
export type PublishPatch = {
  slug?: string | null;
  publishedAt?: string | null;
  tags?: string[] | null;
  canonical?: string | null;
  description?: string | null;
  layout?: string | null;
};

/** The publish fields, in spec order — shared by the descriptor's validation and the store's apply. */
export const PUBLISH_FIELD_NAMES = ['slug', 'publishedAt', 'tags', 'canonical', 'description', 'layout'] as const;

export type BinderSetPublishParams = { nodeId: string; patch: PublishPatch };

export type NotesSetParams = { nodeId: string; notes: string };

export type NotesAppendParams = { nodeId: string; text: string; divider?: boolean };

export type DocWriteParams = { docId: string; body: string; expectedRevision?: number };

export type EditorInsertParams = {
  docId: string;
  offset: number;
  text: string;
  expectedRevision?: number;
};

export type EditorReplaceRangeParams = {
  docId: string;
  range: { from: number; to: number };
  text: string;
  expectedRevision?: number;
};

export type CodexUpsertParams = { entries: CodexUpsertOp[]; detailField?: CodexDetailField };

export type CodexAttachParams = { entryId: string; attachTo: string[]; detachFrom: string[] };

/** The whole manuscript, with no scope field (exporter.md §2): `export.compileSelection` is the part. `format` is checked by the descriptor. */
export type ExportCompileParams = { format: string; recipeName?: string; templateId?: string };

/**
 * A part: the nodes named, as JSON ids rather than exporter.md §2's `ExportSelection` (whose filter is a function). `recipeName` lends its
 * options, not its `includeRootIds`.
 */
export type ExportCompileSelectionParams = { includeRootIds: string[]; format: string; templateId?: string; recipeName?: string };

export type ProjectDeleteNodeParams = { nodeId: string };

export type ViewSetSelectionParams = { nodeIds: string[] };

export type ViewSetActiveDocParams = { docId: string };

export type ViewSetScrollParams = { nodeId: string; offset: number };

export type ViewSetExpandedParams = { nodeId: string; expanded: boolean };

/** `null` clears the scope back to the manuscript default. */
export type ViewSetCorkboardScopeParams = { nodeId: string | null };

/** coherence.md §7.1: one document's scene declarations, changed by a `SCENE_PATCH_KEYS` patch (coherence.ts). */
export type CoherenceSetSceneMetaParams = { docId: string; patch: ScenePatch };

/** coherence.md §7.1: one finding's status. `dismissed` needs a `reason` and is the writer's alone. */
export type CoherenceSetFindingStatusParams = {
  findingId: string;
  status: CoherenceStatusName;
  reason?: string;
  note?: string;
};

/** coherence.md §7.1, §8: one run removed, with the untouched findings it created. */
export type CoherenceDiscardRunParams = { runId: string };

/** coherence.md §4.4, §7.1: a knowledge fact added; the apply mints its `k_` id. */
export type CoherenceAddKnowledgeFactParams = { text: string; ruleId?: string; entryId?: string };

/** coherence.md §7.1: the fields of a fact the call names change. `null` clears a link. */
export type CoherenceEditKnowledgeFactParams = { factId: string; text?: string; ruleId?: string | null; entryId?: string | null };

/** coherence.md §7.1: a fact removed, with every `learns` and `knows` pair that names it. */
export type CoherenceRemoveKnowledgeFactParams = { factId: string };

/** The reserved tree ids (project-format §2), not deletable. A copy of the store's `FIXED_ROOT_IDS`, which the bus cannot import. */
export const FIXED_ROOT_IDS = ['root', 'manuscript', 'research'] as const;

export function isFixedRootId(id: string): boolean {
  return (FIXED_ROOT_IDS as readonly string[]).includes(id);
}

/** `project.rename`: the project's title. The root node carries the same title, and the apply keeps them equal. */
export type ProjectRenameParams = { title: string };
export type ProjectRestoreRunParams = { readonly runId: string };

/** `project.setMetadata` (epub-metadata.md): a key left out is untouched, `null` clears it; the cover is an asset id. */
export type ProjectSetMetadataParams = {
  patch: {
    author?: string | null;
    language?: string;
    isbn?: string | null;
    coverAssetId?: string | null;
  };
};

/** `project.importAsset`: a staged image written into `assets/` and set as the target. */
export type ProjectImportAssetParams = { stagingId: string; target: 'cover' };

/** `skill.import` (extensibility.md §10): one staged skill folder taken into the project. */
export type SkillImportParams = { stagingId: string };

/** `skill.write`: one text file of a skill, created or replaced. A new skill starts with its `SKILL.md`. */
export type SkillWriteParams = { name: string; path: string; text: string };

/** `skill.delete`: the whole skill, every file of it. */
export type SkillDeleteParams = { name: string };

/** `skill.setEnabled`: whether the agent may be told about the skill. The skill's files are not touched. */
export type SkillSetEnabledParams = { name: string; enabled: boolean };

/** `extension.install` (extensions.md §3): one staged bundle installed in app scope; a different pin for an installed name is an update (§3.6). */
export type ExtensionInstallParams = { stagingId: string };

/** `extension.setEnabled`: whether the extension's parts may be offered. The installed files are not touched. */
export type ExtensionSetEnabledParams = { name: string; enabled: boolean };

/** `extension.remove` (extensions.md §3.7): the pin and the extension's own state, never a project's files. */
export type ExtensionRemoveParams = { name: string };

/** `project.setInstructions` (context-assembly.md §2, LI): the text of `CAOTANG.md`, refused when the file no longer has `expectedDigest`. */
export type ProjectSetInstructionsParams = { text: string; expectedDigest?: string };

/** `memory.write`: one memory note and its index line; `expectedDigest` guards an update. The note's provenance fields are the apply's. */
export type MemoryWriteParams = {
  slug: string;
  type: 'style' | 'preference' | 'process' | 'reference';
  title: string;
  body: string;
  expectedDigest?: string;
};

/** `memory.forget`: remove one memory note and its index line. The writer's alone. */
export type MemoryForgetParams = { slug: string };

/** `macro.save` (extensibility.md §10): create a macro, or replace the one with the same id. The store mints the id of a new one. */
export type MacroSaveParams = { macro: MacroDraft };

/** `macro.delete`: remove one macro. The project's content is not touched. */
export type MacroDeleteParams = { macroId: string };

/** `hook.save` (hooks.md): create a hook, or replace the one with the same id. The store mints the id of a new one. */
export type HookSaveParams = { hook: HookDraft };

/** `hook.delete`: remove one hook. The project's content is not touched. */
export type HookDeleteParams = { hookId: string };

/** The two vocabularies (project-format.md §2). */
export type VocabularyKind = 'status' | 'label';

/** `vocabulary.upsert`: create a term (the apply mints its id from the name), or update one by `id`. */
export type VocabularyUpsertParams = { kind: VocabularyKind; id?: string; name: string; color: string };

/** `vocabulary.remove`: drop a term. Nodes that hold it are detached (set to no status or label), and the undo restores them. */
export type VocabularyRemoveParams = { kind: VocabularyKind; id: string };

/** exporter.md §2 recipe options, in the shape the manifest stores them. */
export type RecipeOptionsParams = {
  titlePage?: boolean;
  toc?: boolean;
  author?: string;
  charLimit?: number;
  /** The screenplay PDF's scene numbers (screenplay.md §5.3). */
  sceneNumbers?: SceneNumbersOption;
  /** `(MORE)` and `(CONT'D)` across a page break in the screenplay PDF (screenplay.md §5.3). */
  continued?: boolean;
  /** The paper of the screenplay PDF (screenplay.md §5.3) and the contact sheet (storyboard.md §6). Absent: Letter for the first, A4 for the second. */
  pageSize?: RecipePageSize;
  /** The screenplay PDF's Latin face (screenplay.md §5.3). Absent: courier-prime. */
  scriptFont?: RecipeScriptFont;
  /** The contact sheet prints blank numbered frames to draw on (storyboard.md §6). */
  paperFrames?: boolean;
  /** The comic PDF carries its bleed (comics.md §5). Absent is on. */
  bleed?: boolean;
  /** The comic PDF draws crop marks outside the bleed (comics.md §5). Absent is off. */
  cropMarks?: boolean;
  /** The contents heading this recipe writes, over the project language's word (i18n.md §7.1). */
  contentsLabel?: string;
  /** How the prose exports treat placed pictures (pictures.md §4). Absent: the format's own default. */
  pictures?: PictureMode;
  /** The EPUB's image long edge in pixels (pictures.md §4). Absent: 1600. */
  epubImageMaxPx?: number;
  /** Keep WebP pictures as WebP in the EPUB, Apple Books only (pictures.md §4 C1). Absent is off. Only `epub` reads it. */
  epubKeepWebp?: boolean;
  /** Keep the pictures' private metadata in the exports (pictures.md §4). Absent is stripped on export. */
  keepPictureMetadata?: boolean;
  /** The timeline PDF draws each scene's pictures as thumbnails (timeline.md §9.1). Absent is off. Only `timeline-pdf` reads it. */
  timelinePictures?: boolean;
  /** The teleprompter's wrap width in characters per line (av-script.md §5). Only `teleprompter` reads it. */
  teleprompterWidth?: number;
  /** Emoji print in colour in the screenplay PDF and the contact sheet (screenplay.md §5.3, storyboard.md §6). Absent: the format's default. */
  colourEmoji?: boolean;
  /** Where the prose formats put a footnote's text (exporter.md §3). Absent: footnote — page foot in DOCX, chapter end in EPUB and plain text; endnote: document end, book end. */
  notes?: 'footnote' | 'endnote';
  /** The HTML article emits the YAML block a static-site generator reads (web-publishing.md §3). Absent: off. Only `html` reads it. */
  frontMatter?: boolean;
  /** The HTML article as a full document or as a fragment for a site template (web-publishing.md §3). Absent: standalone. Only `html` reads it. */
  htmlMode?: HtmlModeOption;
  /** The stylesheet the writer's site serves, emitted as the article's `<link rel="stylesheet">` (web-publishing.md §3). Only `html` reads it. */
  css?: string;
  /** The site's absolute https address: RSS's channel link and Atom's feed id (web-publishing.md §3). A feed compile refuses without it. Only `rss` and `atom` read it. */
  siteUrl?: string;
  /** `pdfa-2u` writes the prose PDF as PDF/A-2u (exporter.md §3). Absent: a plain PDF. Only `prose-pdf` reads it. */
  pdfProfile?: 'pdfa-2u';
  /** The shipped style `[@key]` citations render in (csl.md §14, halls.md §8.1). Absent: the brackets stay and no bibliography is written. */
  citationStyle?: CitationStyleId;
};

/** The `pictures` recipe option (pictures.md §4): `copy`, `link`, `drop` for Markdown; `placeholder`, `drop` for plain text. */
export type PictureMode = 'copy' | 'link' | 'drop' | 'placeholder';

/** Declared beside their runtime lists in `descriptors-project.ts`. */
export type { RecipeScriptFont, SceneNumbersOption };

/** The paper of a PDF (screenplay.md §5.3, storyboard.md §6), a recipe option. */
export type RecipePageSize = 'A4' | 'Letter';

/** The HTML article's two shapes (web-publishing.md §3), a recipe option. */
export type HtmlModeOption = 'standalone' | 'fragment';

/** `recipe.save`: a named export configuration. Saving a name that exists replaces it. */
export type RecipeSaveParams = {
  name: string;
  includeRootIds: string[];
  format: string;
  templateId?: string;
  options?: RecipeOptionsParams;
};

/** `recipe.delete`: remove a saved recipe by name. */
export type RecipeDeleteParams = { name: string };
