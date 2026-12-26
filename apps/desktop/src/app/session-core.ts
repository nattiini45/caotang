/**
 * One open project: the bus, its state, the undo store, the activity log, the autosave scheduler, the persistence
 * queue, the exporter and the agent's harness, wired together once.
 *
 * ## Every mutation goes through `dispatch`
 *
 * The UI never edits `state` directly. A gesture calls `dispatch(name, params)`, which builds a `Command` and runs it
 * through `execute()` with the store's registry, the same path an agent's tool call takes (ui-modules §0.4). Undo runs
 * its inverses through the same `execute()`, so a reversal is logged and persisted like any other command.
 *
 * ## One undo store and one activity log, shared with the agent
 *
 * The harness owns the undo store and the activity log its calls write to (agent-harness §5). The session takes both
 * from it rather than building its own, so a user gesture, an agent turn and an undo of either land in one history:
 * the Undo button, the activity panel and "restore to before this turn" all read the same groups (session-undo.ts). The
 * registry is shared too, and the exporter behind `export.compile` is swapped, not the registry, when a folder is attached.
 *
 * ## Body text takes the autosave path
 *
 * Typing is debounced by `createAutosave` (800 ms, editor-engine §9, or the writer's setting). Its writer dispatches
 * `doc.write` through the bus. The bus is the revision authority: the autosave's `expectedRevision` is whatever the bus
 * last returned, and a conflict surfaces as `RevisionConflictError`, which autosave treats as the non-retryable
 * failure it is. The first write of a sitting opens the writing session (sessions.ts), and autosave counts each stored
 * change into it.
 *
 * ## Revision after undo
 *
 * An undo writes the earlier body back as a write of its own, so the store's revision moves *up* with it and never back
 * (`compensateBody`, command-bus §5, project-format §4). The autosave's base follows the store: it is re-seeded from the
 * state when the editor (re)opens a document, and when an undo or a restore changes the body under an open editor (the
 * editor's `setRevision` re-opens the slot on the revision the store now holds). It is never re-seeded while a write is
 * pending, which is autosave's own rule.
 *
 * ## Maintenance on open
 *
 * Opening a project runs the snapshot retention sweep (command-bus §5.1) once. The sweep reads the runtime store and
 * deletes what the ladder rejects. Undo does not read those rows (its snapshots are in memory), so the sweep cannot
 * take back an undo group that is still on the stack.
 *
 * ## Exports
 *
 * The exporter is injected into the registry (exporter.md §5, session-exports.ts). Its artifacts go through an `ExportStore`,
 * which mirrors them into a project folder once one is attached. The exporter takes its listing of `exports/` when it is made,
 * so attaching a folder makes it again, and the registry reaches the new one through a port that never changes.
 *
 * ## Pictures and findings
 *
 * The listing of the project's images, the open's image check and the sweep's inventory are session-pictures.ts; the findings
 * file and its scans are session-coherence.ts. The session lends each the parts of itself it reads.
 */

import { t } from '@lingui/core/macro';
import { type CoherenceFile } from '@caotang/coherence';
import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  executeAsync,
  type ActivityLog,
  type BusContext,
  type Command,
  type CommandError,
  type CommandName,
  type CommandParams,
  type CommandRegistry,
  type DocWriteParams,
  type ExecutionOutcome,
  type Result,
  type UndoStore,
  type ViewState,
} from '@caotang/bus';
import {
  AUTOSAVE_DEBOUNCE_MS,
  DEFAULT_RETENTION,
  RevisionConflictError,
  appendSession,
  createAutosave,
  backfillProjectIdentity,
  createAssetStaging,
  createProjectCommandRegistry,
  createSkillStaging,
  createMemorySourceStaging,
  createSessionTracker,
  domFlushSignals,
  evictSnapshots,
  pruneRuns,
  readRuns,
  readSourceFile,
  reachableSourceProjectionPaths,
  sourceProjectionPathsOf,
  undoGroupSourceProjections,
  getRevision,
  resolveRetentionConfig,
  systemCommandClock,
  writeBodySnapshot,
  type Autosave,
  type RetryableAssetStaging,
  UndoRetentionLedger,
  type PermissionRule,
  type ProjectState,
  type RetentionConfig,
  type RuntimeStore,
  type SkillStaging,
  type SessionTracker,
  type SourceProjectionReachReader,
  type SourceStaging,
  type WriteDocumentResult,
} from '@caotang/store';
import { newId } from '@caotang/ids';
import { shotCommandPort } from '@caotang/storyboard';
import { type Harness, type SourcedRule } from '@caotang/harness';

