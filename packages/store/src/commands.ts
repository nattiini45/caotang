/**
 * The `undo: 'inverse'` applies — [command-bus.md §5](docs/architecture/command-bus.md).
 *
 * §5, verbatim: *"`inverse` — the descriptor generates the **exact inverse
 * command** (meta sets, renames, moves, attach/detach)."* The `commands-*.ts` files are that
 * generation, for all six of §9's `inverse` names. Five of them closed; the
 * sixth, `binder.create`, could not, and why is the section below.
 *
 * ## The other half of §5 is here too, 
 *
 * §5 names two kinds of compensation, and the five applies — `notes.set`,
 * `notes.append`, `doc.write`, `editor.insert`, `editor.replaceRange` — are the
 * `compensable` half: *"the command captured a restore artifact at apply time:
 * doc **body snapshot** before any text mutation."* They sit in the command-apply
 * modules rather than a second family for the reason in the next section: a project apply belongs
 * next to the state it mutates, and splitting the family across two files would
 * mean a reader looking for "how does a text write get undone" has to know which
 * half of §5 to open.
 *
 * ## Why these are here and not in `packages/bus`
 *
 * The bus owns no project state — §1 (*"no module mutates project state except by
 * executing a command"*) and the rule the whole package is built on: **the bus
 * never depends on the store; the store depends on the bus**. That
 * direction is why `ValidationSnapshot` and `ViewState` are *declared* in the bus
 * structurally rather than imported: a read-only view needs nothing the bus does
 * not have, and the three `view.*` applies sit there because §2 makes their state
 * the bus's own ephemeral view state.
 *
 * A project apply is the third shape, and neither precedent licenses it. Writing
 * one in the bus means either handing project state to a package that must not
 * know it exists, or declaring a **mutable** window on state the bus does not own
 * — a duck-typed view the store happens to satisfy. And the alternative to a
 * duplicate: a bus-side `binder.move` would have to re-derive §2's gap-encoding,
 * which `siblingOrderAt` in `state.ts` already states once, and a bus-side `binder.create`
 * would have to re-derive `addDocument`'s id generation, sibling order and
 * document record. **Two implementations of one format rule is how a format
 * drifts**, so the applies live next to the state they mutate and the store hands
 * the bus a registry — `createProjectCommandRegistry()` — which `execute()`
 * takes as its third parameter.
 *
 * The bus's own `COMMAND_REGISTRY` therefore still refuses these thirteen, and that
 * is now the *correct* answer rather than a gap: it has no project state to apply
 * them to. `resolveCommand`'s refusal ("registered but has no implementation in
 * this build") is what an app that forgets to substitute sees, and
 * `test/commands.test.ts` pins both halves so neither can drift.
 *
 * ## Why `binder.create` waited for `project.deleteNode`
 *
 * Five of §9's six `inverse` names could ship before the sixth.
 * `binder.create`'s exact inverse is `project.deleteNode` — the only command that
 * removes a node, and §5 asks for the *exact* one — and at that point
 * `project.deleteNode` had no apply at all (`state.ts` had no `removeNode`
 * primitive), so a `binder.create` shipped then would have registered an undo group
 * whose compensation is a command the bus refuses to resolve: **a write-auto
 * command that reports success and cannot be undone**, which is the one outcome §5's
 * `inverse` exists to prevent. So the pair ships together.
 *
 * That cut was not free of a second problem, and it is the reason the inverses here
 * carry `issuedBy: 'user'` — which is why the delete's own `never` risk class makes
 * the choice load-bearing rather than tidy. See the next section, and the delete's
 * apply below.
 *
 * ## Every inverse is issued as a user gesture, and that is load-bearing
 *
 * §5 makes the undo a *click* — *"One click = undo the group"* — so the inverse
 * command is that click, and §4's gate is evaluated on `issuedBy`:
 * `issuedBy: 'user'` is *"its own confirmation"* and is never refused. Copying the
 * original command's `issuedBy: 'agent'` instead would make the reversal of an
 * agent's own `write-confirm` command refusable — no approved plan is in context
 * during an undo — and would make the reversal of a `never`-class command
 * un-approvable by *any* flow, which is precisely what a create's delete is. The
 * one thing a user-issued hard-deny command still owes is the confirm dialog, and
 * §4 already reports it: `grant.requiresUserConfirm` is `true`, and showing it is
 * the UI's job.
 *
 * A compensable apply has no such decision to make, and that is not an oversight.
 * §4's gate is evaluated **before** the apply and `compensate` is a *capture*,
 * not a dispatch, so a `restore` closure is never gated by anything: it is a
 * function the bus calls directly, and §5's "one click = undo the group" is the
 * user's own gesture by construction. The `never`-class `editor.*` names are the
 * case that would be un-approvable if they were inverses; as compensations they
 * are restorable by a click, which is what the two-lane undo (command-bus §5) needs.
 *
 * ## The one thing an exact inverse cannot restore
 *
 * A `binder.setMeta` patch that **both removes and re-adds the same keyword**
 * leaves that keyword in the set, at the end of the list rather than where it
 * was. `MetaPatch` has no field for a position, so the undo restores the set and
 * not the order. Every other accepted patch restores exactly — the apply computes
 * each inverse from the values it observed, not from the values it was handed, so
 * an idempotent instruction (attaching a node that is already attached) inverts
 * to an equally inert command instead of to a detach that would destroy a
 * pre-existing attachment. That distinction is the reason this file reads state
 * before it writes any.
 *
 * ## A compensable restore has no equivalent gap
 *
 * A body snapshot is the whole prior body, so it restores the *text* exactly —
 * there is no ordering-within-a-set problem, because the artifact is the value
 * rather than a description of how to rebuild it. That is the property §5 gets
 * from "doc **body snapshot**", and it is why the family is called `compensable`
 * rather than `inverse`: the apply captures, the bus does not reconstruct.
 *
 * ## Where the applies live
 *
 * The applies are split by family: `commands-binder.ts` (the inverse binder commands), `commands-body.ts` (the compensable
 * body writes), `commands-codex.ts` (the codex applies) and `commands-delete.ts` (`project.deleteNode`). The shared clock seam,
 * inverse minting and restore table are in `apply-support.ts`; this module keeps the project registry and shared project types.
 */

