/**
 * The store's command registry — [command-bus.md §5 and §9](../../../docs/architecture/command-bus.md).
 *
 * The bus never depends on the store and owns no project state (§1), so its own registry carries descriptors only for the
 * project commands, and `resolveCommand` refuses them as "registered but has no implementation in this build". The store
 * attaches the applies next to the state they mutate and hands the bus this registry, which `execute()` takes as its third
 * parameter; `test/commands.test.ts` pins both halves.
 *
 * The applies live by family: the binder and notes (commands-binder.ts), the codex (commands-codex.ts), the delete
 * (commands-delete.ts), the body writes (commands-body.ts), coherence (commands-coherence.ts), and the feature modules
 * beside them. A command whose effect needs something the store does not own — the exporter, the MCP client, the
 * storyboard module, the host's asset, source and skill staging — is registered only when the host injects that port;
 * without it the name stays descriptor-only and is refused as not wired.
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
   * §5.1 rule 7: the snapshot lives in the IndexedDB runtime store, never the artifact. Defaults to
   * `synchronousSnapshotSink`, so a caller with no store still gets a fully reversible group.
   */
  readonly snapshots?: SnapshotSink;
  /** The exporter, for the two export names. Injected, because the exporter reads this store. */
  readonly exporter?: ExportCommandPort;
  /** `mcp.invoke` (extensibility.md §6): its descriptor validates against the live MCP client, a package this one does not depend on. */
  readonly mcpInvoke?: McpInvokeCommandPort;
  /** `mcp.readResource` (extensibility.md §6), injected for the reason `mcpInvoke` is. Its descriptor is `agentRisk: 'never'`. */
  readonly mcpReadResource?: McpReadResourceCommandPort;
  /** The storyboard module's shot commands (storyboard.md §3.1), whose guards belong to `@caotang/storyboard`. */
  readonly shots?: ShotCommandPort;
  /** The host's asset port, for the cover image, the picture imports (pictures.md §2.4) and the import preview's commit. */
  readonly assets?: ProjectAssetPort;
  /**
   * The undo-capture retention ledger (pictures.md §6.6.1 root 4): applies whose compensation can name a picture note the
   * ids here, keyed by the dispatch's command id, so the host's undo root can enumerate what an open group still retains.
   */
  readonly undoRetention?: UndoRetentionLedger;
  /**
   * The paragraph-anchor resolver (pictures.md §2.3), injected because the store cannot import `@caotang/editor`.
   * Defaults to the pure `@caotang/pictures` mapper, so a caller with no port still gets true anchors.
   */
  readonly anchors?: AnchorPort;
  /** The staging `skill.import` takes a skill folder from (extensibility.md §10). */
  readonly skillStaging?: SkillStaging;
  /** The project source port for `source.import`, `source.importBatch` and `source.retext` (sources-and-evidence.md §2.4). */
  readonly sources?: ProjectSourcePort;
}

/** A shot command's report for the activity row (command-bus §8): the nodes it touched, and what it did. */
export interface ShotCommandReport {
  readonly affected: readonly { readonly nodeId: string; readonly title: string }[];
  readonly summary: string;
}

/**
 * The storyboard module's apply for one shot command. It runs the module's guards and writes, and refuses with the bus
 * error it built before any write; the store owns the undo inverse, the activity row and the refusal's place.
 */
export interface ShotCommandPort {
  apply(
    state: ProjectState,
    name: 'storyboard.create' | 'shot.create' | 'shot.setMeta',
    params: unknown,
    now: Date,
  ): Result<ShotCommandReport, CommandError>;
}

/** What `mcp.invoke` needs from the MCP client (`mcpInvokeRegistration` builds both halves); the apply is awaited by `executeAsync`. */
export interface McpInvokeCommandPort {
  readonly descriptor: CommandDescriptor<unknown>;
  readonly apply: CommandApply<unknown, unknown>;
}

/** What `mcp.readResource` needs from the MCP client: the same two halves as {@link McpInvokeCommandPort}. */
export type McpReadResourceCommandPort = McpInvokeCommandPort;

/** What the two export commands ask the exporter for: a structural port, so neither package imports the other. */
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
  /** §5's compensation: removes what this compile wrote. The exporter queues it behind the write it undoes. */
  readonly restore: () => void;
}

/**
 * The exporter, as the store sees it. Synchronous by contract (command-bus.md A2): `compile` runs the flatten, the digest
 * and the output name, and the exporter queues the render and the write. Throwing before anything is reserved is how
 * the port refuses; the bus reports that as `internal` with no undo group and no log row.
 */
export interface ExportCommandPort {
  compile(state: ProjectState, request: ExportCommandRequest): ExportCommandOutcome;
}

/** §8's digest for one compile: the counts tell a whole-book compile from a part, and what was skipped. */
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
      import('./commands-sources.js').then((module) => module.apply(name, clock, state, params, context));
  }
  const sources = options.sources;
  if (sources !== undefined) {
    for (const name of SOURCE_IMPORTS) {
      applies[name] = (state, params, context) =>
        import('./commands-sources-import.js').then((module) => module.sourceImportApplies(clock, sources)[name](state, params, context));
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
  ];
  for (const registration of registrations) Object.assign(registry, registration);
  return registry;
}