import type { ElicitationStore } from './elicitation.js';
import { CoherenceReviewSession } from './coherence-review-state.js';
import { SessionHandle } from './session-handle.js';
import { forgetTray } from './timeline-tray.js';
import type * as LazyHarness from './lazy-harness.js';
import type { HarnessRuntime } from './lazy-harness.js';
import { createHarnessWorker, type HarnessWorkerHandle } from '../workers/harness-worker-port.js';
import { TranscriptionReviewBroker } from './transcription-review.js';
import { CodexMentions } from './codex-model.js';
import { ExportStore } from './exports.js';
import { inkCompilerStatus, requestInkCompilerFor } from './ink-compiler.js';
import { ProjectAssets } from './project-assets.js';
import type { SourcePdfHost } from '../source-pdf/host.js';
import { browserPictureDecoder } from './picture-decoder.js';
import { MacroReviews } from './macro-reviews.js';
import { ScopedRules } from './scoped-rules.js';
import { SkillReviews } from './skill-reviews.js';
import type { TasksHome } from './tasks-io.js';
import { Persistence } from './persistence.js';
import { dropHistoryOf } from './history-store.js';
import { PendingJournal, type PendingFailure } from './pending-journal.js';
import { browserStorage } from './unsent-copy.js';
import type { TabStop } from './tab-stop.js';
import { i18n } from '@lingui/core';

import { hallNameOf } from './hall-model.js';
import { aggregateSaveState, channelSource, type SaveChannel, type SaveChannelName, type SaveSource, type SaveState } from './save-channel.js';
import { retryingImport } from './retrying-import.js';
import { SessionFindings } from './session-coherence.js';
import { SessionExports } from './session-exports.js';
import { SessionPictures } from './session-pictures.js';
import { SessionUndo } from './session-undo.js';
import type { Durability, RejectedDispatch, SessionOptions, WrittenBody } from './session-types.js';

/** A user command with a fresh id, issued now. */
export function userCommand<N extends CommandName>(name: N, params: CommandParams[N]): Command<CommandParams[N]> {
  return { id: newId('cmd'), name, params, issuedBy: 'user', createdAt: Date.now() };
}

export abstract class SessionCore {
  protected readonly options: SessionOptions;
  readonly projectId: string;
  readonly state: ProjectState;
  readonly view: ViewState = createViewState();
  /** The activity log: the harness's, so an agent turn's rows and a user's rows are one history. */
  readonly log: ActivityLog;
  /** The undo store: the harness's, for the same reason. */
  readonly undo: UndoStore;
  readonly persistence: Persistence;
  readonly autosave: Autosave;
  /** The words typed since the last save, kept where a page that goes away cannot take them (pending-journal.ts). */
  private readonly pending: PendingJournal;
  /** The timer of the journal's current window, or `null` between windows. */
  private pendingTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingWindowMs: number;
  /** What an open that recovered words from the journal says to the writer (`setReloadNotice`). */
  private reloadNoticeText: string | null = null;
  /** The exporter's artifacts: held for the session, and mirrored into a project folder when one is open. */
  readonly exports = new ExportStore();
  /** The project's images, the cover among them: written by the import, read by the exporter, carried by the bundle. */
  readonly assets: ProjectAssets;
  /** The images the writer has chosen and the next `project.importAsset` will take: held in memory, and single-use. */
  protected readonly assetStaging: RetryableAssetStaging = createAssetStaging();
  /**
   * The agent's harness and the pieces made beside it (lazy-harness.ts), or `null` until `harnessReady` has resolved. The harness
   * is a separate download: the writer's own commands, undo and autosave never wait for it.
   */
  private harnessRuntime: HarnessRuntime | null = null;
  private readonly loadHarness = retryingImport(() => import('./lazy-harness.js').then((module) => this.makeHarness(module)));
  /** The agent controller pins the turn's model here; absent a turn, the conservative answer is text only. */
  private pictureVision: () => boolean = () => false;
  /** The transient, app-side gate between generated transcription pages and their single bus publication. */
  readonly transcriptionReviews = new TranscriptionReviewBroker();
  /** The picture ids the captured compensations of this session's open undo groups still name: a root of the sweep's inventory (pictures.md §6.6.1). */
  protected readonly undoRetention = new UndoRetentionLedger();
  protected readonly pictures: SessionPictures;
  protected readonly exporter: SessionExports;
  protected readonly findings: SessionFindings;
  protected readonly history: SessionUndo;
  /** The skill folders the writer has chosen and the next `skill.import` will take: held in memory, and single-use. */
  protected readonly skillStaging: SkillStaging = createSkillStaging();
  /** The PDF bytes and projections the writer chose and the next source import takes: held in memory, retryable after a failed write and scoped to this project. */
  protected readonly sourceStaging: SourceStaging;
  protected sourcePdfHost: SourcePdfHost | null = null;
  /** The writer's reviews of this project's skills. A skill the writer has not read is not offered to the agent (extensibility.md §10). */
  readonly skillReviews: SkillReviews;
  readonly scopedRules: ScopedRules;
  /** The writer's reviews of this project's macros. A macro whose bytes the writer has not approved is not offered to the agent (extensibility.md §10). */
  readonly macroReviews: MacroReviews;
  /** The mention cache the codex panel's appearance view reads (codex-panels §1). */
  readonly mentions = new CodexMentions();
  protected readonly registry: CommandRegistry;
  /** The app's elicitation store, exposed for the panel's input card. */
  readonly elicitation?: ElicitationStore;
  protected readonly runtime: RuntimeStore;
  protected readonly bus: BusContext;
  private readonly listeners = new Set<() => void>();
  private readonly written = new Map<string, WrittenBody>();
  /** The writing session: opened by the first write of a sitting, ended by `close` (sessions.ts). */
  protected readonly sitting: SessionTracker;
  private readonly retention: RetentionConfig;
  private durabilityState: Durability = { persisted: null, usage: null, quota: null };
  private readonly maintenanceRun: Promise<void>;
  private maintenanceFailure: unknown = null;
  readonly handle = new SessionHandle();
  private version = 0;
  private readonly rejections: RejectedDispatch[] = [];
  private cpuWorker: HarnessWorkerHandle | null = null;
  readonly coherenceReview = new CoherenceReviewSession(() => this.bump(), (result) => this.applyCoherenceFile(result.file));
  /** The project's recurring tasks and where they are saved (tasks-io.ts). Null until the lifecycle has loaded them. */
  protected tasksHome_: TasksHome | null = null;
  protected detachTasks: (() => void) | null = null;
  private readonly appSaveChannels: readonly SaveChannel[];
  private readonly detachSaveChannels: (() => void)[];
  /** Lets go of the lifecycle signals the pending journal and the findings file are written on, and of the tab's focus signals (see the constructor). */
  private readonly detachSignals: (() => void)[];

