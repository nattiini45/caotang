/**
 * Command envelope & descriptors — [command-bus.md §2](docs/architecture/command-bus.md).
 *
 * The load-bearing invariant: `validate` is **pure and total**. A command that
 * passes validation cannot fail mid-apply for validation reasons. That is what
 * lets undo be compensation-based and lets the agent harness pre-validate a whole
 * plan before showing it.
 */

import type { CommandError, Result } from './result.js';
import type { CodexDetailChanges, CodexDetailField } from './codex-details.js';
import type { CodexReferenceEdit } from './codex-references.js';
import type { CodexRelationEdit } from './codex-relations.js';
import type { ActivityReport } from './activity-log.js';
import type { CitationStyleId } from './citation-styles.js';
import type { CoherenceStatusName, ScenePatch, SceneMetaRecord } from './coherence.js';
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
import type { AssetLink, ReadAssetLink, ReadAssetRecord } from '@caotang/pictures';
import type { ImportTreeParams } from './descriptors-import.js';
import type { HallApplyParams, HallClearParams } from './descriptors-halls.js';
import type { ScriptSetEpisodeMetaParams, ScriptSetShowMetaParams } from './descriptors-av-script.js';
import type { RecipeScriptFont, SceneNumbersOption } from './descriptors-project.js';
import type { HookDraft } from './hook-rules.js';
import type { MacroDraft } from './macro-rules.js';
import type { SourceAnnotateParams, SourceDeleteParams, SourceImportBatchParams, SourceImportParams, SourceReanchorParams, SourceRenameParams, SourceRetextParams, SourceSetMetaParams } from './descriptors-sources.js';

/**
 * §9's closed v0.1 registry, in the order the spec tabulates it.
 *
 * This is the **only** source of the name set. `CommandRegistry` is a mapped
 * type over `CommandName`, so adding a name here without writing its entry is a
 * **compile error** — the closed set is enforced by the type system, not by a
 * test that notices a week later. `test/registry.test.ts` reads §9's table out
 * of the spec and asserts the two agree, which is the other half.
 *
 * **What that test covers, stated exactly:** it compares the name set and **two** of §9's columns —
 * `agentRisk` and `undo` — plus, the **Params (essentials)** column
 * against the keys each `validate` emits, plus §9's one nested literal
 * (`binder.setMeta`'s `patch` fields) against `PATCH_KEYS`.
 *
 * **The word "emits" is the limit of it, and the limit is real.** A descriptor's
 * `ok({...})` payload is the only accepted-key list a `validate` can be observed
 * through, so an undeclared key a descriptor *accepts and drops* is still
 * invisible there — measured: `binder.rename {nodeId, title, order: 99}` comes
 * back `{nodeId, title}` and stays green. Refusing it is that change's
 * decision, and this comment claims nothing about it either way.
 *
 * **A second limit, measured.** The comparison's
 * payload is built from §9's own parse, so a key that *leaves* §9 is invisible
 * to it whenever the descriptor treats that key as optional — the two sides
 * shrink together. A key §9 *gains* reds it; a key §9 *loses* does not, unless
 * the descriptor happens to require that key. The `DECLARED_PARAMS` table is
 * what closes this, and it is compared to §9 in the same harness.
 *
 * `CodexUpsertOp` is **still** a code-side statement of codex.md §2's entry
 * fields, held by no spec-parity test. §9 does not expand `entries:
 * CodexUpsert[]`, so the gap sits outside the column the parity test reads. Both
 * obligations are logged in docs/decisions.md, where the first is closed.
 *
 * Reads are not commands (§9): modules read the store directly. `sessions.jsonl`
 * appends are session-tracker side-effects of doc writes, not commands.
 */