import {
  ApplyRefusal,
  buildRegistry,
  type Command,
  type CommandApply,
  type CommandDescriptor,
  type CommandError,
  type CommandName,
  type CommandRegistration,
  type CommandRegistry,
  type ExportCompileParams,
  type ImportTreeParams,
  type Result,
  type ShotCreateCommandParams,
  type ShotSetMetaCommandParams,
  type StoryboardCreateCommandParams,
} from '@caotang/bus';

import {
  attachApplies,
  countOf,
  createRestoreTable,
  inverseCommand,
  systemCommandClock,
  type ApplyMap,
  type CommandClock,
  type ProjectApply,
} from './apply-support.js';
import { binderApplies } from './commands-binder.js';
import { bodyApplies, synchronousSnapshotSink, type SnapshotSink } from './commands-body.js';
import { codexApplies } from './commands-codex.js';
import { coherenceApplies } from './commands-coherence.js';
import { deleteApplies } from './commands-delete.js';
import { reviewCommandRegistrations } from './commands-review.js';
import type { ProjectState } from './state.js';
import { projectCommandRegistrations, type ProjectAssetPort } from './commands-project.js';
import type { UndoRetentionLedger } from './picture-retention.js';
import { pictureCommandRegistrations } from './commands-pictures.js';
import { agentFileCommandRegistrations } from './commands-agent-files.js';
import { skillCommandRegistrations, type SkillStaging } from './commands-skills.js';
import type { ProjectSourcePort } from './commands-sources-import.js';
import { hookCommandRegistrations } from './commands-hooks.js';
import { codexImportCommandRegistrations } from './commands-codex-import.js';
import { macroCommandRegistrations } from './commands-macros.js';
import { shotImageCommandRegistrations } from './commands-shot-image.js';
import { furnitureApplies } from './commands-furniture.js';
import { scriptApplies } from './commands-script.js';
import { timelineApplies } from './commands-timeline.js';
import { hallCommandRegistrations } from './commands-halls.js';
import { comicCommandRegistrations } from './commands-comic.js';
import { calendarCommandRegistrations } from './commands-calendar.js';
import { anchorPortOf, type AnchorPort } from './body-write.js';

