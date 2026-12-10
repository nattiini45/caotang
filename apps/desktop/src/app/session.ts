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
import { type CoherenceFile, type DeterministicCheckId, type ScanData, type ToolResult } from '@caotang/coherence';
import {
  createActivityLog,
  err,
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
  type MacroDraft,
  type ProjectMacro,
  type RestorePlan,
  type Result,
  type UndoOutcome,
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
  readSessions,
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
  getRevision,
  isBodyType,
  resolveRetentionConfig,
  systemCommandClock,
  writeBodySnapshot,
  type Autosave,
  type RelinkPlan,
  type RetentionRoot,
  type RetryableAssetStaging,
  type SweepPreview,
  UndoRetentionLedger,
  type PermissionRule,
  type ProjectState,
  type RetentionConfig,
  type RuntimeStore,
  type SessionRecord,
  type SkillStaging,
  type SessionTracker,
  type SourceStaging,
  type StagedSourceExtraction,
  type WriteDocumentResult,
} from '@caotang/store';
import { newId } from '@caotang/ids';
import type { EmitFailure, ExportJob, ExportPreview, ExportPreviewRequest, ExportProof } from '@caotang/exporter';
import { shotCommandPort } from '@caotang/storyboard';
import { checkMacro, createHookRunner, macroPin, dialogueFactsOf, hookMessages, type GoalOptions, type Harness, type HarnessOptions, type McpReadHook, type ModelHook, type PictureOutbox, type SourcedRule, type TranscriptionGenerationInput } from '@caotang/harness';
import type { McpClient, UntrustedResource } from '@caotang/mcp-client';
import type { SkillFile, SkillState } from '@caotang/skills';
import { carriedNotices, readCarriedState, type CarriedNoticeView } from './carried-extensions.js';
import type { StoredExtension } from './extensions-commands.js';

import type { ElicitationStore } from './elicitation.js';
import { resizePictureInBrowser } from './picture-transcoder.js';
import type * as RecoveryModule from './run-recovery.js';
import { runRecoveryUrl } from './run-recovery-url.js';
import { withAccess, type AgentAccess } from './agent-rules-model.js';
import type { runPictureTranscription } from '../media/picture-transcription.js';
import type { ReviewProviders } from './coherence-review.js';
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
import { ProjectAssets, coverFileHeld } from './project-assets.js';
import type { SourcePdfHost } from '../source-pdf/host.js';
import { browserPictureDecoder } from './picture-decoder.js';
import { MacroReviews } from './macro-reviews.js';
import { ScopedRules } from './scoped-rules.js';
import { SkillReviews } from './skill-reviews.js';
import { skillsView, type SkillsView } from './skills-model.js';
import type { DirectoryHandleLike } from './fs-access.js';
import type { TasksHome } from './tasks-io.js';
import { Persistence } from './persistence.js';
import type { Shadow } from './persistence-plan.js';
import { dropHistoryOf } from './history-store.js';
import { PendingJournal, type PendingFailure } from './pending-journal.js';
import { browserStorage } from './unsent-copy.js';
import type { TabStop } from './tab-stop.js';
import { i18n } from '@lingui/core';

import { hallNameOf } from './hall-model.js';
import { aggregateSaveState, channelSource, type SaveChannel, type SaveChannelName, type SaveSource, type SaveState } from './save-channel.js';
import { retryingImport } from './retrying-import.js';
import { SessionFindings, type CoherencePort, type CoherenceStatus, type ScanOptions } from './session-coherence.js';
import { SessionExports } from './session-exports.js';
import { SessionPictures } from './session-pictures.js';
import { SessionUndo, type RestoreResult, type SessionUndoOutcome } from './session-undo.js';

export type { SaveState } from './save-channel.js';
export { CoherenceFolderError, type CoherencePort, type CoherenceStatus, type ScanOptions } from './session-coherence.js';
export type { RestoreResult, SessionUndoOutcome } from './session-undo.js';

/** A dispatch that returned an error: the command, who issued it, and the error's code. */
export interface RejectedDispatch {
  readonly command: CommandName;
  readonly issuedBy: 'user' | 'agent';
  readonly code: CommandError['code'];
}

/** The body this session last stored for a document, and the revision the store gave that write. */
export interface WrittenBody {
  readonly body: string;
  readonly revision: number;
}

/**
 * What the browser says about this project's storage (ui-modules §5.3). `persisted` is `null` until the browser has
 * answered, and the two estimates are `null` where the browser does not give them. Mirrored here for the UI; the
 * browser's own API is authoritative.
 */
export interface Durability {
  readonly persisted: boolean | null;
  readonly usage: number | null;
  readonly quota: number | null;
}

/**
 * The copy of a project folder that this session last loaded from the folder or saved to it, with the folder it was in: the folder's
 * `caotang.json` text, the body nodes it named, and the digest of every document and codex file it held then, with the title each of those
 * files had. A copy is a baseline for that folder only: a save into any other folder has none to compare with (lifecycle `saveFolder`).
 */
export interface FolderBaseline {
  readonly folder: DirectoryHandleLike;
  readonly manifestText: string;
  readonly documentIds: readonly string[];
  /** The digest of each document and codex file, by path, as the folder held it when this copy was taken (folder-digests.ts). */
  readonly digests: ReadonlyMap<string, string>;
  /** The title each of those files had, by the id its name carries, so a change to a file this copy no longer holds is still named. */
  readonly titles: ReadonlyMap<string, string>;
}