export const COMMAND_NAMES = [
  'binder.create',
  'binder.move',
  'binder.rename',
  'binder.setMeta',
  'binder.setSynopsis',
  'binder.setPublish',
  'notes.set',
  'notes.append',
  'doc.write',
  'editor.insert',
  'editor.replaceRange',
  'codex.upsert',
  'codex.attach',
  'export.compile',
  'export.compileSelection',
  'project.deleteNode',
  'view.setSelection',
  'view.setActiveDoc',
  'view.setScroll',
  // The two view names ui-modules §1 and §3.1 require. §9 tabulates them with the other view rows.
  'view.setExpanded',
  'view.setCorkboardScope',
  // The coherence module's two mutations (coherence.md §7.1). §9 tabulates them, with coherence.md named in their notes.
  'coherence.setSceneMeta',
  'coherence.setFindingStatus',
  // The run history's one removal (coherence.md §7.1, §8). It joins the module's rows the same way the two above do.
  'coherence.discardRun',
  // The knowledge facts of coherence.json (coherence.md §4.4, §7.1). A removal takes the scene declarations that name the fact.
  'coherence.addKnowledgeFact',
  'coherence.editKnowledgeFact',
  'coherence.removeKnowledgeFact',
  // The one command an external tool call rides (extensibility.md §6). It is a v0.2 addition, and §9
  // tabulates it with its reason. Its descriptor is the one `@caotang/mcp-client` builds, and its apply reaches a server,
  // so the store registry takes both as an injected option (`ProjectCommandOptions.mcpInvoke`). Without that, the name is refused.
  'mcp.invoke',
  // The one read the writer asks for from a connected server (extensibility.md §6): a resource they picked. `agentRisk: 'never'` and
  // refused without `pickedBy: 'writer'`, so an agent cannot issue it. Injected like `mcp.invoke` (`ProjectCommandOptions.mcpReadResource`).
  'mcp.readResource',
  // The storyboard module's three shot commands (storyboard.md §3.1 and §4). They are the bus shape
  // `@caotang/storyboard`'s `commands.ts` was written against, and §9 tabulates them. Their applies come from the store
  // registry, injected (`ProjectCommandOptions.shots`), because the guards they run belong to the storyboard module.
  'storyboard.create',
  'shot.create',
  'shot.setMeta',
  // Project export: the project block (epub-metadata.md), the saved export recipes (exporter.md §2), the
  // vocabulary (project-format.md §2) and the cover import. §9 tabulates them.
  'project.rename',
  'project.restoreRun',
  'project.setMetadata',
  'project.importAsset',
  'vocabulary.upsert',
  'vocabulary.remove',
  'recipe.save',
  'recipe.delete',
  // The saved-filter and project-goal commands (binder-filters §5, goals-progress §4). §9 tabulates them.
  // Their applies are the store's (`commands-furniture.ts`), because the lists they write are the manifest's `filters[]` and `goals[]`.
  'binder.saveFilter',
  'binder.deleteFilter',
  'project.saveGoal',
  'project.deleteGoal',
  // Storyboard: one shot's image, written from a staged file and set as its `image` in one undo group (storyboard.md
  // §3.1). Its apply is the store's (`commands-shot-image.ts`), and its descriptor is `descriptors-shot-image.ts`.
  'shot.importImage',
  // The paper-photo round trip's batch (storyboard.md §6): several pictures, each on its shot, written and set as one undo group.
  'shot.importImages',
  // The whole-script Fountain and FDX import (screenplay.md §2.2), the whole-story Ink import (dialogue-narrative.md
  // §4) and a dialogue container's settings (dialogue-narrative.md §2.1). §9 tabulates them, after shot.importImage.
  // Their applies are the store's (`commands-script.ts`).
  'screenplay.import',
  'dialogue.importInk',
  'dialogue.setMeta',
  // The AV script's show and episode settings (av-script.md §2). Their applies are the store's (`commands-script.ts`), and
  // their descriptors are `descriptors-av-script.ts`.
  'script.setShowMeta',
  'script.setEpisodeMeta',
  // The project's skills (extensibility.md §10): the writer's own instructions for the agent. All four are `issuedBy: 'user'` only
  // (`agentRisk: 'never'`), so an agent never installs, edits, enables or removes a skill. Their applies are the store's
  // (`commands-skills.ts`), and `skill.import` needs the staged files the host holds.
  'skill.import',
  'skill.write',
  'skill.delete',
  'skill.setEnabled',
  // The writer's extensions (extensions.md §4): declarative bundles of skills and suggested servers, installed in app scope. All three
  // are `issuedBy: 'user'` only (`agentRisk: 'never'`), so an agent never installs, enables or removes one. None mutates project state —
  // their applies are the host's, exactly as `mcp.invoke`'s is (command-bus.md §9). The descriptors are `descriptors-extensions.ts`.
  'extension.install',
  'extension.setEnabled',
  'extension.remove',
  // One approval of a timeline proposal as one undo group (timeline.md §4.3): scene declarations, binder moves and day shifts, validated whole.
  // The descriptor is `descriptors-timeline.ts`, the apply the store's (`commands-timeline.ts`).
  'timeline.apply',
  // The timeline's calendar and lens choice (timeline.md §3.8). User-only; its descriptor is descriptors-calendar.ts and its
  // apply the store's (commands-calendar.ts).
  'project.setCalendar',
  // The picture registry's commands (pictures.md §2.4): import, a record's and a link's own text, placing a picture, and deleting it.
  // Their descriptors are descriptors-pictures.ts, the applies the store's (commands-pictures.ts). A picture's bytes are staged by the host and named here, never sent as params.
  'asset.import',
  'asset.importBatch',
  'asset.setMeta',
  'asset.transcribe',
  'asset.setLinkMeta',
  'asset.link',
  'asset.unlink',
  'asset.makeDocumentLevel',
  'asset.repin',
  'asset.reorderLinks',
  'asset.delete',
  // The storage-management three (pictures.md §2.4, §6.3, §6.5, §6.6.1): the destructive sweep (confirm, not undoable, no tool),
  // the rename-by-hash re-link, and the bulk working-copy batch. Descriptors in descriptors-pictures.ts, applies in the store's
  // commands-pictures.ts, wired only when the host injects the asset port (the sweep also its deletion port).
  'asset.sweep',
  'asset.relink',
  'asset.storeWorkingCopies',
  // The source shelf's commands (sources-and-evidence.md §2.4): a staged PDF is imported, annotations are created, edited
  // and removed in one batchable shape, and a source record is deleted with its annotations. Bytes and projections are artifact
  // files; these params never carry them. Their descriptors are descriptors-sources.ts, the applies the store's (commands-sources.ts).
  'source.import',
  'source.importBatch',
  'source.annotate',
  'source.rename',
  'source.setMeta',
  'source.delete',
  'source.retext',
  'source.reanchor',
  // The comic track's seven commands (comics.md §3.2): a book, its settings, a page's whole value, the optional script link,
  // the script written from the pages, and the script-to-pages derive and lettering writes. Their descriptors are
  // descriptors-comic.ts, the applies the store's (commands-comic.ts).
  'comic.createBook',
  'comic.setBook',
  'comic.setPage',
  'comic.setScript',
  'comic.scriptFromPages',
  'comic.derive',
  'comic.letter',
  // The agent's files (context-assembly.md §2, layer LI): the writer's CAOTANG.md and the agent's memory notes. `project.setInstructions`
  // and `memory.write` are write-confirm for an agent, and `memory.forget` is the writer's alone (never, and hard-denied as a deletion).
  // Their applies are the store's (`commands-agent-files.ts`).
  'project.setInstructions',
  'memory.write',
  'memory.forget',
  // The writer's macros (extensibility.md §10): plan templates in the manifest's `macros[]`. Both are `agentRisk: 'never'`, so only the writer
  // saves or deletes one. The applies are the store's (`commands-macros.ts`).
  'macro.save',
  'macro.delete',
  // The writer's hooks (hooks.md): checks the harness runs at a point of the agent's turn, in the manifest's `agent.hooks`. Both are
  // `agentRisk: 'never'`, so only the writer saves or deletes one. The applies are the store's (`commands-hooks.ts`).
  'hook.save',
  'hook.delete',
  // The writer's batch import of codex entries (codex.md §7.1): every entry, and the Research pages that hold their full text, as
  // one undo group. `agentRisk: 'never'`: the agent's import is `codex.import`, which keeps its 20-entry cap. Its descriptor is
  // `descriptors-codex-import.ts`, and its apply is the store's (`commands-codex-import.ts`).
  'codex.importBatch',
  // The commit of the shared import preview (import-preview.md §5): a whole proposed tree, its notes, vocabulary terms, codex rows and
  // pictures as one undo group. `agentRisk: 'never'`; its descriptor is `descriptors-import.ts`, its apply the store's (`commands-import.ts`).
  'binder.importTree',
  // A hall's starter written into the project (halls.md §5.1): skeleton, vocabulary, labels, recipes, instructions, hooks, filters, a goal and codex
  // entries as one undo group. `agentRisk: 'never'`; its descriptor is `descriptors-halls.ts`, its apply the store's (`commands-halls.ts`).
  'hall.apply',
  // The hall key and the codex labels cleared, and nothing else (halls.md §5.2): no node, no document, no recipe, no hook.
  // `agentRisk: 'never'`, like the apply it undoes.
  'hall.clear',
] as const;