export { systemCommandClock, type CommandClock, type RestoredStamps, type RestoreTable } from './apply-support.js';
export { synchronousSnapshotSink, type BodySnapshot, type SnapshotSink } from './commands-body.js';

export interface ProjectCommandOptions {
  readonly clock?: CommandClock;
  /**
   * §5.1 rule 7: the snapshot lives in the IndexedDB runtime store, never the
   * artifact. Defaults to `synchronousSnapshotSink`, so a caller with no store
   * still gets a fully reversible group — the in-memory artifact is what §5
   * requires, and the durable row is a retention concern.
   */
  readonly snapshots?: SnapshotSink;
  /**
   * The exporter, for the two export names. **Injected, not imported** — the
   * exporter reads this store, so the store importing it would be a cycle. With no
   * exporter the two names stay descriptor-only and the registry refuses them
   * loudly.
   */
  readonly exporter?: ExportCommandPort;
  /**
   * The external-call command, `mcp.invoke` (extensibility.md §6). **Injected, not imported**: its descriptor
   * validates against the live MCP client and its apply awaits a server, and that client lives in
   * `@caotang/mcp-client`, which this package does not depend on. Without it the name stays descriptor-only and
   * the registry refuses it as not wired, so an external call is never reachable by accident.
   */
  readonly mcpInvoke?: McpInvokeCommandPort;
  /**
   * The writer's read of a resource, `mcp.readResource` (extensibility.md §6). **Injected** for the reason `mcpInvoke` is: its descriptor checks
   * the URI against the live MCP client. Without it the name stays descriptor-only and is refused as not wired. The descriptor is
   * `agentRisk: 'never'`, so nothing an agent sends reaches the apply.
   */
  readonly mcpReadResource?: McpReadResourceCommandPort;
  /**
   * The storyboard module's shot commands (storyboard.md §3.1): `storyboard.create`, `shot.create` and
   * `shot.setMeta`. **Injected, not imported**: the guards and the write belong to `@caotang/storyboard`, which
   * depends on this package. Without it the three names stay descriptor-only and are refused as not wired.
   */
  readonly shots?: ShotCommandPort;
  /** The host's asset port, for the cover image, the picture imports (pictures.md §2.4) and the import preview's commit. */
  /**
   * The project's asset port, for `project.importAsset` (the cover image), `asset.import` and `asset.importBatch` (pictures.md §2.4). **Injected, not imported**, for the reason the
   * other ports are: the host owns where the bytes are written. Without it the name stays descriptor-only and is refused as not wired.
   */
  readonly assets?: ProjectAssetPort;
  /**
   * The undo-capture retention ledger (pictures.md §6.6.1 root 4): applies that capture a compensation which can name a picture
   * note the ids here, keyed by the dispatch's command id, so the host's undo root can enumerate what an open undo group still
   * retains. Without it the names stay as they are and the host's undo root scans only the inverse commands' params.
   */
  readonly undoRetention?: UndoRetentionLedger;
  /**
   * The paragraph-anchor resolver (pictures.md §2.3): the one operation that carries a body write's
   * `{docId, oldBody, newBody, revision, priorLinks}` and returns the document's paragraph links
   * mapped across the write, with explicit `orphaned`/`moved` outcomes. **Injected, not imported**,
   * for the reason the other ports are: the store cannot import `@caotang/editor`, whose ladder the
   * guarded fallback uses. Defaults to the pure `@caotang/pictures` mapper, so a caller with no port
   * still gets true anchors; the desktop and Node composition roots inject it explicitly.
   */
  readonly anchors?: AnchorPort;
  /**
   * The staging `skill.import` takes a skill folder from (extensibility.md §10): the host stages the files the writer chose and names
   * the token. Without it `skill.import` stays descriptor-only and is refused as not wired; the other three skill commands need nothing.
   */
  readonly skillStaging?: SkillStaging;
  /**
   * The project source port for `source.import` and `source.importBatch` (sources-and-evidence.md §2.4). Injected by the host,
   * which owns both the single-use staging tokens and the artifact filesystem; without it the names stay descriptor-only.
   */
  readonly sources?: ProjectSourcePort;
}