  protected readonly appRules: () => readonly PermissionRule[];

  /**
   * The re-extraction projections the live shelf's records or an open undo group's captured shelf still name
   * (sources-and-evidence.md §5.4): what a bundle carries.
   */
  sourceProjectionReach(): ReadonlySet<string> {
    return reachableSourceProjectionPaths(this.state.sources, undoGroupSourceProjections(this.undo.groups(), this.undoRetention, this.undo.registeredCommandIds()));
  }

  /**
   * A reader of reachability for the sweep (§5.4): each call reads the live shelf (`this.state.sources`) and the ledger
   * revision, so any shelf replacement stops the sweep. A save that passes the shelf snapshot it wrote keeps that
   * snapshot's named projections as additional protected paths on every read.
   */
  sourceProjectionSweep(snapshot?: ProjectState['sources']): SourceProjectionReachReader {
    const pinned = snapshot === undefined ? [] : sourceProjectionPathsOf(snapshot.sources);
    return () => ({
      shelf: this.state.sources,
      retained: undoGroupSourceProjections(this.undo.groups(), this.undoRetention, this.undo.registeredCommandIds()),
      revision: this.undoRetention.revision,
      preserved: pinned,
      complete: true,
    });
  }

  constructor(options: SessionOptions) {
    this.options = options;
    this.appSaveChannels = options.saveChannels ?? [];
    this.appRules = options.appRules ?? (() => []);
    this.projectId = options.projectId;
    this.sourceStaging = createMemorySourceStaging(options.projectId);
    this.state = options.state;
    this.runtime = options.store;
    this.retention = resolveRetentionConfig(options.retention ?? DEFAULT_RETENTION);

    // epub-metadata.md: a project that predates the identifier and the language gets them here, once, and the save that
    // follows writes them. It is idempotent, so a folder load that already ran it changes nothing a second time.
    const backfilled = backfillProjectIdentity(this.state.manifest);

    this.skillReviews = options.skillReviews ?? SkillReviews.none(options.projectId);
    this.scopedRules = options.scopedRules ?? ScopedRules.none(options.projectId);
    this.macroReviews = options.macroReviews ?? MacroReviews.none(options.projectId);
    this.assets = options.assets ?? new ProjectAssets();
    // The browser's copy of the project's images, so a reopened project's images read back after a reload. Every read and
    // write of the assets waits for this binding (project-assets.ts), so nothing is written to a store that is not yet bound.
    void this.assets.persistFor(options.projectId);
    this.elicitation = options.elicitation;
    this.pictures = new SessionPictures({
      projectId: this.projectId,
      state: this.state,
      assets: this.assets,
      store: this.runtime,
      ledger: this.undoRetention,
      undo: () => this.undo,
      keepPending: () => this.pending.keep(),
      changed: () => {
        this.persistence.schedule();
        this.bump();
      },
      bump: () => this.bump(),
    });
    this.exporter = new SessionExports({ state: this.state, exports: this.exports, assets: this.assets, pictures: this.pictures });
    this.findings = new SessionFindings({
      state: this.state,
      stopped: () => this.persistence.isStopped(),
      changed: () => this.afterCommand(),
      bump: () => this.bump(),
      harness: () => this.harnessRuntime?.harness,
      reviewRunning: () => this.coherenceReview.snapshot().kind === 'running',
      worker: () => this.harnessWorker(),
      readSourceArtifact: (path) => readSourceFile(this.runtime, this.projectId, path),
    });
    this.detachSaveChannels = [this.findings.saves, ...this.appSaveChannels].map((channel) => channel.subscribe(() => this.bump()));
    void this.pictures.refresh();
    const decoder = browserPictureDecoder();
    this.registry = createProjectCommandRegistry({
      clock: systemCommandClock,
      snapshots: (snapshot) => writeBodySnapshot(options.store, snapshot),
      // The exporter is a separate download (lazy-exporter.ts): a compile that reaches the port before `exportsReady` has loaded it
      // is refused as not ready yet, and starts the load.
      exporter: this.exporter.port,
      // The storyboard module's applies (storyboard.create, shot.create, shot.setMeta). Without this port the bus refuses
      // them as not wired, and shots.annotate, which the harness wires only when shot.setMeta has an apply, is refused too.
      shots: shotCommandPort(),
      undoRetention: this.undoRetention,
      // The cover image's bytes go to the project's asset store, which writes them through to the project folder when one
      // is open. The exporter reads the cover back from the same store (epub-metadata.md).
      // `list` and `readBytes` let the picture import find a file that has no record yet (a hash match against a file this store
      // already holds) instead of writing it twice.
      assets: {
        staging: this.assetStaging,
        writeBytes: (path, bytes) => this.assets.writeBytes(path, bytes),
        list: () => this.pictures.listing(),
        readBytes: (path) => this.assets.readBytes(path),
        has: (path) => this.assets.has(path),
        // The browser's decoder (pictures.md §6.4): HEIC where the browser reads it, and the 4096 px working copies a writer can choose
        // for large photos. Every picture import (the cover, a shot, `asset.import`) and `asset.storeWorkingCopies` run through it.
        ...(decoder === undefined ? {} : { decoder }),
        // The removal half (pictures.md §6.4.2): `asset.sweep` is registered only because this is here, and it reads every root of
        // §6.6.1 before it removes a file. It is the writer's command; no agent tool names it.
        deletion: {
          listRetention: () => this.pictures.retention(),
          remove: (paths) => this.assets.removeFiles(paths),
        },
      },
      // The skills the writer imports are staged here, and the command names them (extensibility.md §10).
      skillStaging: this.skillStaging,
      sources: {
        staging: this.sourceStaging,
        fs: () => import('@caotang/store/runtime-source-artifact-fs').then((module) => module.runtimeSourceArtifactFs(options.store, options.projectId)),
      },
    });

    // The undo store and the log are the session's, made here so no command waits for the harness; the harness registers its calls in
    // the same two once it has loaded (`harnessReady`), so a user gesture, an agent turn and an undo of either land in one history.
    // An undo replays through a bus that notifies like the harness's did: a replayed command schedules a save.
    this.log = createActivityLog();
    this.undo = createUndoStore({
      dispatch: (command) => execute(command, { ...this.bus, notify: () => this.afterCommand() }, this.harnessRuntime?.harness.registry ?? this.registry),
    });

    this.bus = {
      state: this.state,
      view: this.view,
      read: () => this.state,
      undo: this.undo,
      log: this.log,
      idempotency: createIdempotencyCache(),
      notify: () => this.bump(),
    };
    this.persistence = new Persistence(options.store, options.projectId, () => this.state, options.shadow);
    // The journal reads the autosave and the persistence only when it is asked to keep or prune, which is after both are made.
    this.pendingWindowMs = Math.min(options.debounceMs ?? AUTOSAVE_DEBOUNCE_MS, AUTOSAVE_DEBOUNCE_MS);
    this.pending = new PendingJournal(browserStorage(), options.projectId, {
      docIds: () => this.state.documents.keys(),
      bodyOf: (docId) => this.state.documents.get(docId)?.body,
      stored: (docId) => this.persistence.storedDocument(docId),
      pendingBodyOf: (docId) => this.autosave.pendingBodyOf(docId),
      dirtyDocIds: () => this.autosave.dirtyDocIds(),
      stopped: () => this.persistence.isStopped(),
    });
    this.pending.subscribe(() => this.bump());
    this.persistence.subscribe(() => {
      this.afterPersistence();
      this.bump();
    });
    // The identity this open filled in is written now, not at the next edit: an identifier that was never saved would be
    // minted again on the next open, and a retailer would see two books.
    if (backfilled.length > 0) this.persistence.schedule();

    this.sitting = createSessionTracker({
      projectId: options.projectId,
      append: (request) => options.sessionLog?.append(request.record) ?? appendSession(options.store, request),
    });
    const flushSignals = domFlushSignals({ visibility: document, page: window });
    this.autosave = createAutosave({
      source: 'write',
      projectId: options.projectId,
      write: this.writeDocument,
      dispatch: this.writeDocument,
      sessions: this.sitting,
      signals: flushSignals,
      ...(options.debounceMs === undefined ? {} : { debounceMs: options.debounceMs }),
    });
    this.autosave.subscribe((event) => {
      if (event.status.dirty) this.armPendingWindow();
      this.bump();
    });
    this.history = new SessionUndo({
      state: this.state,
      undo: this.undo,
      log: this.log,
      autosave: this.autosave,
      saved: () => this.saved(),
      afterUndo: () => {
        // An undo moves stored text without going through `writeDocument`, so no write this session made describes the
        // stored body any more. The editor's own-write test must not match one of them against the undone text (EditorPane).
        this.written.clear();
        this.scheduleSave();
        this.bump();
      },
    });
    this.detachSignals = [
      // The typing not yet saved is kept in this browser on the same signals the autosave flushes on, synchronously (pending-journal.ts): a
      // flush that starts during teardown may never finish, and `localStorage` has finished when the handler returns.
      flushSignals.subscribe(() => this.pending.keep()),
      // The findings file leaves on the same signals as the bodies (project-format §4). A findings save that failed is tried again when the tab
      // is hidden or leaves, instead of waiting for the next change. A save already in flight is not awaited here, since a pagehide handler
      // cannot wait for it: the save indicator and the unload warning cover that case.
      flushSignals.subscribe(() => this.findings.queueSave()),
      // A picture put into the project's folder from outside the app is picked up when the tab comes back to the front
      // (`SessionPictures.watch`); the listener is let go when the session closes.
      this.pictures.watch(),
    ];

    // Opening a project is the moment the retention ladder runs (command-bus §5.1). It is not awaited by the open:
    // a failed sweep is kept for the Data section to report, and the project opens regardless.
    this.maintenanceRun = this.sweepSnapshots();
  }