export type CommandName = (typeof COMMAND_NAMES)[number];

export interface Command<P = Record<string, unknown>> {
  /** "cmd_" + 10 chars Crockford base32 (same generator family as node ids) */
  id: string;
  name: CommandName;
  /** flat, enum-constrained, schema-validated */
  params: P;
  issuedBy: 'user' | 'agent';
  /** agent turn this command belongs to (agent-issued only) */
  turnId?: string;
  /** tool-call id; idempotency key within the turn (§6) */
  callId?: string;
  /** epoch ms; log/display only — never affects behavior */
  createdAt: number;
  /**
   * Set by the harness, never by a caller's params: the flow that gave this command its
   * provenance when the envelope's `issuedBy` cannot say it. `'import'` is codex.import's
   * (codex.md §2): the entries a `codex.upsert` creates from it are stamped `origin:
   * 'import'`. A param naming it would be refused by the op's closed key set, so the only
   * route to the field is the tool that built the command. See {@link CommandProvenance}.
   */
  provenance?: CommandProvenance;
}

/**
 * The provenance an envelope can carry beyond `issuedBy` (codex.md §2). A closed set:
 * `import` is the one a codex entry's `origin` is stamped from, and the rule that a
 * caller cannot name its own origin is why it travels on the envelope.
 */