/** A shot command's report for the activity row (command-bus §8): the nodes it touched, and what it did. */
export interface ShotCommandReport {
  readonly affected: readonly { readonly nodeId: string; readonly title: string }[];
  readonly summary: string;
}

/**
 * The storyboard module's apply for one shot command, as the store sees it. It runs the module's guards and
 * writes, and refuses with the bus error it built, before any write. The store owns what the bus owns around it:
 * the undo inverse, the activity row, and the refusal's place in the pipeline.
 */
export interface ShotCommandPort {
  apply(
    state: ProjectState,
    name: 'storyboard.create' | 'shot.create' | 'shot.setMeta',
    params: unknown,
    now: Date,
  ): Result<ShotCommandReport, CommandError>;
}

/**
 * What `mcp.invoke` needs from the MCP client, as the store sees it. `@caotang/mcp-client`'s
 * `mcpInvokeRegistration` builds both halves, and nothing here reads a server: the descriptor is the one that
 * validates a call against the live client, and the apply awaits its result (the bus's `executeAsync`).
 */
export interface McpInvokeCommandPort {
  readonly descriptor: CommandDescriptor<unknown>;
  readonly apply: CommandApply<unknown, unknown>;
}

/** What `mcp.readResource` needs from the MCP client: the same two halves as {@link McpInvokeCommandPort}, for the writer's read. */
export type McpReadResourceCommandPort = McpInvokeCommandPort;

/**
 * What `export.compile` and `export.compileSelection` ask the exporter for. Declared
 * here, as a structural port: the exporter (`@caotang/exporter`) implements it, and the
 * store only ever calls it, so neither package imports the other.
 */
export interface ExportCommandRequest {
  /** `export.compile` is the whole manuscript; `export.compileSelection` names nodes. */
  readonly selection: { readonly kind: 'manuscript' } | { readonly kind: 'nodes'; readonly includeRootIds: readonly string[] };
  readonly format: string;
  readonly recipeName?: string;
  readonly templateId?: string;
  /** The dispatch's clock reading, for the log row's `at`. */
  readonly at: number;
}

/** What the bus reports and returns for one compile — the facts, not the blob (exporter.md §5). */
export interface ExportCommandDigest {
  readonly jobId: string;
  readonly status: 'queued';
  readonly format: string;
  /** The `exports/` path reserved for the artifact. */
  readonly output: string;
  readonly chapterCount: number;
  readonly sceneCount: number;
  readonly blockCount: number;
  readonly wordCount: number;
  /** Labels of the empty documents left out, e.g. `Chapter 3 → The Call`. */
  readonly skippedDocs: readonly string[];
  readonly tocIncluded: boolean;
  readonly notes: readonly string[];
}

export interface ExportCommandOutcome {
  readonly digest: ExportCommandDigest;
  /** The §8 checkpoint label for the compensation, e.g. `delete exports/Book.md`. */
  readonly restoreLabel: string;
  /**
   * §5's compensation: removes what this compile wrote. The exporter queues it behind
   * the write it undoes, so it is safe to call before that write has landed.
   */
  readonly restore: () => void;
}

/**
 * The exporter, as the store sees it.
 *
 * **Synchronous, and that is the contract (command-bus.md A2).** `compile` runs the
 * synchronous half — flatten, the digest, the output name — and returns. The render
 * and the write are the exporter's to queue, because DOCX and EPUB are loaded
 * lazily and an apply cannot await. Throwing before anything is reserved is how the
 * port refuses a request it cannot run; the bus reports that as `internal` with no
 * undo group and no log row.
 */
export interface ExportCommandPort {
  compile(state: ProjectState, request: ExportCommandRequest): ExportCommandOutcome;
}

/** §8's digest for one compile: the counts tell a whole-book compile from a part, and what was skipped. */
// -------------------------------------------------------------------------
// Export — `export.compile` and `export.compileSelection`. Registered only when an
// exporter is injected (see `ProjectCommandOptions.exporter`).
// -------------------------------------------------------------------------
function exportSummary(digest: ExportCommandDigest): string {
  const skipped = digest.skippedDocs.length === 0 ? '' : `; skipped ${countOf(digest.skippedDocs.length, 'empty document')}`;
  return `compiled ${countOf(digest.chapterCount, 'chapter')} and ${countOf(digest.sceneCount, 'scene')} (${countOf(digest.wordCount, 'word')}) as ${digest.format} to ${digest.output}${skipped}`;
}