export interface SessionOptions {
  readonly sessionLog?: {
    read(): Promise<SessionRecord[]>;
    append(record: SessionRecord): Promise<void>;
  };
  readonly saveChannels?: readonly SaveChannel[];
  readonly store: RuntimeStore;
  readonly projectId: string;
  readonly state: ProjectState;
  /** What the store is known to hold for this project. `null` means "nothing yet": the first pass writes everything. */
  readonly shadow: Shadow | null;
  /** The autosave debounce, from the writer's settings (ui-modules §5.1). Defaults to the spec's 800 ms. */
  readonly debounceMs?: number;
  /** The snapshot retention limits (command-bus §5.1). Defaults to 100 checkpoints kept for 30 days. */
  readonly retention?: RetentionConfig;
  /** Runs once, when the session has closed. The lifecycle gives the project's lease back here (project-lease.ts). */
  readonly onClosed?: () => void;
  /** The project's asset store, when the page already holds one for this project (lifecycle.ts). A new one is made otherwise. */
  readonly assets?: ProjectAssets;
  /** The app's MCP client (extensibility §3). With it, `tool.search` searches its servers and `mcp.invoke` reaches a loaded tool. */
  readonly mcp?: { readonly client: McpClient };
  /** The skills of the writer's enabled extensions, as harness states (extensions.md §5). Read at each turn; absent, no extension skill is offered. */
  readonly extensionStates?: () => readonly SkillState[];
  /** The installed extensions, for the carried notices of extensions.md §7. Read at each call; absent, every carried bundle is unreviewed. */
  readonly installedExtensions?: () => readonly StoredExtension[];
  /** The app's elicitation store: a server's mid-call question surfaces here as a card, and the writer's answer goes back. */
  readonly elicitation?: ElicitationStore;
  readonly mcpHooks?: (projectId: string) => readonly McpReadHook[];
  readonly modelHooks?: (projectId: string) => readonly ModelHook[];
  /** The asset ids under the project's `assets/` folder, read at each call for the image check (storyboard.md §4). Absent, none are present. */
  readonly presentAssets?: () => ReadonlySet<string>;
  /** What the agent's coherence tools read from the app (`SessionCoherence`). Absent, every check runs and no review is wired. */
  readonly coherence?: SessionCoherence;
  /** The writer's reviews of this project's skills (skill-reviews.ts). Absent, no skill is reviewed, so the agent is told of none. */
  readonly skillReviews?: SkillReviews;
  readonly scopedRules?: ScopedRules;
  /** The writer's reviews of this project's macros (macro-reviews.ts). Absent, no macro is reviewed, so the agent is offered none. */
  readonly macroReviews?: MacroReviews;
  /** The writer's own agent rules, read at each call (Settings › Agent). Absent, the app has none. The project's rules are the project's own. */
  readonly appRules?: () => readonly PermissionRule[];
  /** A host-specific harness surface (the no-project home session). Ordinary projects leave this out. */
  readonly agentHarness?: {
    readonly additionalEntries?: HarnessOptions['additionalEntries'];
    readonly onlyTools?: HarnessOptions['onlyTools'];
    readonly asyncPorts?: HarnessOptions['asyncPorts'];
  };
}

/**
 * What the app tells a session's coherence tools, read at each call: the deterministic checks the writer has on (Settings ›
 * Coherence), and the providers a review's model comes from (no model when none is active).
 */
export interface SessionCoherence {
  readonly checks: () => readonly DeterministicCheckId[];
  /** The providers the review's model follows, read at each call; `activeCoherenceModel` turns them into the model once the harness is loaded. */
  readonly providers: ReviewProviders;
}

/** A user command with a fresh id, issued now. */
function userCommand<N extends CommandName>(name: N, params: CommandParams[N]): Command<CommandParams[N]> {
  return { id: newId('cmd'), name, params, issuedBy: 'user', createdAt: Date.now() };
}

let recoveryFailures = 0;

/** The run-recovery download; a retry after a failure asks for a fresh URL, so a cached failed response is not served again. */
function importRunRecovery(): Promise<typeof RecoveryModule> {
  if (recoveryFailures === 0 || runRecoveryUrl === undefined) return import('./run-recovery.js');
  const url = new URL(runRecoveryUrl, import.meta.url);
  url.searchParams.set('retry', String(recoveryFailures));
  return import(/* @vite-ignore */ url.href) as Promise<typeof RecoveryModule>;
}

export class ProjectSession {
  private readonly options: SessionOptions;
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
  private readonly assetStaging: RetryableAssetStaging = createAssetStaging();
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
  private readonly undoRetention = new UndoRetentionLedger();
  private readonly pictures: SessionPictures;
  private readonly exporter: SessionExports;
  private readonly findings: SessionFindings;
  private readonly history: SessionUndo;
  /** The skill folders the writer has chosen and the next `skill.import` will take: held in memory, and single-use. */
  private readonly skillStaging: SkillStaging = createSkillStaging();
  /** The PDF bytes and projections the writer chose and the next source import takes: held in memory, retryable after a failed write and scoped to this project. */
  private readonly sourceStaging: SourceStaging;
  private sourcePdfHost: SourcePdfHost | null = null;
  /** The writer's reviews of this project's skills. A skill the writer has not read is not offered to the agent (extensibility.md §10). */
  readonly skillReviews: SkillReviews;
  readonly scopedRules: ScopedRules;
  /** The writer's reviews of this project's macros. A macro whose bytes the writer has not approved is not offered to the agent (extensibility.md §10). */
  readonly macroReviews: MacroReviews;
  /** The mention cache the codex panel's appearance view reads (codex-panels §1). */
  readonly mentions = new CodexMentions();
  private readonly registry: CommandRegistry;
  /** The app's elicitation store, exposed for the panel's input card. */
  readonly elicitation?: ElicitationStore;
  private readonly runtime: RuntimeStore;
  private readonly bus: BusContext;
  private readonly listeners = new Set<() => void>();
  private readonly written = new Map<string, WrittenBody>();
  /** The writing session: opened by the first write of a sitting, ended by `close` (sessions.ts). */
  private readonly sitting: SessionTracker;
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
  private tasksHome_: TasksHome | null = null;
  private detachTasks: (() => void) | null = null;
  private readonly appSaveChannels: readonly SaveChannel[];
  private readonly detachSaveChannels: (() => void)[];
  /** Lets go of the lifecycle signals the pending journal and the findings file are written on, and of the tab's focus signals (see the constructor). */
  private readonly detachSignals: (() => void)[];
  /** The run-recovery helper (run-recovery.ts), a separate download made on the first run restore or baseline. */
  private readonly recovery = retryingImport(() =>
    importRunRecovery()
      .then(({ RunRecovery }) => new RunRecovery(this, this.persistence, this.undoRetention, (id) => { this.history.undoNow(id); }, this.registry))
      .catch((error: unknown) => {
        recoveryFailures += 1;
        throw error;
      }),
  );
  /** What the open folder's copy said when this session last loaded it or saved to it, and the folder it was in (`setFolderBaseline`). */
  private folderCopy: FolderBaseline | null = null;
  /** How many writes this session has outstanding into its folder copy, and what to resolve when the last of them ends. */
  private folderWrites = 0;
  private readonly folderWriteEnds = new Set<() => void>();
  /** The project this one is a separate copy of, when an import or folder open made it with a fresh id (`setCopiedFrom`). */
  private copiedFromId: string | null = null;

