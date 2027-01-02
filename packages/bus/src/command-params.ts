/**
 * The param types of every command — §9's "Params (essentials)" column.
 *
 * Re-exported by command.ts so a caller still imports them from the bus's command module. Each type is the
 * closed key set its descriptor in `descriptors*.ts` accepts, and the lift from `CommandParams` (below) to
 * `CommandRegistry` lives in command.ts: the registry maps every name to the type declared here.
 */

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
import type { ReviewSetParams } from './descriptors-review.js';
import type { ScriptSetEpisodeMetaParams, ScriptSetShowMetaParams } from './descriptors-av-script.js';
import type { RecipeScriptFont, SceneNumbersOption } from './descriptors-project.js';
import type { HookDraft } from './hook-rules.js';
import type { MacroDraft } from './macro-rules.js';
import type { ResearchGapParams, ResearchSaveParams, SourceAnnotateParams, SourceDeleteParams, SourceImportBatchParams, SourceImportParams, SourceReanchorParams, SourceRenameParams, SourceRetextParams, SourceSetMetaParams } from './descriptors-sources.js';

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
  'research.save': ResearchSaveParams;
  'research.gap': ResearchGapParams;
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
  'review.set': ReviewSetParams;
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

/**
 * `shot.importImage` (storyboard.md §3.1): a staged image written into `assets/` and set as the shot's `image`. The
 * bytes are not params (they would travel as JSON and be copied into the undo group), so the host stages them and names
 * the staging id. The shot is named by its node id, and an apply on a node that is not a shot is refused before any write.
 */
export type ShotImportImageParams = { nodeId: string; stagingId: string };

/**
 * `shot.importImages` (storyboard.md §6, the paper-photo round trip): several staged images, each written into `assets/` and set as its
 * own shot's `image`, as one command and so one undo group. The shots are named by node id, each at most once.
 */
export type ShotImportImagesParams = { items: { nodeId: string; stagingId: string }[] };

/**
 * `codex.importBatch` (codex.md §7.1): the writer's import of codex entries as one command and so one undo group. Each entry is
 * created with `origin: 'import'`, attached to the one document it cites: an existing document (`attachTo`) or a page this same
 * command creates (`page`, an index into `pages`). `cite` is the passage that names it, in UTF-16 offsets into that body.
 * `pages` are Research documents (the full text of a wiki article, say), created under `parentId`, which defaults to research.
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

/**
 * `mcp.invoke`'s params (extensibility.md §6). The bus holds the shape only: the validated call, and the
 * normalized one the external client returns, are the client's to build (`@caotang/mcp-client`).
 */
export type McpInvokeParams = {
  readonly serverKey: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly expectedPins?: readonly string[];
};

/**
 * `mcp.readResource`'s params (extensibility.md §6). `pickedBy` is the literal `'writer'`: the command is refused without it, and
 * only the writer's own picker sends it. `viaTemplate` names the listed resource template the URI comes through, when the URI is
 * not one the server lists itself.
 */
export type McpReadResourceParams = {
  readonly serverKey: string;
  readonly uri: string;
  readonly pickedBy: 'writer';
  readonly viaTemplate?: string;
};

/**
 * §9's `binder.setMeta` patch, with `status` and `label` as `string | null`
 *
 *
 * **Why `null` and not `string`, which is what §9's column reads.** project-format
 * §2 types both node fields as *"vocabulary id **or `null`**"*, so "this node has
 * no status" is a real, serialised value — and §5 gives this command
 * `undo: 'inverse'`, whose whole promise is *"the descriptor generates the **exact**
 * inverse command"*. With `status?: string`, the first `setMeta` on an unstatused
 * node has **no exact inverse at all**: the prior value is `null` and the patch
 * vocabulary cannot write it, so the undo group would restore a value the command
 * family cannot express. `status?` is presence-optional, so `null` reads
 * unambiguously as *present, and its value is null* = clear it, while absence stays
 * "leave this field alone".
 *
 * The alternative — refusing to set a field whose prior value is `null` — was
 * rejected because it refuses the first status a node is ever given. Logged with
 * the ambiguity.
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

/**
 * One provenance citation (codex.md §2, `EntrySource`): a verbatim slice of a
 * manuscript document that an entry's content was extracted from.
 *
 * `sources` is the one provenance field an op may carry. `origin` is not: it is
 * harness-owned from who issued the command (codex.md §2), and an op naming it is refused.
 * The citations are the extraction's own record, so the harness supplies them, and
 * the command checks their shape and that each names a real document.
 */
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

/**
 * `binder.create`'s params. The media track (storyboard.md §2.1, dialogue-narrative.md §2.1, screenplay.md §2.1)
 * widens `type` with the two media node types and adds `kind`, the marker a node carries. The validator pairs
 * them: a folder is plain, `storyboard` or `show`, a document is plain, `screenplay` or `av-script` (av-script.md §2), a
 * dialogue container is `branching`, and a shot takes no kind, because its kind is its type.
 */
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