/**
 * The two export applies. The compensation is the emitted file (exporter.md §5: "undo = delete the emitted file(s)"),
 * and `affected` is empty because a compile changes no node's content. A recipe, if named, is resolved by the port; for a
 * part it supplies only the options, never the selection.
 */
function exportApplies(port: ExportCommandPort, clock: CommandClock): ApplyMap {
  const compile = (
    state: ProjectState,
    selection: ExportCommandRequest['selection'],
    params: Pick<ExportCompileParams, 'format' | 'recipeName' | 'templateId'>,
    context: Parameters<ProjectApply<unknown>>[2],
  ): ExportCommandDigest => {
    const outcome = port.compile(state, {
      selection,
      format: params.format,
      recipeName: params.recipeName,
      templateId: params.templateId,
      at: clock.now(),
    });
    context.undo.compensate(outcome.restoreLabel, outcome.restore);
    context.report({ affected: [], summary: exportSummary(outcome.digest) });
    return outcome.digest;
  };
  return {
    'export.compile': (state, params, context) => compile(state, { kind: 'manuscript' }, params, context),
    'export.compileSelection': (state, params, context) =>
      compile(state, { kind: 'nodes', includeRootIds: [...params.includeRootIds] }, params, context),
  };
}

/**
 * The storyboard shot applies. Each runs the module's apply through the port; a refusal is thrown as an `ApplyRefusal`,
 * so the bus returns the module's own error and writes nothing. Undoing a created folder or shot deletes it; the inverse
 * of `shot.setMeta` swaps the stored and expected values (storyboard.md §4).
 */
function shotApplies(port: ShotCommandPort, clock: CommandClock): ApplyMap {
  function shot<P>(
    name: 'storyboard.create' | 'shot.create' | 'shot.setMeta',
    inverse: (params: P) => Command,
    nodeId: (params: P) => string,
  ): ProjectApply<P> {
    return (state, params, context) => {
      const applied = port.apply(state, name, params, new Date(clock.now()));
      if (!applied.ok) throw new ApplyRefusal(applied.error);
      context.undo.inverse(inverse(params));
      context.report({ affected: [...applied.value.affected], summary: applied.value.summary });
      return { nodeId: nodeId(params) };
    };
  }
  const deleteCreated = (params: { readonly id: string }): Command =>
    inverseCommand('project.deleteNode', { nodeId: params.id }, clock);
  return {
    'storyboard.create': shot<StoryboardCreateCommandParams>('storyboard.create', deleteCreated, (params) => params.id),
    'shot.create': shot<ShotCreateCommandParams>('shot.create', deleteCreated, (params) => params.id),
    'shot.setMeta': shot<ShotSetMetaCommandParams>(
      'shot.setMeta',
      (params) =>
        inverseCommand(
          'shot.setMeta',
          { nodeId: params.nodeId, stored: (params.expect ?? null) as Record<string, unknown> | null, expect: params.stored ?? null },
          clock,
        ),
      (params) => params.nodeId,
    ),
  };
}

const SOURCE_EDITS = ['source.annotate', 'source.rename', 'source.setMeta', 'source.delete', 'source.reanchor'] as const;
const RESEARCH_EDITS = ['research.save', 'research.gap'] as const;
const SOURCE_IMPORTS = ['source.import', 'source.importBatch', 'source.retext'] as const;

/**
 * The applies whose modules load on first use, so a project that never imports or reads a source does not pay for the
 * batch or artifact writer: the source edits always, the source imports with the host's source port, and the import
 * preview's commit (import-preview.md §5) with its asset port. Each dynamic `import()` is the chunk boundary.
 */