export type CommandProvenance = 'import';

export interface Postcondition {
  /** human-readable check description, shown in evals and plan cards */
  describe: string;
  assert: (snapshot: unknown) => boolean;
}

/**
 * The read-only project view a `validate` is allowed to read.
 *
 * **Declared here rather than imported from `@caotang/store`**: the dependency
 * runs the other way (the bus never depends on the store; the store depends on
 * the bus). It is deliberately *structural* — `ProjectState`
 * satisfies it as-is, with no adapter, and
 * `packages/store/test/bus-snapshot.test.ts` pins that assignability so the
 * direction is checked rather than assumed.
 *
 * §2 leaves `snapshot` untyped in the signature. Typing it as `unknown`
 * would leave every validator free to guess a shape; this is the narrowing
 * that makes the §2 invariant ("a command that passes validation cannot fail
 * mid-apply for validation reasons") checkable — a validator that reads a
 * document body needs a documented way to read it.
 */
export interface ValidationNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  /** The media-track kind marker (screenplay, storyboard, branching, show, av-script). Absent on a plain node. */
  readonly kind?: string;
  /** Gap-encoded sibling order (project-format §2). Absent in a snapshot that carries none, which reads each sibling set in tree order. */
  readonly order?: number;
  readonly title: string;
  readonly status: string | null;
  readonly label: string | null;
  readonly keywords: readonly string[];
  readonly synopsis: string;
  readonly notes: string;
  /** The shot's stored details, when it is a shot. Only image is read, by the picture commands' uses. */
  readonly shot?: Readonly<Record<string, unknown>> | undefined;
  /** A comic folder's book settings (comics.md §2). The comic commands read them; `@caotang/comic` owns the fields. */
  readonly comic?: Readonly<Record<string, unknown>> | undefined;
  /** A comic page's stored value: its size, layout and panels (comics.md §2). A panel's picture is a typed use of it. */
  readonly comicPage?: Readonly<Record<string, unknown>> | undefined;
}

export interface ValidationCodexEntry {
  readonly id: string;
  readonly name: string;
  /** The entry's kind (`character`, `location`, …). The scene declarations of who learns and knows a fact take a character. */
  readonly type?: string;
  /** The entry's other names. `memory.write` refuses a title that is one of them. Absent reads as none. */
  readonly aliases?: readonly string[];
  /**
   * codex.md §2's citations, held by the entry; an update's new ones are appended to
   * them. Only the count is read here, so only the document id is named.
   */
  readonly sources?: readonly { readonly docId: string }[];
  /** The asset ids of the entry's visual references (video-prompt-pack.md §3). A use of each picture. */
  readonly visualRefs?: readonly string[] | undefined;
  readonly references?: readonly unknown[];
  readonly relations?: readonly unknown[];
}

export interface ValidationDocument {
  readonly body: string;
  /** per-doc optimistic-concurrency counter (project-format §4) */
  readonly revision: number;
}

/** One finding as a coherence validate reads it: its id and where it stands (coherence.md §3). */
export interface ValidationFinding {
  readonly id: string;
  readonly status: string;
}

/**
 * The coherence file's parts a validate can read (coherence.md §3, §7.1): the findings
 * a status command names, and the scene declarations a patch edits. Absent when no
 * coherence file is open, which the coherence commands refuse (see `coherenceSetSceneMeta`).
 */