/**
 * `format` is a bare string here on purpose. exporter.md §2's format enum joins
 * the media track post-v0.1, so the enum is the exporter's to define. Validating
 * against a fixed list in this type would either freeze it or refuse formats
 * the exporter will accept.
 *
 * **No `selection` field.** A single command carrying a scope would need one
 * shape for it, and the specs settle it differently: **one tool for the whole
 * manuscript, one for a part.** So
 * this is the whole manuscript and carries no scope at all, and
 * `export.compileSelection` below is the part.
 */
export type ExportCompileParams = { format: string; recipeName?: string; templateId?: string };

/**
 * A part: the nodes named, and nothing inferred. `includeRootIds` is a list of
 * node ids, **not** §2's `ExportSelection` object — that object carries
 * `docFilter?: (doc) => boolean`, a *function*, and a command's params are JSON
 * (they travel over MCP and are written to the activity log), so a callable
 * filter cannot be one. A caller that wants a filter resolves it to a node-id
 * list before sending. exporter.md §5 states this at the same level.
 *
 * `recipeName` names a saved recipe whose **options** apply to the part: the title page, the contents, the author and the
 * dialogue table's character limit. The recipe's own `includeRootIds` does not, because the part names its nodes itself.
 */
export type ExportCompileSelectionParams = { includeRootIds: string[]; format: string; templateId?: string; recipeName?: string };

export type ProjectDeleteNodeParams = { nodeId: string };

export type ViewSetSelectionParams = { nodeIds: string[] };

export type ViewSetActiveDocParams = { docId: string };

export type ViewSetScrollParams = { nodeId: string; offset: number };

export type ViewSetExpandedParams = { nodeId: string; expanded: boolean };

/** `null` clears the scope back to the manuscript default. */
export type ViewSetCorkboardScopeParams = { nodeId: string | null };

/**
 * coherence.md §7.1: one document's scene declarations, changed by a patch. The patch is
 * the closed set `SCENE_PATCH_KEYS` (coherence.ts), and the rule that applies it is shared
 * with the store, so this type is the shape a caller sends and the rule is what checks it.
 */
export type CoherenceSetSceneMetaParams = { docId: string; patch: ScenePatch };

/**
 * coherence.md §7.1: one finding's status. `dismissed` needs a `reason` from the picker and
 * is the writer's (the agent path is refused at the gate); `open` re-opens; `fixed` is the
 * writer's or, through the coherence tool after its postcondition, the agent's.
 */
export type CoherenceSetFindingStatusParams = {
  findingId: string;
  status: CoherenceStatusName;
  reason?: string;
  note?: string;
};

/**
 * coherence.md §7.1 and §8: one run removed from the run history, with the findings it created that nobody has touched.
 * Touched findings stay. Undo puts the run and those findings back.
 */
export type CoherenceDiscardRunParams = { runId: string };

/**
 * coherence.md §4.4 and §7.1: a knowledge fact added. The text is one sentence; `ruleId` and `entryId` link the world rule it
 * restates and the codex entry it is about. The `k_` id is minted by the apply.
 */
export type CoherenceAddKnowledgeFactParams = { text: string; ruleId?: string; entryId?: string };

/** coherence.md §7.1: the fields of a fact the call names change. `null` clears a link. */
export type CoherenceEditKnowledgeFactParams = { factId: string; text?: string; ruleId?: string | null; entryId?: string | null };

/** coherence.md §7.1: a fact removed, with every `learns` and `knows` pair that names it. */
export type CoherenceRemoveKnowledgeFactParams = { factId: string };

/**
 * The three reserved tree ids — project-format §2: *"Reserved ids: `root`,
 * `manuscript`, `research` (fixed roots, not deletable)"*.
 *
 * **Duplicated deliberately.** The canonical copy is `packages/store`'s
 * `FIXED_ROOT_IDS`, and the bus cannot import it: the dependency runs store →
 * bus. The list could move here and have the store re-export it; until then
 * the two copies are kept equal by hand.
 */
export const FIXED_ROOT_IDS = ['root', 'manuscript', 'research'] as const;

export function isFixedRootId(id: string): boolean {
  return (FIXED_ROOT_IDS as readonly string[]).includes(id);
}

/**
 * Project export param shapes. Each is the closed key set its descriptor in `descriptors-project.ts` accepts.
 */

/** `project.rename`: the project's title. The root node carries the same title, and the apply keeps them equal. */
export type ProjectRenameParams = { title: string };
export type ProjectRestoreRunParams = { readonly runId: string };

/**
 * `project.setMetadata`: the EPUB and byline fields (epub-metadata.md). A key left out is left alone; `null` clears
 * the field. The cover is named by an asset id: `project.importAsset` mints one for a file it writes, and an undo of a
 * cover change restores the id it replaced, so the reference can always name a file that was written. `null` removes it.
 */
export type ProjectSetMetadataParams = {
  patch: {
    author?: string | null;
    language?: string;
    isbn?: string | null;
    coverAssetId?: string | null;
  };
};

/**
 * `project.importAsset`: write a staged image into `assets/` and set it as the target. The bytes are not params (they
 * would travel as JSON and be copied into the undo group), so the host stages them and names the staging id here.
 */
export type ProjectImportAssetParams = { stagingId: string; target: 'cover' };

