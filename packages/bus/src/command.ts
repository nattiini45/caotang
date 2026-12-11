/**
 * Command envelope & descriptors — [command-bus.md §2](docs/architecture/command-bus.md).
 *
 * The load-bearing invariant: `validate` is **pure and total**. A command that
 * passes validation cannot fail mid-apply for validation reasons. That is what
 * lets undo be compensation-based and lets the agent harness pre-validate a whole
 * plan before showing it.
 */

import type { CommandError, Result } from './result.js';
import type { CodexDetailField } from './codex-details.js';
import type { ActivityReport } from './activity-log.js';
import type { SceneMetaRecord } from './coherence.js';
import type { AssetLink, ReadAssetLink, ReadAssetRecord } from '@caotang/pictures';
import type { CommandParams } from './command-params.js';

/**
 * §9's closed registry, in the order the spec tabulates it, and the only source of the name set: `CommandRegistry` is a mapped type
 * over it, so a name with no entry does not compile, and `test/registry.test.ts` checks it, its risks, undo kinds and params against
 * §9's table. Reads are not commands (§9).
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
  'view.setExpanded', // ui-modules §1, §3.1
  'view.setCorkboardScope',
  'coherence.setSceneMeta', // coherence.md §4.4, §7.1, §8
  'coherence.setFindingStatus',
  'coherence.discardRun',
  'coherence.addKnowledgeFact',
  'coherence.editKnowledgeFact',
  'coherence.removeKnowledgeFact',
  'mcp.invoke', // extensibility.md §6; descriptor and apply injected by the store registry
  'mcp.readResource',
  'storyboard.create', // storyboard.md §3.1, §4, §6
  'shot.create',
  'shot.setMeta',
  'project.rename', // epub-metadata.md, exporter.md §2, project-format.md §2
  'project.restoreRun',
  'project.setMetadata',
  'project.importAsset',
  'vocabulary.upsert',
  'vocabulary.remove',
  'recipe.save',
  'recipe.delete',
  'binder.saveFilter', // binder-filters §5, goals-progress §4
  'binder.deleteFilter',
  'project.saveGoal',
  'project.deleteGoal',
  'shot.importImage',
  'shot.importImages',
  'screenplay.import', // screenplay.md §2.2, dialogue-narrative.md §2.1, §4
  'dialogue.importInk',
  'dialogue.setMeta',
  'script.setShowMeta', // av-script.md §2
  'script.setEpisodeMeta',
  'skill.import', // extensibility.md §10; user-only
  'skill.write',
  'skill.delete',
  'skill.setEnabled',
  'extension.install', // extensions.md §4; user-only, applied by the host
  'extension.setEnabled',
  'extension.remove',
  'timeline.apply', // timeline.md §4.3, §3.8
  'project.setCalendar',
  'asset.import', // pictures.md §2.4, §6.3, §6.5, §6.6.1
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
  'asset.sweep',
  'asset.relink',
  'asset.storeWorkingCopies',
  'source.import', // sources-and-evidence.md §2.4
  'source.importBatch',
  'source.annotate',
  'source.rename',
  'source.setMeta',
  'source.delete',
  'source.retext',
  'source.reanchor',
  'comic.createBook', // comics.md §3.2
  'comic.setBook',
  'comic.setPage',
  'comic.setScript',
  'comic.scriptFromPages',
  'comic.derive',
  'comic.letter',
  'project.setInstructions', // context-assembly.md §2, layer LI
  'memory.write',
  'memory.forget',
  'macro.save', // extensibility.md §10; user-only
  'macro.delete',
  'hook.save', // hooks.md; user-only
  'hook.delete',
  'codex.importBatch', // codex.md §7.1; user-only
  'binder.importTree', // import-preview.md §5; user-only
  'hall.apply', // halls.md §5.1, §5.2; user-only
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
  /** Set by the harness, never by params: the flow that gave the command its provenance when `issuedBy` cannot say it. */
  provenance?: CommandProvenance;
}

/** The provenance an envelope carries beyond `issuedBy` (codex.md §2): codex.import's entries are stamped `origin: 'import'` from it. */
export type CommandProvenance = 'import';

export interface Postcondition {
  /** human-readable check description, shown in evals and plan cards */
  describe: string;
  assert: (snapshot: unknown) => boolean;
}