export interface ValidationCoherence {
  readonly findings: readonly ValidationFinding[];
  readonly sceneMeta: Readonly<Record<string, SceneMetaRecord>>;
  /** The run history, by id (coherence.md §4.1). Absent reads as no runs, so a holder that predates it still validates. */
  readonly runs?: readonly ValidationRun[];
  /** The knowledge facts (coherence.md §4.4). Absent reads as none. */
  readonly knowledge?: readonly ValidationKnowledgeFact[];
  /** The world rules, by id, for a fact's `ruleId` link (coherence.md §4.3). Absent reads as none. */
  readonly worldRules?: readonly { readonly id: string }[];
}

/** One knowledge fact as a validate reads it: its id and its words, which a refusal quotes. */
export interface ValidationKnowledgeFact {
  readonly id: string;
  readonly text: string;
  readonly ruleId?: string;
  readonly entryId?: string;
}

/** One run as a discard validate reads it: its id, which is all the bus needs to name it (coherence.md §4.1). */
export interface ValidationRun {
  readonly id: string;
}

export interface ValidationSnapshot {
  readonly manifest: {
    readonly tree: readonly ValidationNode[];
    readonly vocabulary: {
      readonly statuses: readonly { readonly id: string; readonly name?: string }[];
      readonly labels: readonly { readonly id: string; readonly name?: string }[];
    };
    /** additive in v1 — absent = empty codex (project-format §2) */
    readonly codex?: readonly ValidationCodexEntry[];
    /** Project goals (goals-progress §2.2). Additive, so absent means none; only the count is read here. */
    readonly goals?: readonly unknown[];
    readonly codexDetailFields?: readonly CodexDetailField[];
    /**
     * The saved export recipes (exporter.md §2). Additive in v1, so absent means none. Only the name and the nodes a
     * recipe selects are read here, for the refusals `recipe.save` and `recipe.delete` make.
     */
    readonly recipes?: readonly { readonly name: string; readonly includeRootIds?: readonly string[] }[];
    /** The project title and identity, read by `project.setMetadata`'s refusals. Optional, like the rest of the block. */
    readonly project?: { readonly name?: string; readonly coverAssetId?: string | null | undefined };
    /** The picture records (pictures.md §2.1). Additive, so absent means none. */
    readonly assets?: readonly ReadAssetRecord[];
    /** The picture links (pictures.md §2.1). Additive, so absent means none. */
    readonly assetLinks?: readonly (AssetLink | ReadAssetLink)[];
    /** The skills the writer turned off (extensibility.md §10), by name. Additive, so absent means every skill is on. */
    readonly disabledSkills?: readonly string[];
    /** The writer's macros (extensibility.md §10). Additive, so absent means none. Only the id and slug are read, for the refusals `macro.save` and `macro.delete` make. */
    readonly macros?: readonly { readonly id: string; readonly slug: string }[];
    /** The writer's hooks (hooks.md), under the `agent` object that also holds the rules. Additive; only the id is read, for the refusals `hook.save` and `hook.delete` make. */
    readonly agent?: { readonly hooks?: readonly { readonly id: string }[] };
    /**
     * The hall the project chose and the words it gives codex types (halls.md §4.1). Additive, so absent means no hall. Only whether each
     * is set is read, for `hall.clear`'s refusal of a project that has neither.
     */
    readonly hall?: { readonly id: string; readonly version: number; readonly starter?: string };
    readonly codexTypeLabels?: Readonly<Record<string, string>>;
  };
  readonly documents: ReadonlyMap<string, ValidationDocument>;
  /** The coherence file, when one is open. Additive, like `codex` — absent means no file. */
  readonly coherence?: ValidationCoherence;
  /** The project's skills, by folder name (extensibility.md §10). Additive — absent means none. */
  readonly skills?: ReadonlyMap<string, readonly ValidationSkillFile[]>;
  /** The agent's files (project-format.md §1): CAOTANG.md and the memory notes. Additive — absent means none. */
  readonly agentFiles?: ValidationAgentFiles;
  /** The source shelf's metadata, when the project holds one. Kept structural so the bus need not depend on the shelf package. */
  readonly sources?: {
    readonly sources: readonly {
      readonly id: string;
      readonly kind: string;
      readonly title: string;
      readonly authors?: readonly string[];
      readonly year?: number;
      readonly bibliographyKey?: string;
      readonly tags?: readonly string[];
      readonly file?: string;
      readonly sha256?: string;
      readonly text?: { readonly sha256: string };
      readonly origin?: { readonly url?: string };
    }[];
    readonly annotations: readonly {
      readonly id: string;
      readonly sourceId: string;
      readonly kind: string;
      readonly note?: string;
      readonly tags?: readonly string[];
    }[];
  };
}