/**
 * `skill.import` (extensibility.md §10): take one skill folder the writer chose into the project. The files are not params. The host
 * stages them and names the staging id, as it does an image, and the apply refuses a name that is taken or a folder over a cap.
 */
export type SkillImportParams = { stagingId: string };

/** `skill.write`: one text file of a skill, created or replaced. A new skill starts with its `SKILL.md`. */
export type SkillWriteParams = { name: string; path: string; text: string };

/** `skill.delete`: the whole skill, every file of it. */
export type SkillDeleteParams = { name: string };

/** `skill.setEnabled`: whether the agent may be told about the skill. The skill's files are not touched. */
export type SkillSetEnabledParams = { name: string; enabled: boolean };

/**
 * `extension.install` (extensions.md §3): install one bundle the writer chose, in app scope. The bundle's files are not params. The host
 * reads the zip or folder, stages the files and names the staging id, as it does a skill; the apply refuses every bundle the reader
 * refuses, and nothing is active before the writer's click. An installed name with a different pin is the update flow (§3.6).
 */
export type ExtensionInstallParams = { stagingId: string };

/** `extension.setEnabled`: whether the extension's parts may be offered. The installed files are not touched. */
export type ExtensionSetEnabledParams = { name: string; enabled: boolean };

/** `extension.remove` (extensions.md §3.7): the pin and the extension's own state, never a project's files. */
export type ExtensionRemoveParams = { name: string };

/**
 * `project.setInstructions` (context-assembly.md §2, layer LI): replace the text of `CAOTANG.md`. An empty text leaves the file empty, which
 * keeps an `AGENTS.md` beside it unread. `expectedDigest` is the digest of the text the caller read (`textDigest`); the write is refused
 * when the file is no longer that text.
 */
export type ProjectSetInstructionsParams = { text: string; expectedDigest?: string };

/**
 * `memory.write`: create or update one memory note and its line in `memory/MEMORY.md`. `expectedDigest` is the digest of the note body the
 * caller read, for an update; a new note carries none. The note's `modified`, `origin` and `sourceTurn` are the apply's, never params.
 */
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

/**
 * `vocabulary.upsert`: create a term, or update one by `id`. A created term's id is the apply's to mint from its name,
 * so a caller that names no id is told the one it got in the activity row.
 */
export type VocabularyUpsertParams = { kind: VocabularyKind; id?: string; name: string; color: string };

/** `vocabulary.remove`: drop a term. Nodes that hold it are detached (set to no status or label), and the undo restores them. */
export type VocabularyRemoveParams = { kind: VocabularyKind; id: string };

/** exporter.md §2 recipe options, in the shape the manifest stores them. */
export type RecipeOptionsParams = {
  titlePage?: boolean;
  toc?: boolean;
  author?: string;
  /** The academic template's title-page lines (exporter.md §2). Absent: not printed. */
  institution?: string;
  course?: string;
  supervisor?: string;
  /** The academic Deckblatt's further lines (exporter.md §2): Fachsemester, Modul, Semester, Matrikelnummer. Absent: not printed. */
  subjectSemester?: string;
  module?: string;
  semester?: string;
  matriculationNumber?: string;
  /** The front and back matter pages' own wording (exporter.md §2). Absent or empty: no page (except the declaration). */
  abstract?: string;
  abbreviations?: string;
  appendix?: string;
  declaration?: string;
  /** The declaration page's heading, over the project language's word (exporter.md §2). */
  declarationHeading?: string;
  /** The front matter lists of figures and of tables (exporter.md §2). Absent: off. */
  listOfFigures?: boolean;
  listOfTables?: boolean;
  /** The book ends with the declaration page, its heading and a signature line (exporter.md §2). Absent: off. */
  declarationPage?: boolean;
  /** `roman-arabic`: front matter in lower roman, the body restarted at 1 (exporter.md §2). Absent: the format's own. Only DOCX reads it. */
  pageNumbering?: 'roman-arabic';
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
  /**
   * How the prose exports treat the pictures placed in the bodies (pictures.md §4): Markdown reads `copy`, `link`
   * or `drop`, plain text `placeholder` or `drop`. Absent: the format's own default.
   */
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
  /**
   * The citation style a compile renders the bodies' `[@key]` citations in (csl.md §14, halls.md §8.1): one of the shipped
   * styles. Absent: the brackets are left as the writer wrote them and no bibliography is written.
   */
  citationStyle?: CitationStyleId;
};

/**
 * The `pictures` recipe option's values (pictures.md §4): `copy`, `link` and `drop` are the Markdown modes,
 * `placeholder` and `drop` the plain-text ones. Declared beside the runtime list in `descriptors-project.ts` and
 * re-exported here, where the recipe options (and their consumers) already read the bus's types.
 */
export type PictureMode = 'copy' | 'link' | 'drop' | 'placeholder';

/**
 * Where the screenplay PDF prints scene numbers (screenplay.md §5.3): off by default.
 * Declared beside the runtime list in `descriptors-project.ts` and re-exported here,
 * where the recipe options (and their consumers) already read the bus's types.
 */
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