/**
 * The read-only project view a `validate` reads. Structural and declared here because the store depends on the bus; `ProjectState`
 * satisfies it as-is, pinned by `packages/store/test/bus-snapshot.test.ts`.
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
  /**
   * §9's closed top-level key set, which `validate` refuses any other key against (`defineCommand`). `DECLARED_PARAMS` is derived from
   * it; a descriptor without it still has its row in declared-rows.ts.
   */
  params?: readonly string[];
  /** The nodes the command touches, for §5's independence rule (restore-plan.ts). Absent is a global touch. */
  footprint?: 'content' | 'move';
  /** checked after apply; harness §7 reuses these */
  postconditions?: Postcondition[];
  /**
   * §6's revision backstop: the pipeline compares the caller's `expectedRevision` with the `docId` document's revision, against the
   * snapshot `validate` read, and refuses a mismatch. A flag rather than a `validate` check, so one place knows which commands guard a
   * document; a flagged command with no `docId` is refused as `internal` (`revisionConflict` in pipeline.ts).
   */
  guardsRevision?: true;
  /** The activity source of every row this command writes, whatever the caller passed: only an external call by definition (`mcp.invoke`, §8). */
  activitySource?: 'mcp';
  /** The gate's risk for one validated call, read from the normalized params, replacing `agentRisk` for that call (`mcp.invoke`, extensibility §6). */
  agentRiskOf?: (normalized: unknown) => 'read' | 'write-auto' | 'write-confirm' | 'never';
  /** The apply returns a promise, so the command runs only through `executeAsync()`; `execute()` refuses it before anything runs. */
  asyncApply?: true;
}

/**
 * §3's apply step, kept off the descriptor the harness pre-validates so `validate` stays pure (docs/decisions.md). `S` is `unknown`
 * for project commands because the bus does not own project state (§1); the store narrows it. View commands get `ViewState`.
 */
export type CommandApply<P = Record<string, unknown>, S = unknown> = (
  state: S,
  params: P,
  context: ApplyContext,
) => unknown;

/** §2's ephemeral view state, the one state the bus owns. Declared here because the dependency runs store → bus. */
export interface ViewState {
  /** `view.setSelection` — the binder's current selection, which may name a deleted node. */
  selection: readonly string[];
  /** `view.setActiveDoc` — the document the editor is focused on. */
  activeDocId: string | null;
  /** `view.setScroll` — last scroll offset per node id. */
  scroll: Readonly<Record<string, number>>;
  /** `view.setExpanded` — the binder's expansion overrides only: an absent key is the row's default (ui-modules §2.1). */
  expanded: Readonly<Record<string, boolean>>;
  /** `view.setCorkboardScope` — the container the corkboard shows; `null` is the manuscript (ui-modules §3.1). A stale id resolves at render. */
  corkboardScope: string | null;
}

/** The names whose apply mutates `ViewState`. A type must be hand-written; `test/pipeline.test.ts` checks it is exactly the `view` set. */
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

/** What the apply for `K` mutates. */
export type CommandStateFor<K extends CommandName> = K extends ViewCommandName ? ViewState : unknown;

/** §5's two compensation shapes, as a union so the pipeline compares the capture with the declared `undo` by equality. */
export type UndoPayload =
  | { readonly kind: 'inverse'; readonly inverse: Command }
  | { readonly kind: 'compensable'; readonly label: string; readonly restore: () => void };

/**
 * §3's undo-registration surface for one dispatch. The pipeline reads `captured()` after apply and refuses a command whose descriptor
 * declares an undo and whose apply handed over nothing, so forgetting is loud.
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

/** §3's pipeline context, as an apply sees it. */
export interface ApplyContext {
  readonly commandId: string;
  readonly name: CommandName;
  /** the agent turn this dispatch belongs to (§2, `turnId?`) */
  readonly turnId?: string;
  /** Who dispatched it (§2). `codex.upsert` stamps an entry's required `origin` from it (codex.md §2), which no param may name. */
  readonly issuedBy: 'user' | 'agent';
  /** The envelope's provenance (codex.md §2): `'import'` when codex.import built the command. */
  readonly provenance?: CommandProvenance;
  /** §5's registration surface. */
  readonly undo: UndoScope;
  /**
   * §8's `affected` and `summary`, from the apply because only it knows the titles on both sides of the effect. Call it last, after
   * `undo`: a second call throws (`createActivityScope`).
   */
  readonly report: (report: ActivityReport) => void;
}

export interface CommandRegistration<P = Record<string, unknown>, S = unknown> {
  readonly descriptor: CommandDescriptor<P>;
  /** Optional, so a descriptor-only entry is representable; `resolveCommand` refuses it. */
  readonly apply?: CommandApply<P, S>;
}

/** A mapped type over the closed set, so a lookup returns the state type that name's own apply takes. */
export type CommandRegistry = {
  [K in CommandName]: CommandRegistration<CommandParams[K], CommandStateFor<K>>;
};

export * from './command-params.js';