/** The agent's files as a validate reads them. */
export interface ValidationAgentFiles {
  readonly instructions?: { readonly path: string; readonly text: string };
  readonly memory: readonly { readonly slug: string; readonly title: string; readonly body: string }[];
  /** Notes that did not parse, by path. */
  readonly declined: ReadonlyMap<string, string>;
  /** Agent files the load could not read as text, by path. */
  readonly unreadable: readonly string[];
}

/** One file of a skill as a validate reads it: its path inside the skill folder and how long its bytes are. */
export interface ValidationSkillFile {
  readonly path: string;
  readonly bytes: { readonly length: number };
}

export interface CommandDescriptor<P = Record<string, unknown>> {
  /** view = ephemeral UI state (selection, scroll, active doc) — never persisted */
  mutates: 'project' | 'view' | 'none';
  /** gate for issuedBy='agent' (§4) */
  agentRisk: 'read' | 'write-auto' | 'write-confirm' | 'never';
  undo: 'inverse' | 'compensable' | 'none';
  /** pure, total — runs BEFORE any effect */
  validate: (params: unknown, snapshot: ValidationSnapshot) => Result<P, CommandError>;
  /** checked after apply; harness §7 reuses these */
  postconditions?: Postcondition[];
  /**
   * §6's optimistic concurrency: this command writes a document, so when the
   * caller sent an `expectedRevision` the pipeline compares it against that
   * document's `revision` and refuses a mismatch (§6: *"Mismatch →
   * `CommandError('conflict', 'doc was modified since plan (rev N → M)')`"*).
   *
   * **A flag, not something `validate` works out**, and that is the whole design
   * decision. `validate` is pure, total and reads a snapshot; a revision check
   * there would be a *second* place that knows which commands guard a document,
   * and the comparison is deliberately left out of it (`descriptors.ts`'s
   * `expectedRevision()` parses it and does not compare it) so there would be one.
   * `mutates: 'view'` is the existing precedent for a descriptor field switching
   * pipeline behaviour; this is the same shape for §6.
   *
   * **The document is named `docId`** in the validated params, and the check runs
   * against the same snapshot `validate` was given — the bus is synchronous (A2),
   * so nothing can move a revision between the two, and a second read would change
   * a count the ordering tests assert.
   *
   * Rejections for a command that sets this but carries no `expectedRevision` or no
   * `docId` are `internal`, never a silent pass: see `revisionConflict` in
   * `pipeline.ts`.
   */
  guardsRevision?: true;
  /**
   * The activity source every row this command writes carries, whatever source the caller passed to the
   * pipeline. Set only where the command is an external call by definition (`mcp.invoke`, command-bus §8,
   * extensibility §6), so a caller cannot file an external call as a native one.
   */
  activitySource?: 'mcp';
  /**
   * The gate's risk for one validated call, for a command whose risk depends on what it was asked to do
   * (`mcp.invoke`: the external tool's effective risk, extensibility §6). It reads the **normalized** params
   * `validate` returned, and its answer replaces `agentRisk` for that call only. Absent, `agentRisk` stands.
   */
  agentRiskOf?: (normalized: unknown) => 'read' | 'write-auto' | 'write-confirm' | 'never';
  /**
   * The command's apply returns a promise, because its effect reaches outside the process (`mcp.invoke`, extensibility
   * §6). Such a command runs only through `executeAsync()`, which awaits the apply. `execute()` refuses it before
   * anything runs: an apply that starts its effect and is only then found to be asynchronous would have changed the
   * world with no row, no undo entry and no record. Absent, the apply is synchronous, as A2 requires.
   */
  asyncApply?: true;
}

/**
 * The effect half of a registration — §3's apply step.
 *
 * **Deliberately not in the descriptor** (docs/decisions.md
 * 1): §2's descriptor is what the harness pre-validates a plan against, and
 * §2's load-bearing invariant is that `validate` is pure. A stateful effect on
 * the same record is an invitation to break that with nothing complaining.
 *
 * `S` is the state an apply mutates. For the fifteen project-mutating names it
 * is `unknown` **because the bus does not own project state** (§1: "no module
 * mutates project state except by executing a command"), and a store-side
 * implementation narrows it at its own definition site. For the three `view.*`
 * names it is `ViewState`, which the bus *does* own — see `CommandStateFor`.
 *
 * The third argument is §3's pipeline context, which is
 * what lets an apply hand §5's compensation back to the pipeline instead of
 * promising it in a comment. It is `unknown`-free by design — a struct of four
 * fields, three of them the command's own identity.
 */