  /** Every rule the agent is held to now (`ProjectSession.rulesNow`), which the harness reads at each call. */
  abstract rulesNow(): readonly SourcedRule[];

  /** Pins the capability check `pictures.view` uses to the model route of the turn about to run. */
  setPictureVision(vision: () => boolean): void {
    this.pictureVision = vision;
  }

  private makeHarness(module: typeof LazyHarness): HarnessRuntime {
    const { options } = this;
    const { mcpHooks, modelHooks } = options;
    const hall = this.state.manifest.hall;
    const runtime = module.createHarnessRuntime({
      state: this.state,
      registry: this.registry,
      history: { undo: this.undo, log: this.log },
      assets: this.assets,
      readSourceBytes: (path) => readSourceFile(this.runtimeStore(), this.projectId, path),
      assetStaging: this.assetStaging,
      skillReviews: this.skillReviews,
      macroReviews: this.macroReviews,
      transcriptionReviews: this.transcriptionReviews,
      pictureVision: () => this.pictureVision(),
      notify: () => this.afterCommand(),
      rules: () => ({ rules: this.rulesNow() }),
      mcp: options.mcp,
      mcpHooks: mcpHooks === undefined ? undefined : () => mcpHooks(this.projectId),
      modelHooks: modelHooks === undefined ? undefined : () => modelHooks(this.projectId),
      presentAssets: options.presentAssets,
      coherence: options.coherence,
      extensionStates: options.extensionStates,
      additionalEntries: options.agentHarness?.additionalEntries,
      onlyTools: options.agentHarness?.onlyTools,
      extraAsyncPorts: options.agentHarness?.asyncPorts,
      // The hall's own name, in the writer's language, from the definition the app already fetches: the harness never carries definitions,
      // and until one arrives the hall is named by its id rather than not at all (halls.md §7.4).
      hallName: hall === undefined ? undefined : (id: string) => (id === this.state.manifest.hall?.id ? hallNameOf(id, i18n.locale ?? 'en') : undefined),
    });
    this.harnessRuntime = runtime;
    if (this.closing()) runtime.dispose();
    return runtime;
  }