function lazyApplies(clock: CommandClock, options: ProjectCommandOptions): ApplyMap {
  const applies: Partial<Record<CommandName, ProjectApply<Record<string, unknown>>>> = {};
  for (const name of SOURCE_EDITS) {
    applies[name] = (state, params, context) =>
      import('./commands-sources.js').then((module) => module.apply(name, clock, state, params, context, options.undoRetention));
  }
  for (const name of RESEARCH_EDITS) {
    applies[name] = (state, params, context) =>
      import('./commands-research.js').then((module) => module.apply(name, clock, state, params, context));
  }
  // a source does not pay for the artifact writer. The import applies join only when the host injects its staging and artifact port.
  const sources = options.sources;
  if (sources !== undefined) {
    for (const name of SOURCE_IMPORTS) {
      applies[name] = (state, params, context) =>
        import('./commands-sources-import.js').then((module) => module.sourceImportApplies(clock, sources, options.undoRetention)[name](state, params, context));
    }
  }
  const assets = options.assets;
  if (assets === undefined) return applies;
  const importTree: ProjectApply<ImportTreeParams> = (state, params, context) =>
    import('./commands-import.js').then((module) => module.importTreeApply(clock, assets)(state, params, context));
  return { ...applies, 'binder.importTree': importTree };
}

/** Swaps in a client-built registration (descriptor and apply) for a name the bus registers descriptor-only. */
function replaceRegistration(registry: CommandRegistry, name: 'mcp.invoke' | 'mcp.readResource', port: McpInvokeCommandPort | undefined): void {
  if (port === undefined) return;
  (registry as Record<CommandName, CommandRegistration<unknown, unknown>>)[name] = { descriptor: port.descriptor, apply: port.apply };
}

/** The store's registry: §9's closed set with every apply the options allow attached. Pass it to `execute()`. */
export function createProjectCommandRegistry(options: ProjectCommandOptions = {}): CommandRegistry {
  const clock = options.clock ?? systemCommandClock;
  // The paragraph-anchor port of pictures.md §2.3, injected by the composition roots; the pure default
  // keeps a host that injects nothing on true anchors too.
  const anchors = anchorPortOf(options);
  // The stamps an inverse restores, shared by every inverse this registry mints.
  const restore = createRestoreTable();
  const assets = options.assets === undefined ? {} : { assets: options.assets };

  const registry = buildRegistry();
  attachApplies(registry, {
    ...coherenceApplies(clock, restore),
    ...binderApplies(clock, restore),
    ...codexApplies(clock),
    ...deleteApplies(options.undoRetention),
    ...bodyApplies({ clock, sink: options.snapshots ?? synchronousSnapshotSink, anchors, undoRetention: options.undoRetention }),
    // the bus's own, already in `registry` through `buildRegistry()`, so each entry keeps its descriptor and gains the apply.
    ...furnitureApplies(clock, restore),
    ...scriptApplies(clock),
    ...timelineApplies(),
    ...(options.exporter === undefined ? {} : exportApplies(options.exporter, clock)),
    ...(options.shots === undefined ? {} : shotApplies(options.shots, clock)),
    ...lazyApplies(clock, options),
  });
  replaceRegistration(registry, 'mcp.invoke', options.mcpInvoke);
  replaceRegistration(registry, 'mcp.readResource', options.mcpReadResource);

  // The feature modules that build their own registrations, each gating on the ports it needs.
  const registrations: readonly Partial<CommandRegistry>[] = [
    hallCommandRegistrations({ clock }),
    comicCommandRegistrations({ clock, anchors }),
    projectCommandRegistrations({ clock, ...assets }),
    calendarCommandRegistrations({ clock }),
    skillCommandRegistrations({ clock, ...(options.skillStaging === undefined ? {} : { staging: options.skillStaging }) }),
    agentFileCommandRegistrations({ clock }),
    macroCommandRegistrations({ clock }),
    hookCommandRegistrations({ clock }),
    codexImportCommandRegistrations({ clock }),
    shotImageCommandRegistrations({ clock, ...assets, ...(options.shots === undefined ? {} : { shots: options.shots }) }),
    pictureCommandRegistrations({
      clock,
      ...assets,
      ...(options.undoRetention === undefined ? {} : { undoRetention: options.undoRetention }),
      anchors,
    }),
    reviewCommandRegistrations({ clock }),
  ];
  for (const registration of registrations) Object.assign(registry, registration);
  return registry;
}