export type CommandApply<P = Record<string, unknown>, S = unknown> = (
  state: S,
  params: P,
  context: ApplyContext,
) => unknown;

/**
 * §2: `mutates: 'view'` is *"ephemeral UI state (selection, scroll, active doc)
 * — never persisted"*, and it is the **only** value of `mutates` that names a
 * different state from the one every other command mutates. So it is the only
 * value that changes what `execute()` hands an apply, and the only one the bus
 * can type without owning project state.
 *
 * Declared here, in the same file and for the same reason as
 * `ValidationSnapshot`: the dependency runs store → bus, and the alternative
 * would be a type the app cannot satisfy.
 */
export interface ViewState {
  /** `view.setSelection` — the binder's current selection, which may name a deleted node. */
  selection: readonly string[];
  /** `view.setActiveDoc` — the document the editor is focused on. */
  activeDocId: string | null;
  /** `view.setScroll` — last scroll offset per node id. */
  scroll: Readonly<Record<string, number>>;
  /**
   * `view.setExpanded` — the binder's explicit expansion overrides, per node id.
   * **Overrides only**: an absent key means "the binder's default for that row"
   * (ui-modules §2.1), so a fresh view state carries no expansion at all.
   */
  expanded: Readonly<Record<string, boolean>>;
  /**
   * `view.setCorkboardScope` — the container the corkboard shows. `null` is "the
   * manuscript", which is the corkboard's default (ui-modules §3.1). A stale id
   * is not cleared here: like `selection`, it is resolved at render time.
   */
  corkboardScope: string | null;
}

/**
 * The names whose apply mutates `ViewState`.
 *
 * **Hand-written, and derived the other way round by a test.** It has to be a
 * type, and a type cannot be computed from a runtime table — so
 * `test/pipeline.test.ts` reads `mutates` off every descriptor in the registry
 * and asserts this list is exactly the `view` set. A view command that is not in
 * this list fails that test rather than being handed a project state.
 *
 * `view.setExpanded` and `view.setCorkboardScope` are the two view names ui-modules §1 and §3.1 require, and command-bus §9 tabulates
 * them with the other view rows; `test/registry.test.ts` checks that against this list.
 */
export type ViewCommandName =
  | 'view.setSelection'
  | 'view.setActiveDoc'
  | 'view.setScroll'
  | 'view.setExpanded'
  | 'view.setCorkboardScope';

export const VIEW_COMMAND_NAMES: readonly ViewCommandName[] = [
  'view.setSelection',
  'view.setActiveDoc',
  'view.setScroll',
  'view.setExpanded',
  'view.setCorkboardScope',
];

/** What the apply for `K` mutates. See `ViewCommandName` for why this is hand-written. */
export type CommandStateFor<K extends CommandName> = K extends ViewCommandName ? ViewState : unknown;

/**
 * §5's two compensation shapes, as the apply hands them over.
 *
 * A discriminated union rather than two optional fields, so the pipeline can
 * check the capture against the descriptor's declared `undo` by equality
 * instead of by "which field is set" — a `compensable` command that hands over
 * an inverse command is a defect, and a union is what makes that a comparison
 * rather than a guess.
 *
 * The label asymmetry is §5's own: an `inverse` command **names itself** (it is
 * a `Command` with a `name`), while a restore artifact is an opaque body
 * snapshot or a filename and needs a human label for the checkpoint row.
 */
export type UndoKind = 'inverse' | 'compensable';

export type UndoPayload =
  | { readonly kind: 'inverse'; readonly inverse: Command }
  | { readonly kind: 'compensable'; readonly label: string; readonly restore: () => void };

/**
 * §3's undo-registration surface, handed to an apply for the duration of one
 * dispatch.
 *
 * **The reason this exists rather than a comment asking nicely:** §5 makes
 * registration a *pipeline* step, and a pipeline that trusts an apply to
 * remember produces a command that reports success and cannot be undone. The
 * pipeline reads `captured()` after apply and **refuses** a project command
 * whose descriptor says `inverse`/`compensable` and whose apply handed over
 * nothing — so forgetting is loud, not silent.
 */