  /**
   * The agent's harness, sharing this session's registry, undo store and log (agent-harness §3). It is made once, in its own download,
   * and the promise resolves with it; every caller that needs it waits here, and a session that never runs the agent never loads it.
   * A download that failed is not kept, so the next turn asks for it again.
   */
  async harnessReady(): Promise<Harness> {
    return (await this.loadHarness()).harness;
  }

  /** The harness runtime once `harnessReady` has resolved. Reading it earlier is a defect in the caller, which has to wait for the promise. */
  protected loadedHarness(): HarnessRuntime {
    if (this.harnessRuntime === null) throw new Error('The agent harness is not loaded yet: await session.harnessReady() first.');
    return this.harnessRuntime;
  }

  get harness(): Harness {
    return this.loadedHarness().harness;
  }

  /** Whether the session is closing or closed: nothing new starts in it. */
  private closing(): boolean {
    const kind = this.handle.getSnapshot().kind;
    return kind === 'closing' || kind === 'closed';
  }

  /* ------------------------------------------------------------------ *
   * React's view of the session: a version that changes on every commit.
   * ------------------------------------------------------------------ */

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  /** Tells every subscriber something changed. Public so the agent controller can say a turn moved. */
  bump(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  /* ------------------------------------------------------------------ *
   * Commands
   * ------------------------------------------------------------------ */

  /** Build a user command with a fresh id and run it. The one door the UI uses. */
  dispatch<N extends CommandName>(name: N, params: CommandParams[N], options: { readonly compileAnyway?: boolean } = {}): Result<ExecutionOutcome, CommandError> {
    return this.run(userCommand(name, params), options.compileAnyway === true);
  }

  /**
   * `dispatch` for a command whose apply is asynchronous. A refusal is kept for the status line, as every dispatch's is, unless `quiet`
   * says it is a question to the writer rather than a refusal; with `refreshAssets` the project's images are listed again before the
   * re-render, for a command that can have written one.
   */
  protected async dispatchAsync<N extends CommandName>(
    name: N,
    params: CommandParams[N],
    options: { readonly refreshAssets?: boolean; readonly quiet?: (error: CommandError) => boolean } = {},
  ): Promise<Result<ExecutionOutcome, CommandError>> {
    const result = await executeAsync(userCommand(name, params), this.bus, this.registry);
    if (!result.ok && options.quiet?.(result.error) !== true) this.reject(name, 'user', result.error.code);
    if (options.refreshAssets === true) await this.pictures.refresh();
    this.afterCommand();
    return result;
  }

  protected reject(command: CommandName, issuedBy: 'user' | 'agent', code: CommandError['code']): void {
    this.rejections.push({ command, issuedBy, code });
  }

  /**
   * Every dispatch that returned an error, oldest first. A refused dispatch writes no activity row (command-bus §8: one
   * entry per executed command), so this is the only record of one, and the e2e suite reads it through the test hook to
   * see a command that was attempted and turned away.
   */
  rejected(): readonly RejectedDispatch[] {
    return this.rejections;
  }

  /** `execute()` plus the two things every dispatch owes the UI: a re-render and a persistence pass. A writer's compile runs the project's export hooks. */
  private run(command: Command, compileAnyway = false): Result<ExecutionOutcome, CommandError> {
    const result = this.exporter.withHooks(command, compileAnyway, () => execute(command, this.bus, this.registry));
    if (!result.ok) {
      this.reject(command.name, command.issuedBy, result.error.code);
    } else if (command.name === 'project.deleteNode') {
      // The undo kept for a document that was deleted goes with it (history-store.ts).
      void dropHistoryOf(this.projectId, new Set(this.state.documents.keys()));
    }
    this.afterCommand();
    return result;
  }

  /**
   * Opens the journal's window on the first unsaved edit, and writes the journal when it closes: once per window while the writer types, not
   * per keystroke. A tab that is discarded or killed gets no lifecycle event, so this write is what it leaves behind.
   */
  private armPendingWindow(): void {
    if (this.pendingTimer !== null || this.closing()) return;
    this.pendingTimer = setTimeout(() => {
      this.pendingTimer = null;
      this.pending.keep();
    }, this.pendingWindowMs);
  }

  /** A persistence pass has settled or failed: the journal drops what the store holds, or yields to the unsent copy if the session stopped. */
  private afterPersistence(): void {
    if (this.persistence.isStopped()) this.pending.clearForStop(this.tabStop().keptInBrowser(browserStorage()));
    else this.pending.prune();
  }

  tabStop(): TabStop {
    return this.persistence.tabStop;
  }

  /** Why the typing not yet saved could not be kept in this browser, or `null`. The shell says it in the status line. */
  pendingFailure(): PendingFailure | null {
    return this.pending.failure();
  }

  /** What an open that recovered words kept through a reload says to the writer, or `null`. */
  reloadNotice(): string | null {
    return this.reloadNoticeText;
  }

  setReloadNotice(text: string | null): void {
    this.reloadNoticeText = text;
  }

  /** What every command owes the UI and the store, whoever issued it: a persistence pass and a re-render. */
  protected afterCommand(): void {
    // A dialogue container made after the open (a new one, an import, the agent's) starts the compiler's download at once.
    if (inkCompilerStatus() === 'idle') void requestInkCompilerFor(this.state);
    this.scheduleSave();
    this.bump();
  }

  private scheduleSave(): void {
    const atomic = this.persistence.atomicRestorePending();
    this.persistence.schedule();
    if (atomic) void this.persistence.settle().then(() => { if (!this.persistence.isStopped() && this.persistence.getStatus() === 'idle') this.findings.queueSave(); });
    else this.findings.queueSave();
  }

  /**
   * The body write: one `doc.write` through the bus, dispatched as the user. It is the autosave's writer and its
   * dispatch, and it throws on refusal so autosave keeps the body and reports the failure (editor-engine §9).
   */
  private readonly writeDocument = async (request: DocWriteParams): Promise<WriteDocumentResult> => {
    // The first stored change of a sitting opens its writing session, so the autosave's count has a session to land in.
    if (!this.sitting.isOpen()) this.sitting.beginSession();
    const before = getRevision(this.state, request.docId);
    const result = this.dispatch('doc.write', {
      docId: request.docId,
      body: request.body,
      ...(request.expectedRevision === undefined ? {} : { expectedRevision: request.expectedRevision }),
    });
    if (!result.ok) {
      if (result.error.code === 'revision-conflict') {
        const actual = result.error.details?.actualRevision ?? getRevision(this.state, request.docId);
        throw new RevisionConflictError(request.docId, request.expectedRevision ?? before, actual);
      }
      throw new Error(result.error.message);
    }
    const revision = getRevision(this.state, request.docId);
    // What this session stored, and the revision the store gave it. The editor reads it back to tell its own write from one
    // that moved the document underneath it (see `EditorPane`).
    this.written.set(request.docId, { body: request.body, revision });
    return { revision, changed: revision !== before };
  };

  /* ------------------------------------------------------------------ *
   * Documents in the editor
   * ------------------------------------------------------------------ */

  /**
   * The body this session last stored for a document, or `null` before its first write. The editor reads it back to tell
   * its own write from a change made underneath it.
   */
  lastWritten(docId: string): WrittenBody | null {
    return this.written.get(docId) ?? null;
  }

  /* ------------------------------------------------------------------ *
   * Storage and maintenance
   * ------------------------------------------------------------------ */

  /** The browser's answer about this project's storage, as the last request or check left it (ui-modules §5.3). */
  durability(): Durability {
    return this.durabilityState;
  }

  /** Records what the browser said. Called by the app once it has asked; the UI re-renders from it. */
  setDurability(next: Durability): void {
    this.durabilityState = next;
    this.bump();
  }

  /** Resolves when the open-time snapshot sweep has finished. */
  maintenance(): Promise<void> {
    return this.maintenanceRun;
  }

  /** Why the open-time sweep failed, or `null`. The project is open either way. */
  maintenanceError(): unknown {
    return this.maintenanceFailure;
  }

  /** The retention limits in force for this project (command-bus §5.1). */
  retentionLimits(): RetentionConfig {
    return this.retention;
  }

  /**
   * The trim the Data section offers: the same sweep as on open, run again now. Resolves with nothing: the caller reads
   * the new numbers from the store.
   */
  async trimSnapshots(): Promise<void> {
    await this.settle();
    await evictSnapshots(this.runtime, this.projectId, Date.now(), this.retention);
    this.bump();
  }

  private async sweepSnapshots(): Promise<void> {
    try {
      await evictSnapshots(this.runtime, this.projectId, Date.now(), this.retention);
      // The agent's run logs keep the checkpoints' clock: thirty days, fifty runs (agent-harness §5.1).
      if ((await readRuns(this.runtime, this.projectId)).length > 0) await pruneRuns(this.runtime, this.projectId);
    } catch (error) {
      this.maintenanceFailure = error;
      this.bump();
    }
  }

  harnessWorker(): HarnessWorkerHandle {
    if (this.persistence.isStopped()) throw new Error(t`The background preparation was cancelled.`);
    this.cpuWorker ??= createHarnessWorker();
    return this.cpuWorker;
  }

  /**
   * Replaces the held findings file with one a review or a discard produced. The file is the state's copy from then on, and
   * it is saved through the port like every other coherence change.
   */
  applyCoherenceFile(file: CoherenceFile): void {
    this.state.coherence = file;
    this.afterCommand();
  }

  /* ------------------------------------------------------------------ *
   * Persistence and save state
   * ------------------------------------------------------------------ */

  /** Whether every change has reached the store, is on its way, failed, or was refused for newer text in another tab. */
  saveState(): SaveState {
    return aggregateSaveState(this.saveSources());
  }

  failedSaveChannels(): readonly SaveChannelName[] {
    return this.saveSources().flatMap((source) => source.state === 'failed' && source.channel !== undefined ? [source.channel] : []);
  }

  /** The save channels beside the project and the documents: the findings, the tasks once loaded, and the app's own. */
  private channels(): readonly SaveChannel[] {
    return [this.findings.saves, ...(this.tasksHome_ === null ? [] : [this.tasksHome_.saveChannel]), ...this.appSaveChannels];
  }

  private saveSources(): readonly SaveSource[] {
    const status = this.persistence.getStatus();
    const documentConflict = [...this.state.documents.keys()].some((id) => this.autosave.status(id).revisionConflict);
    return [
      { state: status === 'idle' ? 'saved' : status === 'writing' ? 'saving' : status, channel: 'project' },
      { state: documentConflict ? 'failed' : this.autosave.dirtyDocIds().length > 0 ? 'saving' : 'saved', channel: 'documents' },
      ...this.channels().map(channelSource),
    ];
  }

  /** Every save this session queues, in the order they settle: the typing, the project, then every channel. */
  private saveSteps(): (() => Promise<unknown>)[] {
    return [() => this.autosave.flush(), () => this.persistence.settle(), ...this.channels().map((channel) => () => channel.settled())];
  }

  /** The runtime store this project lives in: the agent's run log is kept beside it (agent-harness §5.1). */
  runtimeStore(): RuntimeStore {
    return this.runtime;
  }

  /**
   * Resolves when the store holds every change made so far, the agent's included, and refuses when it cannot: the agent writes a step's
   * record only after this, so the record means the step is on disk. Lighter than `settle`, which also reads the project's pictures.
   */
  async saved(): Promise<void> {
    for (const step of this.saveSteps()) await step();
    const state = this.saveState();
    if (state === 'failed' || state === 'conflict') throw new Error('the project could not be saved');
  }

  /** Resolves when the store holds everything this session has done so far. */
  async settle(): Promise<void> {
    // The open loads a bundle's images before it settles, so the listing the exporter reads is taken after them.
    await this.pictures.refresh();
    await this.pictures.checkReferences();
    for (const step of this.saveSteps()) await step();
  }

  /**
   * Leaves the project: settles it, ends the writing session if words were written in it, and stops the autosave. Resolves
   * once the session line is in the store. A sitting that is lost to a closed tab is the tracker's documented loss
   * (sessions.ts), not a silent one: nothing is recorded for it, and nothing claims otherwise. The project's lease is given
   * back last, so another tab cannot open the project while this one is still writing to it.
   */
  close(): Promise<void> {
    return this.closeSafely();
  }

  closeSafely(): Promise<void> {
    return this.handle.closeSafely(() => this.settle(), async () => {
      let failure: { readonly error: unknown } | undefined;
      const attempt = async (work: () => unknown): Promise<void> => {
        try { await work(); } catch (error) { failure ??= { error }; }
      };
      try {
        // The signals are let go first, so a closed session neither writes the journal nor lists the project's images any more.
        for (const detach of this.detachSignals) detach();
        this.findings.cancel();
        this.cpuWorker?.dispose();
        this.cpuWorker = null;
        this.sourcePdfHost?.dispose();
        this.sourcePdfHost = null;
        this.harnessRuntime?.dispose();
        if (this.pendingTimer !== null) clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
        this.transcriptionReviews.cancel();
        this.coherenceReview.dismiss();
        this.coherenceReview.stop();
        await attempt(() => this.coherenceReview.settled());
        await attempt(() => this.harnessRuntime?.imageStager.releaseAll());
        for (const step of this.saveSteps()) await attempt(step);
        if (failure !== undefined) throw failure.error;
        this.pending.prune();
        if (this.sitting.isOpen() && (this.sitting.pending()?.docIds.length ?? 0) > 0) {
          await this.sitting.endSession();
        }
      } finally {
        try {
          for (const detach of this.detachSaveChannels) detach();
          this.detachTasks?.();
          this.detachTasks = null;
          this.autosave.dispose();
          this.listeners.clear();
          forgetTray(this.projectId);
        } finally {
          this.options.onClosed?.();
        }
      }
    });
  }
}