  private readonly appRules: () => readonly PermissionRule[];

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
    });
    this.detachSaveChannels = [this.findings.saves, ...this.appSaveChannels].map((channel) => channel.subscribe(() => this.bump()));
    void this.refreshAssetRecords();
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
  private loadedHarness(): HarnessRuntime {
    if (this.harnessRuntime === null) throw new Error('The agent harness is not loaded yet: await session.harnessReady() first.');
    return this.harnessRuntime;
  }

  get harness(): Harness {
    return this.loadedHarness().harness;
  }

  /** The transient hand-off between the picture view host and this project's agent session; available once `harnessReady` has resolved. */
  get pictureOutbox(): PictureOutbox {
    return this.loadedHarness().pictureOutbox;
  }

  /** Runs the approved transcription reads against this project's stored bytes; the loop supplies its budgeted model calls. */
  async transcribePictures(input: TranscriptionGenerationInput): ReturnType<typeof runPictureTranscription> {
    const { runPictureTranscription: run } = await import('../media/picture-transcription.js');
    return run({
      ...input,
      state: this.state,
      assets: this.assets,
      ...(typeof createImageBitmap === 'function' ? { resize: resizePictureInBrowser } : {}),
    });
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
  private async dispatchAsync<N extends CommandName>(
    name: N,
    params: CommandParams[N],
    options: { readonly refreshAssets?: boolean; readonly quiet?: (error: CommandError) => boolean } = {},
  ): Promise<Result<ExecutionOutcome, CommandError>> {
    const result = await executeAsync(userCommand(name, params), this.bus, this.registry);
    if (!result.ok && options.quiet?.(result.error) !== true) this.reject(name, 'user', result.error.code);
    if (options.refreshAssets === true) await this.refreshAssetRecords();
    this.afterCommand();
    return result;
  }

  private reject(command: CommandName, issuedBy: 'user' | 'agent', code: CommandError['code']): void {
    this.rejections.push({ command, issuedBy, code });
  }

  /** Writes source shelf annotations through the command bus. Their apply is asynchronous because it validates the shelf before writing it. */
  annotateSource(params: CommandParams['source.annotate']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.annotate', params);
  }

  /** Re-extracts one source's reading projection through the command bus (§5.4). */
  retextSource(params: CommandParams['source.retext']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.retext', params);
  }

  /** Re-points one source annotation's anchor at a passage of the current projection through the command bus (§5.5). */
  reanchorSource(params: CommandParams['source.reanchor']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.reanchor', params);
  }

  /** Renames one source through the command bus. */
  renameSource(params: CommandParams['source.rename']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.rename', params);
  }

  /** Writes one source's editable metadata through the command bus. */
  setSourceMeta(params: CommandParams['source.setMeta']): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('source.setMeta', params);
  }

  saveHookWarnings(): readonly string[] {
    return hookMessages(createHookRunner(() => this.state.manifest.agent?.hooks, { state: this.state }).run({
      event: 'project.save', issuedBy: 'user', tool: '', params: {}, affected: this.state.manifest.tree.filter((node) => node.type === 'document').map((node) => node.id),
    }));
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
  private afterCommand(): void {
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
   * Writing sessions (sessions.jsonl)
   * ------------------------------------------------------------------ */

  /** Words written so far in the open sitting, net per document (sessions.ts). Zero when no sitting is open. */
  sittingWords(): number {
    return this.sitting.pending()?.wordsWritten ?? 0;
  }

  /** Whether a writing session is open right now. */
  sittingOpen(): boolean {
    return this.sitting.isOpen();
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

  /* ------------------------------------------------------------------ *
   * Imports: covers, sources and pictures, staged and named by their command
   * ------------------------------------------------------------------ */

  /**
   * Imports an image as the project's cover (`project.importAsset`, the one asynchronous command). The bytes are staged and
   * the command names them, so an image is never a param: a param is JSON and would be copied into the undo group. A
   * refusal is kept for the status line, as every dispatch's is, and a success changes the cover in one undo group.
   */
  importCover(bytes: Uint8Array): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('project.importAsset', { stagingId: this.assetStaging.stage(bytes), target: 'cover' }, { refreshAssets: true });
  }

  /**
   * Extracts one chosen PDF in the source worker and stages its bytes and projection for a later `source.import`. The token is
   * scoped to this project and never becomes a command param; the UI owns retry and discard because a failed write leaves it usable.
   */
  async stageSourcePdf(bytes: Uint8Array, signal?: AbortSignal): Promise<string> {
    return (await this.stageSourcePdfWithExtraction(bytes, signal)).stagingId;
  }

  /** `stageSourcePdf` that also hands the extraction back, for the re-extraction plan the inspector confirms before dispatching (§5.4). */
  async stageSourcePdfWithExtraction(bytes: Uint8Array, signal?: AbortSignal): Promise<{ readonly stagingId: string; readonly extraction: StagedSourceExtraction }> {
    if (this.sourcePdfHost === null) {
      const module = await import('../source-pdf/host.js');
      this.sourcePdfHost ??= new module.SourcePdfHost();
    }
    const extraction = await this.sourcePdfHost.extract(bytes, signal);
    return { stagingId: this.sourceStaging.stage({ bytes, extraction }), extraction };
  }

  /** Lets go of staged source PDFs: the writer cancelled, or the import was refused for good. Safe for an id already imported. */
  discardStagedSources(ids: readonly string[]): void {
    this.sourceStaging.discard(ids);
  }

  /**
   * Imports staged source PDFs through the command bus. One file is one `source.import`; several are the batch's all-or-nothing
   * undo group. A refusal is kept for the status line, as every dispatch's is, and a failed write leaves its token retryable.
   */
  importStagedSources(items: readonly { readonly stagingId: string; readonly fileName: string; readonly via?: 'file' | 'drop' | 'import' }[]): Promise<Result<ExecutionOutcome, CommandError>> {
    const first = items[0];
    if (first === undefined) throw new Error('at least one staged source is required');
    const item = ({ stagingId, fileName, via }: (typeof items)[number]) => ({ stagingId, fileName, ...(via === undefined ? {} : { via }) });
    return items.length === 1
      ? this.dispatchAsync('source.import', item(first))
      : this.dispatchAsync('source.importBatch', { items: items.map(item) });
  }

  /**
   * Imports an image as a shot's picture (`shot.importImage`, storyboard.md §3.1): the bytes are staged, the command names them
   * and the shot, and the file and the shot's `image` are one undo group.
   */
  importShotImage(nodeId: string, bytes: Uint8Array): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('shot.importImage', { nodeId, stagingId: this.assetStaging.stage(bytes) }, { refreshAssets: true });
  }

  /**
   * Imports several pictures, each as its own shot's image (`shot.importImages`, storyboard.md §6): the bytes are staged, one command
   * names them and the shots, and the files and every shot's `image` are one undo group. A refusal writes no file.
   */
  importShotImages(items: readonly { readonly nodeId: string; readonly bytes: Uint8Array }[]): Promise<Result<ExecutionOutcome, CommandError>> {
    const staged = items.map(({ nodeId, bytes }) => ({ nodeId, stagingId: this.assetStaging.stage(bytes) }));
    return this.dispatchAsync('shot.importImages', { items: staged }, { refreshAssets: true });
  }

  /** Holds the bytes of a picture the writer chose until an `asset.importBatch` names them (pictures.md §6.4.2). Never a command param. */
  stagePicture(bytes: Uint8Array): string {
    return this.assetStaging.stage(bytes);
  }

  /** Lets go of staged pictures: the writer cancelled, or the import was refused for good. Safe for an id already imported. */
  discardStagedPictures(ids: readonly string[]): void {
    this.assetStaging.discard(ids);
  }

  /** The large-photo answer the writer gave while this project is open, or `undefined` before they were asked (pictures.md §6.4). */
  largePhotoChoice(): CommandParams['asset.importBatch']['largePhotos'] {
    return this.pictures.largePhotos;
  }

  /**
   * Imports staged pictures as one `asset.importBatch`, one undo group (pictures.md §2.4). The large-photo question is the host's,
   * asked before the command when the batch holds a large photo; without an answer the command keeps originals. The answer is
   * remembered while the project is open (pictures.md §6.4 step 3), so a later batch without `largePhotos` reuses it and the question
   * is not asked again. The refusal that asks it is not kept as a refusal.
   */
  importPictures(
    items: CommandParams['asset.importBatch']['items'],
    chosen?: CommandParams['asset.importBatch']['largePhotos'],
  ): Promise<Result<ExecutionOutcome, CommandError>> {
    if (chosen !== undefined) this.pictures.largePhotos = chosen;
    const largePhotos = this.pictures.largePhotos;
    return this.dispatchAsync('asset.importBatch', { items: [...items], ...(largePhotos === undefined ? {} : { largePhotos }) }, {
      refreshAssets: true,
      quiet: (error) => (error.details as { largePhotoPrompt?: unknown } | undefined)?.largePhotoPrompt === true,
    });
  }

  /**
   * Commits an import preview (`binder.importTree`, import-preview.md §5): the whole proposed tree, its notes, the terms and codex rows
   * it adds, and its pictures, as one command and so one undo step. The pictures' bytes are staged here and the command names them by
   * `ref`, as the shot imports do; a refusal writes nothing and is kept for the status line.
   */
  importTree(
    params: Omit<CommandParams['binder.importTree'], 'pictures'>,
    pictures: readonly { readonly ref: string; readonly bytes: Uint8Array; readonly alt?: string; readonly caption?: string }[] = [],
  ): Promise<Result<ExecutionOutcome, CommandError>> {
    const staged = pictures.map(({ ref, bytes, alt, caption }) => ({
      ref,
      stagingId: this.assetStaging.stage(bytes),
      ...(alt === undefined ? {} : { alt }),
      ...(caption === undefined ? {} : { caption }),
    }));
    return this.dispatchAsync('binder.importTree', { ...params, ...(staged.length === 0 ? {} : { pictures: staged }) }, { refreshAssets: pictures.length > 0 });
  }

  /* ------------------------------------------------------------------ *
   * Skills (extensibility.md §10): the writer's own instructions for the agent
   * ------------------------------------------------------------------ */

  /** The project's skills as the Skills panel lists them, with where each stands with the writer's review. */
  skills(): SkillsView {
    return skillsView(this.state, (name) => this.skillReviews.pinOf(name));
  }

  /**
   * The carried extensions the writer has not reviewed, for the project window's banner (extensions.md §7). Computed at each call
   * from the state's bytes: nothing is cached, and a folder that does not read as a bundle is not here — it is not an extension.
   */
  carriedNotices(): readonly CarriedNoticeView[] {
    return carriedNotices(readCarriedState(this.state.carriedExtensions), this.options.installedExtensions?.() ?? []);
  }

  /** One carried extension's files as the install command takes them, inner path to bytes; undefined when the project carries none by that name. */
  carriedFiles(name: string): ReadonlyMap<string, Uint8Array> | undefined {
    const files = this.state.carriedExtensions.get(name);
    if (files === undefined) return undefined;
    return new Map(files.map((file) => [file.path, file.bytes]));
  }

  commandClient(): McpClient | undefined {
    return this.options.mcp?.client;
  }

  /**
   * Reads one resource the writer picked in the composer (`mcp.readResource`, extensibility.md §6). The read is a bus command
   * so the activity log carries it with its MCP badge; the command is `agentRisk: 'never'`, and the harness's injected registration
   * is the one that checks the live catalog before it reaches the server.
   */
  async readMcpResource(serverKey: string, uri: string, viaTemplate?: string): Promise<Result<UntrustedResource, CommandError>> {
    await this.harnessReady();
    const params = { serverKey, uri, pickedBy: 'writer' as const, ...(viaTemplate === undefined ? {} : { viaTemplate }) };
    const outcome = await executeAsync(userCommand('mcp.readResource', params), this.bus, this.harness.registry);
    if (!outcome.ok) {
      this.reject('mcp.readResource', 'user', outcome.error.code);
      return outcome;
    }
    return { ok: true, value: outcome.value.result as UntrustedResource };
  }

  goalChecks(): GoalOptions['checks'] {
    const coherence = this.options.coherence;
    return {
      ...(coherence === undefined ? {} : { get enabled() { return coherence.checks(); } }),
      dialogue: dialogueFactsOf,
    };
  }

  /** Takes one skill folder into the project (`skill.import`): the files are staged, and the command names them. */
  importSkill(folder: string, files: readonly SkillFile[]): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('skill.import', { stagingId: this.skillStaging.stage({ folder, files }) });
  }

  /** Writes one text file of a skill (`skill.write`). A skill changed this way is unreviewed until the writer approves it again. */
  writeSkillFile(name: string, path: string, text: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('skill.write', { name, path, text });
  }

  deleteSkill(name: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('skill.delete', { name });
  }

  setSkillEnabled(name: string, enabled: boolean): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('skill.setEnabled', { name, enabled });
  }

  /**
   * Records that the writer read the skill as it is now and approved it. The approval is of these bytes: any change to any file of the
   * skill makes it unreviewed again. Resolves with false when there is no such skill.
   */
  async approveSkill(name: string): Promise<boolean> {
    const row = this.skills().rows.find((candidate) => candidate.name === name);
    if (row === undefined) return false;
    await this.skillReviews.approve(name, row.skill.pin);
    this.bump();
    return true;
  }

  /* ------------------------------------------------------------------ *
   * The writer's macros (extensibility.md §10): plan templates in the manifest
   * ------------------------------------------------------------------ */

  /** The project's macros, in the order it holds them. */
  macros(): readonly ProjectMacro[] {
    return this.state.manifest.macros ?? [];
  }

  /**
   * Saves a macro (`macro.save`): a new one, or the one at `draft.id`. The harness's `checkMacro` runs first, which the bus cannot (it cannot
   * see the tools), so a macro that names a tool this build lacks, or puts a param in a field it cannot fill, is refused here with the reason.
   */
  saveMacro(draft: MacroDraft): Result<ExecutionOutcome, CommandError> {
    const checked = checkMacro({ ...draft, id: draft.id ?? 'm_0000000000' });
    if (!checked.ok) return err(checked.error);
    const result = this.dispatch('macro.save', { macro: draft });
    // Saving is this writer's own act: the macro as it landed is reviewed by the saving, so the writer's own macros never
    // ask to be read again. A macro that arrived in a shared project is never saved this way until the writer edits it —
    // and editing it is reading it closely enough that the same holds (extensibility.md §10).
    if (result.ok) {
      const stored = this.state.manifest.macros?.find((macro) => macro.slug === draft.slug);
      if (stored !== undefined) void this.macroReviews.approve(stored.slug, macroPin(stored));
    }
    return result;
  }

  deleteMacro(macroId: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('macro.delete', { macroId });
  }

  /**
   * Whether the agent may be told of this macro: the writer's review is of exactly the bytes the project holds now. Read at
   * each listing, so a macro edited outside Caotang is unreviewed again the moment the file is read back.
   */
  macroTrusted(macro: ProjectMacro): boolean {
    return this.macroReviews.pinOf(macro.slug) === macroPin(macro);
  }

  /**
   * Approves exactly the macro the writer read: `pin` is the pin of the bytes the review screen showed. A macro that changed since —
   * a sync, a hand-edited file — does not match, and the approval is refused rather than trusting steps the writer never inspected.
   * Resolves with false when there is no such macro.
   */
  async approveMacro(slug: string, pin: string): Promise<boolean> {
    const macro = this.macros().find((candidate) => candidate.slug === slug);
    if (macro === undefined || macroPin(macro) !== pin) return false;
    await this.macroReviews.approve(slug, pin);
    this.bump();
    return true;
  }

  /* ------------------------------------------------------------------ *
   * The agent's files (context-assembly.md §2, layer LI): CAOTANG.md and the memory notes
   * ------------------------------------------------------------------ */

  /** Replaces CAOTANG.md (`project.setInstructions`). `expectedDigest` is the digest of the text the panel showed, so a change made since is a conflict. */
  setInstructions(text: string, expectedDigest?: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('project.setInstructions', { text, ...(expectedDigest === undefined ? {} : { expectedDigest }) });
  }

  /** Saves one memory note (`memory.write`): a new one, or the one at `slug` with `expectedDigest` the digest of the body the panel showed. */
  writeMemoryNote(note: { slug: string; type: 'style' | 'preference' | 'process' | 'reference'; title: string; body: string }, expectedDigest?: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('memory.write', { ...note, ...(expectedDigest === undefined ? {} : { expectedDigest }) });
  }

  /** Forgets one memory note (`memory.forget`). The writer's alone: the panel asks first, and one undo brings the note back. */
  forgetMemoryNote(slug: string): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('memory.forget', { slug });
  }

  /* ------------------------------------------------------------------ *
   * Picture storage: the sweep, the re-link and the working copies (pictures.md §6.3, §6.4 step 3, §6.6.1; session-pictures.ts)
   * ------------------------------------------------------------------ */

  /** Registers a root of the sweep's inventory that something outside the session holds (an agent card's drafts). Returns the way to let go of it. */
  addRetentionRoot(root: RetentionRoot): () => void {
    return this.pictures.addRetentionRoot(root);
  }

  previewPictureSweep(): Promise<SweepPreview> {
    return this.pictures.previewSweep();
  }

  planPictureRelink(): Promise<RelinkPlan> {
    return this.pictures.planRelink();
  }

  /** Runs `asset.sweep`: writer-confirmed, not undoable, and never the agent's. The result names what was removed and what remains. */
  sweepPictures(): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('asset.sweep', {}, { refreshAssets: true });
  }

  /** Runs `asset.relink` over the pairs the writer was shown, in one batch and one undo group. */
  relinkPictures(pairs: readonly CommandParams['asset.relink']['pairs'][number][]): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.dispatchAsync('asset.relink', { pairs: pairs.map((pair) => ({ ...pair })) }, { refreshAssets: true });
  }

  /**
   * Runs `asset.storeWorkingCopies` over the chosen pictures: one batch, one undo group, the originals kept for the undo.
   *
   * The batch rewrites every inline reference to a replaced picture in the stored bodies, and a mounted editor drops its own copy of a
   * body the store rewrote. So the typing the editors hold is saved first, and when any of it could not be saved (a revision conflict,
   * a failed write) nothing is stored and no reference is rewritten: the rewrite would land on the stored text and the unsaved typing
   * would be lost without a word.
   */
  async storeWorkingCopies(assetIds: readonly string[]): Promise<Result<ExecutionOutcome, CommandError>> {
    await this.autosave.flush();
    if (this.autosave.dirtyDocIds().length > 0) {
      const error: CommandError = {
        code: 'revision-conflict',
        message: t`Some of your typing could not be saved yet, so no working copy was stored and nothing was changed. Try again once it is saved.`,
        target: 'assetIds',
      };
      this.reject('asset.storeWorkingCopies', 'user', error.code);
      return { ok: false, error };
    }
    return this.dispatchAsync('asset.storeWorkingCopies', { assetIds: [...assetIds] }, { refreshAssets: true });
  }

  /** Lists the project's stored images again, for the exporter (`SessionPictures.refresh`). */
  refreshAssetRecords(): Promise<void> {
    return this.pictures.refresh();
  }

  /** The version of the project's images: it moves when they have been listed again (`SessionPictures.version`, media/hooks.ts). */
  assetsVersion(): number {
    return this.pictures.version();
  }

  /** The image references the open dropped because `assets/` does not hold their files, one line each (storyboard.md §2.2). */
  imageNotices(): readonly string[] {
    return this.pictures.notices();
  }

  /** The open's image check and picture-registry backfill (`SessionPictures.checkReferences`). */
  checkImageReferences(): Promise<void> {
    return this.pictures.checkReferences();
  }

  /* ------------------------------------------------------------------ *
   * Exports (exporter.md §4; session-exports.ts)
   * ------------------------------------------------------------------ */

  /** Resolves when the exporter has listed `exports/`, and the project's images are listed again. A compile waits for it. */
  exportsReady(): Promise<void> {
    return this.exporter.ready();
  }

  /** The Draft of a compile (exporter.md §4): what the same request would write and leave out. A read; no command runs. */
  previewExport(request: ExportPreviewRequest): ExportPreview {
    return this.exporter.preview(request);
  }

  /** The Proof of a compile (exporter.md §4): the text file the same request would write. A read; no command runs. */
  proofExport(request: ExportPreviewRequest): Promise<ExportProof> {
    return this.exporter.proof(request);
  }

  /** Resolves when every queued export write has settled, so the bytes of a finished compile are in the store. */
  exportsIdle(): Promise<void> {
    return this.exporter.idle();
  }

  exportJobSettled(id: string): Promise<ExportJob> {
    return this.exporter.jobSettled(id);
  }

  /** The export jobs that failed, oldest first. An export that wrote nothing has its reason here. */
  exportFailures(): readonly EmitFailure[] {
    return this.exporter.failures();
  }

  /** The bytes of an artifact this session wrote at `path`, for a download. */
  readExport(path: string): Promise<Uint8Array | null> {
    return this.exports.read(path);
  }

  /** Whether the file the project's cover names is held, in the project folder or in this page's memory. */
  coverFileHeld(): Promise<boolean> {
    return coverFileHeld(this.assets, this.state.manifest.project.coverAssetId);
  }

  /** Whether the project's images are written into a project folder, or are held in this page only. */
  assetsInFolder(): boolean {
    return this.assets.hasFolder();
  }

  /** Whether an export is also written into the project folder, which is the case once a folder is attached. */
  exportsToFolder(): boolean {
    return this.exports.hasFolder();
  }

  /**
   * Mirror this project's exports into `root` from now on. Rejects, and changes nothing, when the folder's compile log
   * cannot be read as one, or when the folder already holds a different file under the name of an export this session
   * made before the folder was known (see `ExportStore.attach`). The exporter is made again afterwards, so its listing of
   * `exports/` includes the folder's files and a new export cannot take a name one of them holds. A load of the exporter
   * that failed is not a refusal: the folder stays attached, and the next compile asks for the exporter again.
   */
  async attachFolder(root: DirectoryHandleLike): Promise<void> {
    // The folder's pictures are listed before anything can refuse the attach, so a refused folder's pictures are still present.
    await this.assets.listFolder(root);
    // Each store refuses before it writes, and the images are checked first, so a folder refused for its compile log keeps no image.
    await this.assets.checkAttach(root);
    await this.exports.attach(root);
    await this.assets.attach(root);
    await this.exporter.remake();
    await this.refreshAssetRecords();
    await this.exporter.listed();
    this.bump();
    // A check that waited for a folder's list (the project had no browser copy) runs now that the list is in.
    await this.checkImageReferences();
  }

  /**
   * Records that the writer has a copy of the project as it stands: a bundle was just made, or the project was just opened.
   * `changedSinceExport` is measured from here.
   */
  markExported(): void {
    this.exporter.mark();
  }

  /** Whether the project has changed since `markExported` last ran; `false` before the first mark (`SessionExports.changedSinceMark`). */
  changedSinceExport(): boolean {
    return this.exporter.changedSinceMark();
  }

  /* ------------------------------------------------------------------ *
   * Undo (session-undo.ts)
   * ------------------------------------------------------------------ */

  /** The most recent undo group, phrased for the Undo button; `null` when there is nothing to undo. */
  undoLabel(): string | null {
    return this.history.label();
  }

  /** The group `undoLast` takes back, and the only one the activity panel offers an Undo for; `null` when there is none. */
  newestUndoGroupId(): string | null {
    return this.history.newestGroupId();
  }

  /** Undo the most recent group, once pending typing is saved as a group of its own. */
  undoLast(): Promise<SessionUndoOutcome> {
    return this.history.undoLast();
  }

  /** Undo one group, but only the newest one: the Activity panel's Undo. */
  undoGroup(id: string): Promise<SessionUndoOutcome> {
    return this.history.undoGroup(id);
  }

  /** "Restore to before this turn": every group from `id` on is taken back, newest first, or `id` from one step on with `step`. */
  restoreBefore(id: string, step?: () => Result<UndoOutcome, CommandError>): Promise<RestoreResult> {
    return this.history.restoreBefore(id, step);
  }

  /** Whether the checkpoint `id` (from the step `fromCallId` on) can be taken back without the changes made after it. */
  restorePlanFor(id: string, fromCallId?: string): Promise<RestorePlan> {
    return this.history.restorePlanFor(id, fromCallId);
  }

  /** "Restore only this (keep your later edits)": the checkpoint `id`, or its steps from `fromCallId` on, and nothing after it. */
  restoreExact(id: string, fromCallId?: string): Promise<RestoreResult & { readonly kept: number }> {
    return this.history.restoreExact(id, fromCallId);
  }

  /** The changes a restore to before `id` would also take back: each later group, oldest first, in the words the log gives it. */
  laterChangesAfter(id: string): readonly string[] {
    return this.history.laterChangesAfter(id);
  }

  /* ------------------------------------------------------------------ *
   * Agent rules (agent-harness §4, Rules)
   * ------------------------------------------------------------------ */

  /** The rules this project's file carries. */
  agentRules(): readonly PermissionRule[] {
    return this.state.manifest.agent?.rules ?? [];
  }

  /** Every rule the agent is held to now, each with where it came from: the project's file, then the app's settings. */
  rulesNow(): readonly SourcedRule[] {
    return [
      ...this.agentRules().map((rule): SourcedRule => ({ ...rule, source: 'project' })),
      ...this.appRules().map((rule): SourcedRule => ({ ...rule, source: 'app' })),
      // The folder-scoped allows of this project, kept in the app's storage keyed by it and never in the project itself (#520).
      ...this.scopedRules.list().map((rule): SourcedRule => ({ ...rule, source: 'app' })),
    ];
  }

  /**
   * Replaces the project's rules. Not a bus command: nothing the agent can reach writes a rule, and the writer undoes a rule by
   * changing it back. The change is saved with the manifest, and the next agent call reads it. The project's hooks are not touched.
   */
  setAgentRules(rules: readonly PermissionRule[]): void {
    // The rules are one key of `agent`: the writer's hooks and any key a newer build wrote stay as they are.
    const { rules: _replaced, ...kept } = this.state.manifest.agent ?? {};
    if (rules.length === 0 && Object.keys(kept).length === 0) delete this.state.manifest.agent;
    else this.state.manifest.agent = { ...(rules.length === 0 ? {} : { rules: rules.map((rule) => ({ ...rule })) }), ...kept };
    this.persistence.schedule();
    this.bump();
  }

  /** Sets how far the agent may go in one folder or document (binder menu): its menu rule is replaced and the rest are kept. */
  setAgentAccess(nodeId: string, access: AgentAccess): void {
    this.setAgentRules(withAccess(this.agentRules(), nodeId, access));
  }

  /** Removes one of the project's rules by its place in the list (Settings › Agent). */
  removeAgentRule(index: number): void {
    this.setAgentRules(this.agentRules().filter((_, at) => at !== index));
  }

  /* ------------------------------------------------------------------ *
   * Coherence (coherence.md §3, §6–§8; session-coherence.ts)
   * ------------------------------------------------------------------ */

  /** Gives the session its coherence file, as the lifecycle loaded and reconciled it, and the port every change is saved through. */
  attachCoherence(loaded: { readonly file: CoherenceFile; readonly writable: boolean; readonly notices: readonly string[] }, port: CoherencePort): void {
    this.findings.attach(loaded, port);
  }

  /** The coherence file as the session holds it, or `undefined` when none is attached. */
  coherenceFile(): CoherenceFile | undefined {
    return this.findings.file();
  }

  runRestoreCoherenceText(fallback: string | null): string | null {
    return this.findings.restoreText(fallback);
  }

  acknowledgeRunRestore(text: string): Promise<void> {
    return this.findings.acknowledgeRestore(text);
  }

  /** What the findings tab reads about the file: attached, writable, what the load noticed, and the last save's failure. */
  coherenceStatus(): CoherenceStatus {
    return this.findings.status();
  }

  /** The deterministic scan over the manuscript (coherence.md §5.1, §7 tool 15), on the main thread. */
  scanCoherence(options: ScanOptions): ToolResult<ScanData> {
    return this.findings.scan(options);
  }

  scanInFlight(): boolean {
    return this.findings.inFlight();
  }

  cancelScan(): void {
    this.findings.cancel();
  }

  /** The deterministic scan in the harness worker: cancellable, and refused when what it read changed while it ran. */
  scanCoherenceAsync(options: ScanOptions, signal?: AbortSignal): Promise<ToolResult<ScanData>> {
    return this.findings.scanAsync(options, signal);
  }

  harnessWorker(): HarnessWorkerHandle {
    if (this.persistence.isStopped()) throw new Error(t`The background preparation was cancelled.`);
    this.cpuWorker ??= createHarnessWorker();
    return this.cpuWorker;
  }

  /**
   * The agent's coherence tools change the held findings file without a bus command (coherence.md §7 tools 15 and 16), so no
   * command reports the change. A turn that ends calls this, which queues the file's save like any other coherence change.
   */
  coherenceChanged(): void {
    this.afterCommand();
  }

  /**
   * Replaces the held findings file with one a review or a discard produced. The file is the state's copy from then on, and
   * it is saved through the port like every other coherence change.
   */
  applyCoherenceFile(file: CoherenceFile): void {
    this.state.coherence = file;
    this.afterCommand();
  }

  /** Makes a folder a place the findings file is saved to, and writes the file into it now (`SessionFindings.attachFolder`). */
  attachCoherenceFolder(root: DirectoryHandleLike): Promise<void> {
    return this.findings.attachFolder(root);
  }

  /** Gives the session its recurring tasks, as the lifecycle loaded them (agent-harness.md §12). They are not project state: no command changes them. */
  attachTasks(home: TasksHome): void {
    this.detachTasks?.();
    this.tasksHome_ = home;
    // A tasks save is in the store only once it lands, so the save indicator follows it as it follows a findings write.
    this.detachTasks = home.subscribe(() => this.bump());
    this.bump();
  }

  /** The project's recurring tasks and where they are saved, or `null` when none were loaded. */
  tasksHome(): TasksHome | null {
    return this.tasksHome_;
  }

  /** Makes a folder a place the tasks file is saved to, as `attachCoherenceFolder` does for the findings. */
  async attachTasksFolder(root: DirectoryHandleLike): Promise<void> {
    if (this.persistence.isStopped()) return;
    await this.tasksHome_?.attachFolder(root);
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

  async captureRunBaseline(runId: string): Promise<void> {
    await (await this.recovery()).capture(runId);
  }

  async prepareRunRestore(runId: string): Promise<string> {
    return (await this.recovery()).prepare(runId);
  }

  async restoreRun(runId: string, expected: string, onRestored?: (groups: readonly string[]) => () => void): Promise<RestoreResult> {
    return (await this.recovery()).restore(runId, expected, onRestored);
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
    // The open loads a bundle's images before it settles, so the listing the exporter reads is taken after them (refreshAssetRecords).
    await this.refreshAssetRecords();
    await this.checkImageReferences();
    for (const step of this.saveSteps()) await step();
  }

  /* ------------------------------------------------------------------ *
   * The project folder's copy (lifecycle `saveFolder`)
   * ------------------------------------------------------------------ */

  /**
   * Records what `folder` held when this session loaded it or last saved to it: its `caotang.json` text, which documents that copy named,
   * and the digests and titles of its document and codex files (`FolderBaseline`). A save into that folder is refused when the folder no
   * longer holds that text or those files (lifecycle `saveFolder`).
   */
  setFolderBaseline(
    folder: DirectoryHandleLike,
    manifestText: string,
    documentIds: readonly string[],
    digests: ReadonlyMap<string, string>,
    titles: ReadonlyMap<string, string>,
  ): void {
    this.folderCopy = { folder, manifestText, documentIds: [...documentIds], digests: new Map(digests), titles: new Map(titles) };
  }

  /**
   * Records that this session has started writing into its folder copy, until `endFolderWrite`: the copy the session holds is out of
   * date from here until that write has re-digested what it wrote (`folderWritesSettled`).
   */
  beginFolderWrite(): void {
    this.folderWrites += 1;
  }

  /** Records that one write into the folder copy has ended, and lets `folderWritesSettled` go when it was the last. */
  endFolderWrite(): void {
    this.folderWrites -= 1;
    if (this.folderWrites > 0) return;
    for (const done of this.folderWriteEnds) done();
    this.folderWriteEnds.clear();
  }

  /**
   * Resolves once this session has no write of its own into its folder copy outstanding, so a reader can judge the folder against a copy
   * that is not halfway through a save: a save of this tab's own advances `folderBaseline()` only as it ends, however long that takes.
   */
  async folderWritesSettled(): Promise<void> {
    while (this.folderWrites > 0) {
      await new Promise<void>((done) => this.folderWriteEnds.add(done));
    }
  }

  /** The session log this session reads: the native project folder's `sessions.jsonl` when the session was given a `sessionLog`, and the runtime store's otherwise (project-format §4). */
  sessionLog(): Promise<SessionRecord[]> {
    return this.options.sessionLog?.read() ?? readSessions(this.runtime, this.projectId);
  }

  /**
   * Records that this project is a separate copy of the project `originalId`, made with a fresh id because the original was already in this
   * browser (lifecycle `adopt`). A save into a folder holding the original is refused (lifecycle `saveFolder`).
   */
  setCopiedFrom(originalId: string): void {
    this.copiedFromId = originalId;
  }

  /** The project this one was copied from, as this session knows it (`setCopiedFrom`), or `null`. The app database keeps it across reloads. */
  copiedFrom(): string | null {
    return this.copiedFromId;
  }

  /** The folder copy this session last loaded or saved, with its folder, or `null` when it never has (see `FolderBaseline`). */
  folderBaseline(): FolderBaseline | null {
    return this.folderCopy;
  }

  /**
   * The body nodes (documents and dialogue containers) the folder's copy named that this session has since deleted: the only
   * files a save to that folder may remove. A file the session never owned is not in this list, so it is never removed. The caller
   * asks only about the folder the copy is for (lifecycle `saveFolder`).
   */
  documentsDeletedSinceFolder(): string[] {
    if (this.folderCopy === null) return [];
    const present = new Set(this.state.manifest.tree.filter((node) => isBodyType(node.type)).map((node) => node.id));
    return this.folderCopy.documentIds.filter((id) => !present.has(id));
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