export interface UndoScope {
  /** the descriptor's declared `undo`, so an apply can see what the pipeline will check. */
  readonly kind: CommandDescriptor['undo'];
  /** §5 `inverse`: the exact inverse command to dispatch when the group is undone. */
  inverse(command: Command): void;
  /** §5 `compensable`: the restore artifact captured at apply time. */
  compensate(label: string, restore: () => void): void;
  /** What the apply handed over — `undefined` if it handed over nothing. */
  readonly captured: () => UndoPayload | undefined;
}

/** §3's pipeline context, as an apply sees it. Five fields, three of them the command's identity. */
export interface ApplyContext {
  readonly commandId: string;
  readonly name: CommandName;
  /** the agent turn this dispatch belongs to (§2, `turnId?`) */
  readonly turnId?: string;
  /**
   * Who dispatched it (§2's `issuedBy`). **The command's identity, not a permission
   * detail** — which is why it is here and not left to an apply to be told.
   *
   * It is here because `codex.upsert` cannot do its job without it.
   * codex.md §2 types `CodexEntry.origin` as required, and requires an
   * agent-created entry to carry `origin: 'agent'` — but §9's closed `codex.upsert`
   * params carry no `origin` field, and `codex.write` (§9: "Backs `codex.write`")
   * reaches the manifest only *through* this command, so the command is the only
   * writer of that field. Left out of the context, `origin: 'agent'` is unreachable
   * in v0.1 and every agent entry is written as hand-authored — which silently
   * inverts codex.md's canon rule, where a coherence finding names a hand-authored
   * entry and an agent-inferred one, and the *manual* entry is canon. A wrong
   * `origin` is therefore not a cosmetic default; it changes which entry wins.
   *
   * `issuedBy` is the one fact that already distinguishes the two cases, and §4's
   * permission gate reads the same field to decide whether an agent needs a grant.
   */
  readonly issuedBy: 'user' | 'agent';
  /**
   * The envelope's provenance (codex.md §2), handed over unchanged: `'import'` when
   * the tool that built the command is codex.import. `codex.upsert` reads it to stamp an
   * entry's `origin`, and `issuedBy` alone cannot say that. Absent for every other command.
   */
  readonly provenance?: CommandProvenance;
  /** §5's registration surface. The only reason the context exists. */
  readonly undo: UndoScope;
  /**
   * §8's `affected` and `summary`, handed over once per dispatch.
   *
   * **The apply, not the pipeline, and not the params.** §8 wants *"human titles,
   * not bare ids"*, and a title is only knowable on both sides of an effect by
   * the thing that performed it: a rename's row has to name the **new** title and
   * a delete's row has to name a title for a node that no longer resolves. The
   * bus cannot read it either — it does not own project state (§1) and its
   * snapshot is read *before* the apply.
   *
   * **Call it last, after `undo`.** A second call throws (`createActivityScope`),
   * and a throw here lands in the pipeline's apply-threw path — which is the one
   * place that still registers a capture. Reporting before capturing would throw
   * with nothing to hand back.
   */
  readonly report: (report: ActivityReport) => void;
}

export interface CommandRegistration<P = Record<string, unknown>, S = unknown> {
  readonly descriptor: CommandDescriptor<P>;
  /**
   * **Optional on purpose.** §9's closed set contains `export.compile` and
   * `export.compileSelection`, whose effects come from the exporter, and a
   * registry without one would otherwise hold a half-built entry. Optional is what makes it representable;
   * `resolveCommand` is what makes it safe.
   */
  readonly apply?: CommandApply<P, S>;
}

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
 * A mapped type over the closed set, so `registry['binder.move']` is precisely
 * typed and a missing entry is a compile error at construction.
 *
 * **`S` comes from `CommandStateFor`, not from the default.** The three
 * `view.*` entries carry a `ViewState` apply and the other fifteen carry
 * `unknown`; a lookup therefore returns the state type the entry's own apply
 * takes, which is what lets `view.ts`'s applies be written without a cast and
 * what keeps a project apply from being handed a view state.
 */
export type CommandRegistry = {
  [K in CommandName]: CommandRegistration<CommandParams[K], CommandStateFor<K>>;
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
export type SceneStyle = (typeof SCENE_STYLES)[number];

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

/*
 * Declared as `type` aliases, not interfaces, on purpose: TypeScript gives an
 * object *type alias* an implicit index signature and an `interface` none, and
 * these have to land in `Record<string, unknown>`-shaped positions as params.
 */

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

/*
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
