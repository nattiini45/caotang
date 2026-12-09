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
 * the Undo button, the activity panel and "restore to before this turn" all read the same groups. The registry is
 * shared too, and the exporter behind `export.compile` is swapped, not the registry, when a folder is attached.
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
 * The exporter is injected into the registry (exporter.md §5). Its artifacts go through an `ExportStore`, which mirrors
 * them into a project folder once one is attached. The exporter takes its listing of `exports/` when it is made, so
 * attaching a folder makes it again, and the registry reaches the new one through a port that never changes.
 */

import { plural, t } from '@lingui/core/macro';
import { isolate } from '@caotang/i18n';
import { publishScan, scanTool, type CoherenceFile, type DeterministicCheckId, type ScanComputeOutcome, type ScanData, type ScopeSpec, type ToolResult } from '@caotang/coherence';
import { compileCodex, countMentions, type DocumentTerm } from '@caotang/codex';
import {
  ApplyRefusal,
  createActivityLog,
  err,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  executeAsync,
  refusal,
  restorePlan,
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
  type UndoGroup,
  type UndoOutcome,
  type UndoStore,
  type ViewState,
} from '@caotang/bus';
import type { PictureDecoder } from '@caotang/pictures';
import {
  AUTOSAVE_DEBOUNCE_MS,
  DEFAULT_RETENTION,
  RevisionConflictError,
  appendSession,
  createAutosave,
  backfillAssetRecords,
  backfillProjectIdentity,
  readSessions,
  collectRetention,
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
  planRelinkPairs,
  previewSweep,
  nodeById,
  resolveRetentionConfig,
  stateRetentionRoots,
  systemCommandClock,
  writeBodySnapshot,
  type Autosave,
  type RelinkPlan,
  type RetentionRoot,
  type RetryableAssetStaging,
  type SweepPreview,
  UndoRetentionLedger,
  type CodexEntry,
  type ExportCommandPort,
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
import { assetRecordsOf } from '@caotang/exporter/export-metadata';
import type { EmitFailure, ExportJob, ExportPreview, ExportPreviewRequest, ExportProof, ExporterService } from '@caotang/exporter';
import { dropDanglingImages, shotCommandPort } from '@caotang/storyboard';
import { InkCompilerNotLoaded } from '@caotang/dialogue';
import { blockOf, checkMacro, createHookRunner, macroPin, dialogueFactsOf, excludedBy, exportHookNodes, hookMessages, projectScanInput, type GoalOptions, type Harness, type HarnessOptions, type HookRun, type McpReadHook, type ModelHook, type PictureOutbox, type SourcedRule, type TranscriptionGenerationInput } from '@caotang/harness';
import type { McpClient, UntrustedResource } from '@caotang/mcp-client';
import type { SkillFile, SkillState } from '@caotang/skills';

import type { ElicitationStore } from './elicitation.js';
import { resizePictureInBrowser } from './picture-transcoder.js';
import type * as RecoveryModule from './run-recovery.js';
import { runRecoveryUrl } from './run-recovery-url.js';
import { withAccess, type AgentAccess } from './agent-rules-model.js';
import type { runPictureTranscription } from '../media/picture-transcription.js';
import type * as LazyExporter from './lazy-exporter.js';
import type { AssetRecords } from './lazy-exporter.js';
import type { ReviewProviders } from './coherence-review.js';
import { CoherenceReviewSession } from './coherence-review-state.js';
import { SessionHandle } from './session-handle.js';
import { forgetTray } from './timeline-tray.js';
import type { HarnessRuntime } from './lazy-harness.js';
import { createHarnessWorker, type HarnessWorkerHandle } from '../workers/harness-worker-port.js';
import { TranscriptionReviewBroker } from './transcription-review.js';
import { CodexMentions } from './codex-model.js';
import { ExportStore } from './exports.js';
import { inkCompilerStatus, requestInkCompiler, requestInkCompilerFor } from './ink-compiler.js';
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
import { activeAppDb } from './app-db.js';
import { dropHistoryOf } from './history-store.js';
import { hostRetentionRoots } from './picture-retention-host.js';
import { PendingJournal, type PendingFailure } from './pending-journal.js';
import { browserStorage } from './unsent-copy.js';
import type { TabStop } from './tab-stop.js';
import { i18n } from '@lingui/core';

import { hallNameOf } from './hall-model.js';
import { aggregateSaveState, channelSource, SaveChannel, type SaveChannelName, type SaveSource, type SaveState } from './save-channel.js';
export type { SaveState } from './save-channel.js';

export type SessionUndoOutcome = { readonly kind: 'done' } | { readonly kind: 'empty' } | { readonly kind: 'failed'; readonly message: string };

/* lingui-set comment="Session restore messages. Interpolated values: reason is why a restore stopped." */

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

/** The folder's copy of the findings file was not written, while the browser's was (`CoherencePort.save`). The message says why, in words. */
export class CoherenceFolderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CoherenceFolderError';
  }
}

/**
 * Where a session's coherence file is written (coherence.md §3): the browser's copy, and the open folder's when one is
 * attached. `save` receives the file as it is when the save runs, so a save never writes an older state than the latest.
 */
export interface CoherencePort {
  storedText?(): string | null;
  restored?(text: string): Promise<void>;
  /** Saves `file` in the browser and in the attached folder. Throws a `CoherenceFolderError` when only the folder's copy was not written. */
  save(file: CoherenceFile): Promise<void>;
  /**
   * Makes an open folder a place the file is saved to from now on, and writes `file` into it now. The folder's own copy is read
   * first, and a copy that cannot be read is not written over: the call fails with the file named, and no folder is attached.
   */
  attachFolder(root: DirectoryHandleLike, file: CoherenceFile): Promise<void>;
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

/** What the writer chose for one scan on the Findings tab (coherence.md §6.2, §8): the scope and the checks. Both default. */
export interface ScanOptions {
  /** The writer agreed to a scope over the document guard, in the card (coherence.md §6.2). */
  readonly approvedLargeScope: boolean;
  /** Absent means the whole manuscript, as the scan has always run. */
  readonly scope?: ScopeSpec;
  /** Absent means every deterministic check. An empty list runs none, and the tab says so before it asks. */
  readonly checks?: readonly DeterministicCheckId[];
  /**
   * The documents a read rule keeps from the agent (`harness.withheld`), for a scan the agent's rules govern: they are left out like archived
   * ones and their dialogue is not read, so no finding quotes them. The writer's own scan on the Findings tab passes none.
   */
  readonly withheld?: ReadonlySet<string>;
}

/** What the findings tab says about the coherence file: whether it is attached and writable, what the load noticed, and
 * why the last save did not reach the browser or the folder. */
export interface CoherenceStatus {
  readonly attached: boolean;
  readonly writable: boolean;
  readonly notices: readonly string[];
  readonly saveFailure: string | null;
  readonly canRetrySave: boolean;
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

/** What the session says when an older change is asked to be undone while a later one stands (see `undoGroup`). */
function laterChangesFirst(): string {
  return t`Undo the later changes first. Taking back this one now could also take back text written after it.`;
}

/** What the session says when a change is asked to be taken back after it already was. */
function alreadyUndone(): string {
  return t`That change has already been undone, so there is nothing to take back.`;
}

/**
 * How long the latch that answers one moment at the front holds.
 *
 * A hidden tab coming to the front fires the window's focus and the document's visibilitychange for
 * the same moment, and the platform does not promise to post the two in the same task: a latch that
 * cleared on the next macrotask would let the second signal through, and the images would be listed
 * twice for one moment. The latch re-arms on every signal and holds for this long after the last of
 * them, so one moment costs one listing however the platform posts it.
 */
const ASSET_LISTING_LATCH_MS = 100;

/**
 * What "restore to before this turn" reports: how many later changes went back with it, or why it stopped part way.
 * The session does not decide the words of the second case; the panel shows them as they are. `undone` is the groups that
 * were taken back whole, newest first, even when the restore stopped: the controller marks the turns they belong to.
 */
export type RestoreResult =
  | { readonly ok: true; readonly later: number; readonly undone: readonly string[] }
  | { readonly ok: false; readonly message: string; readonly undone: readonly string[] };

/**
 * Why "restore only this" refused, in words that name the cause: a later change that meets this one, one the planner cannot read, a
 * checkpoint it could not find, or an error in the check itself. Nothing was restored in any of them.
 */
function refusalOf(plan: Extract<RestorePlan, { kind: 'with-later' }>, id: string): string {
  switch (plan.reason) {
    case 'overlap':
      return 'A change made after it touches the same part of the project (your edits since the dialog opened may be one of them), so nothing was restored. The full restore takes every later change back too; everything is as it was.';
    case 'unclassified':
      return plan.blockedBy.includes(id)
        ? 'That change cannot be told apart from the ones made after it, so nothing was restored. The full restore takes every later change back too; everything is as it was.'
        : 'A change made after it cannot be told apart from it, so nothing was restored. The full restore takes every later change back too; everything is as it was.';
    case 'defect':
      return 'Caotang hit an error while checking which later changes this one touches, so nothing was restored and everything is as it was. The full restore still takes every later change back too.';
    case 'unknown':
      return 'That checkpoint could not be checked (it may no longer be on the undo stack), so nothing was restored and everything is as it was.';
  }
}

let recoveryFailures = 0;

export class ProjectSession {
  private readonly artifactSessions: SessionOptions['sessionLog'];
  private recovery: Promise<RecoveryModule.RunRecovery> | undefined;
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
  private harnessLoading: Promise<HarnessRuntime> | null = null;
  /** The agent controller pins the turn's model here; absent a turn, the conservative answer is text only. */
  private pictureVision: () => boolean = () => false;
  /** The transient, app-side gate between generated transcription pages and their single bus publication. */
  readonly transcriptionReviews = new TranscriptionReviewBroker();
  /** The picture ids the captured compensations of this session's open undo groups still name: a root of the sweep's inventory (pictures.md §6.6.1). */
  private readonly undoRetention = new UndoRetentionLedger();
  /** The retention roots other parts of the app register for what they hold: an agent card's drafts and held task drafts. */
  private readonly retentionRoots = new Set<RetentionRoot>();
  /** The browser's picture decoder (picture-decoder.ts), or none in a headless run. */
  private readonly pictureDecoder: PictureDecoder | undefined = browserPictureDecoder();
  /** Whether the open's backfill of the picture registry has run (pictures.md §6.2). Once per session, after the image check. */
  private picturesBackfilled = false;
  /** The backfill in flight, so two calls that find the listing authoritative run it once. */
  private picturesBackfill: Promise<void> | null = null;
  /** The writer's answer to the large-photo question, kept while the project is open (pictures.md §6.4 step 3). */
  private largePhotoAnswer: CommandParams['asset.importBatch']['largePhotos'] = undefined;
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
  /** The identity fields this open filled in (epub-metadata.md). Non-empty means the project must be saved once. */
  private readonly backfilled: readonly string[];
  /** The mention cache the codex panel's appearance view reads (codex-panels §1). */
  readonly mentions = new CodexMentions();
  private readonly registry: CommandRegistry;
  /** What the harness reads of the app, kept until it is made (`harnessReady`). */
  private readonly harnessOptions: Pick<SessionOptions, 'mcp' | 'mcpHooks' | 'modelHooks' | 'presentAssets' | 'coherence' | 'extensionStates'>;
  private readonly agentHarness: SessionOptions['agentHarness'];
  /** The app's elicitation store, exposed for the panel's input card. */
  readonly elicitation?: ElicitationStore;
  /** The exporter (lazy-exporter.ts), or `null` until the first compile or a folder's attach has loaded it. */
  private exporterService: ExporterService | null = null;
  private exporterModule: Promise<typeof LazyExporter> | null = null;
  /**
   * The project's stored images as the exporter names them, listed by {@link refreshAssetRecords}. The exporter reads them
   * synchronously, so a compile reads this, and `null` until the first listing has finished.
   */
  private heldImages: HeldImages | null = null;
  /** How many image listings have started; a listing stores its result only when it is still the newest. */
  private imageListings = 0;
  /**
   * How many times the project's images have been listed. The views that show them read it and list
   * them again when it moves, so a keystroke does not list them (media/hooks.ts).
   */
  private assetVersion = 0;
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
  /** The coherence file's write port and what its load said, once the file is attached (coherence.md §3). */
  private coherencePort: CoherencePort | null = null;
  private cpuWorker: HarnessWorkerHandle | null = null;
  private scanController: AbortController | null = null;
  readonly coherenceReview = new CoherenceReviewSession(() => this.bump(), (result) => this.applyCoherenceFile(result.file));
  /** The project's recurring tasks and where they are saved (tasks-io.ts). Null until the lifecycle has loaded them. */
  private tasksHome_: TasksHome | null = null;
  private detachTasks: (() => void) | null = null;
  private coherenceWritable = false;
  private coherenceNotices: readonly string[] = [];
  /**
   * Why the last write of the findings into a folder the project was saved to failed. The browser's copy is unaffected, so this
   * is shown on the findings tab but does not make the save indicator read failed.
   */
  private coherenceFolderFailure: string | null = null;
  /** The file as it was last queued for saving, as text: a save is queued only when the file has changed from it. */
  private coherenceQueued: string | null = null;
  private readonly coherenceSaves = new SaveChannel('findings');
  private readonly appSaveChannels: readonly SaveChannel[];
  private readonly detachSaveChannels: (() => void)[];
  /** Lets go of the lifecycle signals the pending journal is written on (see the constructor). */
  private detachPendingKeep: () => void = () => undefined;
  /** Lets go of the lifecycle signals the findings file is flushed on (see the constructor). */
  private detachCoherenceFlush: () => void = () => undefined;
  /** Lets go of the tab's focus signals, which list the project's images again (see the constructor). */
  private detachAssetRefresh: () => void = () => undefined;
  private readonly onClosed: (() => void) | undefined;
  /** The project as it stood when the writer last had a copy of it (`markExported`), as a signature (`changedSinceExport`). */
  /** The images the open dropped because `assets/` does not hold them, one line each. Shown on the storyboard. */
  private imageDropNotes: readonly string[] = [];
  /** The image check runs once, at the first settle (or attach) at which the asset list can be trusted (`ProjectAssets.listingAuthoritative`). */
  private imagesChecked = false;
  private exportBaseline: string | null = null;
  /** What the open folder's copy said when this session last loaded it or saved to it, and the folder it was in (`setFolderBaseline`). */
  private folderCopy: FolderBaseline | null = null;
  /** How many writes this session has outstanding into its folder copy, and what to resolve when the last of them ends. */
  private folderWrites = 0;
  private readonly folderWriteEnds = new Set<() => void>();
  /** The project this one is a separate copy of, when an import or folder open made it with a fresh id (`setCopiedFrom`). */
  private copiedFromId: string | null = null;

  private readonly appRules: () => readonly PermissionRule[];

  constructor(options: SessionOptions) {
    this.appSaveChannels = options.saveChannels ?? [];
    this.detachSaveChannels = [this.coherenceSaves, ...this.appSaveChannels].map((channel) => channel.subscribe(() => this.bump()));
    this.appRules = options.appRules ?? (() => []);
    this.projectId = options.projectId;
    this.sourceStaging = createMemorySourceStaging(options.projectId);
    this.state = options.state;
    this.runtime = options.store;
    this.onClosed = options.onClosed;
    this.retention = resolveRetentionConfig(options.retention ?? DEFAULT_RETENTION);

    // epub-metadata.md: a project that predates the identifier and the language gets them here, once, and the save that
    // follows writes them. It is idempotent, so a folder load that already ran it changes nothing a second time.
    this.backfilled = backfillProjectIdentity(this.state.manifest);

    this.skillReviews = options.skillReviews ?? SkillReviews.none(options.projectId);
    this.scopedRules = options.scopedRules ?? ScopedRules.none(options.projectId);
    this.macroReviews = options.macroReviews ?? MacroReviews.none(options.projectId);
    this.assets = options.assets ?? new ProjectAssets();
    // The browser's copy of the project's images, so a reopened project's images read back after a reload. Every read and
    // write of the assets waits for this binding (project-assets.ts), so nothing is written to a store that is not yet bound.
    void this.assets.persistFor(options.projectId);
    this.harnessOptions = { mcp: options.mcp, mcpHooks: options.mcpHooks, modelHooks: options.modelHooks, presentAssets: options.presentAssets, coherence: options.coherence, extensionStates: options.extensionStates };
    this.agentHarness = options.agentHarness;
    this.elicitation = options.elicitation;
    void this.refreshAssetRecords();
    // The registry's exporter port is this one function, which always asks the current exporter. Attaching a folder
    // swaps the exporter behind it, so the registry the harness holds never goes stale. The exporter is a separate download
    // (lazy-exporter.ts): a compile that reaches the port before `exportsReady` has loaded it is refused as not ready yet, and starts the load.
    const exporter: ExportCommandPort = {
      compile: (state, request) => {
        const service = this.exporterService;
        if (service === null) {
          void this.loadExporter().catch(() => undefined);
          throw this.exportNotReady();
        }
        return service.commandPort().compile(state, { ...request, ...(this.compileHookNotes === undefined ? {} : { notes: this.compileHookNotes }) });
      },
    };
    this.registry = createProjectCommandRegistry({
      clock: systemCommandClock,
      snapshots: (snapshot) => writeBodySnapshot(options.store, snapshot),
      exporter,
      // The storyboard module's applies (storyboard.create, shot.create, shot.setMeta). Without this port the bus refuses
      // them as not wired, and shots.annotate, which the harness wires only when shot.setMeta has an apply, is refused too.
      shots: shotCommandPort(),
      // The cover image's bytes go to the project's asset store, which writes them through to the project folder when one
      // is open. The exporter reads the cover back from the same store (epub-metadata.md).
      // `list` and `readBytes` let the picture import find a file that has no record yet (a hash match against a file this store
      // already holds) instead of writing it twice.
      undoRetention: this.undoRetention,
      assets: {
        staging: this.assetStaging,
        writeBytes: (path, bytes) => this.assets.writeBytes(path, bytes),
        list: async () => ({
          authoritative: this.assets.listingAuthoritative(),
          files: (await this.assets.listPaths()).map((path) => path.slice(path.lastIndexOf('/') + 1)),
        }),
        readBytes: (path) => this.assets.readBytes(path),
        has: (path) => this.assets.has(path),
        // The browser's decoder (pictures.md §6.4): HEIC where the browser reads it, and the 4096 px working copies a writer can choose
        // for large photos. Every picture import (the cover, a shot, `asset.import`) and `asset.storeWorkingCopies` run through it.
        ...(this.pictureDecoder === undefined ? {} : { decoder: this.pictureDecoder }),
        // The removal half (pictures.md §6.4.2): `asset.sweep` is registered only because this is here, and it reads every root of
        // §6.6.1 before it removes a file. It is the writer's command; no agent tool names it.
        deletion: {
          listRetention: () => this.retentionSnapshot(),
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
    if (this.backfilled.length > 0) this.persistence.schedule();

    this.artifactSessions = options.sessionLog;
    this.sitting = createSessionTracker({
      projectId: options.projectId,
      append: (request) => this.artifactSessions?.append(request.record) ?? appendSession(options.store, request),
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
    // The typing not yet saved is kept in this browser on the same signals the autosave flushes on, synchronously (pending-journal.ts): a
    // flush that starts during teardown may never finish, and `localStorage` has finished when the handler returns.
    this.detachPendingKeep = flushSignals.subscribe(() => this.pending.keep());
    // The findings file leaves on the same signals as the bodies (project-format §4). A findings save that failed is tried again when the tab
    // is hidden or leaves, instead of waiting for the next change. A save already in flight is not awaited here, since a pagehide handler
    // cannot wait for it: the save indicator and the unload warning cover that case.
    this.detachCoherenceFlush = flushSignals.subscribe(() => this.queueCoherenceSave());

    // A picture put into the project's folder from outside the app is picked up when the tab comes
    // back to the front: the images are listed again then, and not on every change of the session
    // (assetsVersion). The listener is one for the session, and it is let go when the session closes.
    this.detachAssetRefresh = this.watchForAssetChanges();

    // Opening a project is the moment the retention ladder runs (command-bus §5.1). It is not awaited by the open:
    // a failed sweep is kept for the Data section to report, and the project opens regardless.
    this.maintenanceRun = this.sweepSnapshots();
  }

  /** Pins the capability check `pictures.view` uses to the model route of the turn about to run. */
  setPictureVision(vision: () => boolean): void {
    this.pictureVision = vision;
  }

  /**
   * The agent's harness, sharing this session's registry, undo store and log (agent-harness §3). It is made once, in its own download,
   * and the promise resolves with it; every caller that needs it waits here, and a session that never runs the agent never loads it.
   */
  harnessReady(): Promise<Harness> {
    this.harnessLoading ??= import('./lazy-harness.js').then((module) => {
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
        ...(this.harnessOptions.mcp === undefined ? {} : { mcp: this.harnessOptions.mcp }),
        ...(this.harnessOptions.mcpHooks === undefined ? {} : { mcpHooks: () => this.harnessOptions.mcpHooks?.(this.projectId) ?? [] }),
        ...(this.harnessOptions.modelHooks === undefined ? {} : { modelHooks: () => this.harnessOptions.modelHooks?.(this.projectId) ?? [] }),
        ...(this.harnessOptions.presentAssets === undefined ? {} : { presentAssets: this.harnessOptions.presentAssets }),
        ...(this.harnessOptions.coherence === undefined ? {} : { coherence: this.harnessOptions.coherence }),
        ...(this.harnessOptions.extensionStates === undefined ? {} : { extensionStates: this.harnessOptions.extensionStates }),
        ...(this.agentHarness?.additionalEntries === undefined ? {} : { additionalEntries: this.agentHarness.additionalEntries }),
        ...(this.agentHarness?.onlyTools === undefined ? {} : { onlyTools: this.agentHarness.onlyTools }),
        ...(this.agentHarness?.asyncPorts === undefined ? {} : { extraAsyncPorts: this.agentHarness.asyncPorts }),
        // The hall's own name, in the writer's language, from the definition the app already fetches: the harness never carries definitions,
        // and until one arrives the hall is named by its id rather than not at all (halls.md §7.4).
        ...(this.state.manifest.hall === undefined
          ? {}
          : { hallName: (id: string) => (id === this.state.manifest.hall?.id ? hallNameOf(id, i18n.locale ?? 'en') : undefined) }),
      });
      this.harnessRuntime = runtime;
      if (this.handle.getSnapshot().kind === 'closing' || this.handle.getSnapshot().kind === 'closed') runtime.dispose();
      return runtime;
    }).catch((error: unknown) => {
      // A download that failed is not kept, so the next turn asks for it again.
      this.harnessLoading = null;
      throw error;
    });
    return this.harnessLoading.then((runtime) => runtime.harness);
  }

  /** The harness once `harnessReady` has resolved. Reading it earlier is a defect in the caller, which has to wait for the promise. */
  get harness(): Harness {
    if (this.harnessRuntime === null) throw new Error('The agent harness is not loaded yet: await session.harnessReady() first.');
    return this.harnessRuntime.harness;
  }

  /** The transient hand-off between the picture view host and this project's agent session; available once `harnessReady` has resolved. */
  get pictureOutbox(): PictureOutbox {
    if (this.harnessRuntime === null) throw new Error('The agent harness is not loaded yet: await session.harnessReady() first.');
    return this.harnessRuntime.pictureOutbox;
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
    return this.run({
      id: newId('cmd'),
      name,
      params,
      issuedBy: 'user',
      createdAt: Date.now(),
    }, options.compileAnyway === true);
  }

  /** Writes source shelf annotations through the command bus. Their apply is asynchronous because it validates the shelf before writing it. */
  async annotateSource(params: CommandParams['source.annotate']): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['source.annotate']> = { id: newId('cmd'), name: 'source.annotate', params, issuedBy: 'user', createdAt: Date.now() };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    this.afterCommand();
    return result;
  }


  /** Re-extracts one source's reading projection through the command bus (§5.4). */
  async retextSource(params: CommandParams['source.retext']): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['source.retext']> = { id: newId('cmd'), name: 'source.retext', params, issuedBy: 'user', createdAt: Date.now() };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    this.afterCommand();
    return result;
  }

  /** Re-points one source annotation's anchor at a passage of the current projection through the command bus (§5.5). */
  async reanchorSource(params: CommandParams['source.reanchor']): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['source.reanchor']> = { id: newId('cmd'), name: 'source.reanchor', params, issuedBy: 'user', createdAt: Date.now() };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    this.afterCommand();
    return result;
  }

  /** Renames one source through the command bus. */

  async renameSource(params: CommandParams['source.rename']): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['source.rename']> = { id: newId('cmd'), name: 'source.rename', params, issuedBy: 'user', createdAt: Date.now() };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    this.afterCommand();
    return result;
  }

  /** Writes one source's editable metadata through the command bus. */
  async setSourceMeta(params: CommandParams['source.setMeta']): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['source.setMeta']> = { id: newId('cmd'), name: 'source.setMeta', params, issuedBy: 'user', createdAt: Date.now() };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    this.afterCommand();
    return result;
  }

  saveHookWarnings(): readonly string[] {
    return hookMessages(createHookRunner(() => this.state.manifest.agent?.hooks, { state: this.state }).run({
      event: 'project.save', issuedBy: 'user', tool: '', params: {}, affected: this.state.manifest.tree.filter((node) => node.type === 'document').map((node) => node.id),
    }));
  }

  private compileHookNotes: (() => readonly string[]) | undefined;

  /**
   * Every dispatch that returned an error, oldest first. A refused dispatch writes no activity row (command-bus §8: one
   * entry per executed command), so this is the only record of one, and the e2e suite reads it through the test hook to
   * see a command that was attempted and turned away.
   */
  rejected(): readonly RejectedDispatch[] {
    return this.rejections;
  }

  /** `execute()` plus the two things every dispatch owes the UI: a re-render and a persistence pass. */
  private run(command: Command, compileAnyway = false): Result<ExecutionOutcome, CommandError> {
    const exporting = command.issuedBy === 'user' && (command.name === 'export.compile' || command.name === 'export.compileSelection');
    const runner = exporting && (this.state.manifest.agent?.hooks?.length ?? 0) > 0 ? createHookRunner(() => this.state.manifest.agent?.hooks, { state: this.state }) : undefined;
    const input = { issuedBy: 'user' as const, tool: 'export.compile', params: command.params as Readonly<Record<string, unknown>>, affected: runner === undefined ? [] : exportHookNodes(this.state, command.params as Readonly<Record<string, unknown>>) };
    const runs: HookRun[] = [...(runner?.run({ ...input, event: 'export.before' }) ?? [])];
    const blocked = blockOf(runs);
    const previous = this.compileHookNotes;
    this.compileHookNotes = runner === undefined ? undefined : () => {
      runs.push(...runner.run({ ...input, event: 'export.after' }));
      return hookMessages(runs);
    };
    let result: Result<ExecutionOutcome, CommandError>;
    try {
      result = blocked !== undefined && !compileAnyway
        ? err(refusal('permission-denied', hookMessages([blocked]).join(' '), { correctiveHint: t`change the hook in Settings › Hooks, or choose Compile anyway for this export`, details: { hookBlocked: true } }))
        : execute(command, this.bus, this.registry);
    } finally {
      this.compileHookNotes = previous;
    }
    if (!result.ok) {
      this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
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
    if (this.pendingTimer !== null || this.handle.getSnapshot().kind === 'closing' || this.handle.getSnapshot().kind === 'closed') return;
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
    if (atomic) void this.persistence.settle().then(() => { if (!this.persistence.isStopped() && this.persistence.getStatus() === 'idle') this.queueCoherenceSave(); });
    else this.queueCoherenceSave();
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
   * Exports
   * ------------------------------------------------------------------ */

  /**
   * Imports an image as the project's cover (`project.importAsset`, the one asynchronous command). The bytes are staged and
   * the command names them, so an image is never a param: a param is JSON and would be copied into the undo group. A
   * refusal is kept for the status line, as every dispatch's is, and a success changes the cover in one undo group.
   */
  async importCover(bytes: Uint8Array): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['project.importAsset']> = {
      id: newId('cmd'),
      name: 'project.importAsset',
      params: { stagingId: this.assetStaging.stage(bytes), target: 'cover' },
      issuedBy: 'user',
      createdAt: Date.now(),
    };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    await this.refreshAssetRecords();
    this.afterCommand();
    return result;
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
    return { stagingId: this.sourceStaging.stage({ bytes, kind: 'pdf', extraction }), extraction };
  }

  /**
   * Reads one chosen plain-text file into blocks and stages it for a later `source.import` (sources-and-evidence.md §2.5). The
   * readers the import preview uses are pure, so no worker is needed; an undecodable encoding reads as the detection's best
   * candidate, the same pick the import preview pre-selects.
   */
  async stageSourceText(bytes: Uint8Array): Promise<string> {
    const { decodePlainText, plainTextBlocks } = await import('@caotang/import-read/text');
    let decoded = decodePlainText(bytes);
    if (decoded.status === 'ask') {
      // The import dialog cannot pick an encoding in this slice, so the detection's best candidate reads the file —
      // the same pick the import preview pre-selects in its picker.
      if (decoded.suggested === undefined) throw new Error('the encoding of this text file cannot be read');
      decoded = decodePlainText(bytes, { encoding: decoded.suggested });
    }
    if (decoded.status !== 'decoded') throw new Error('the text file could not be read');
    const read = plainTextBlocks(decoded.text);
    const { projectionFromBlocks } = await import('@caotang/sources');
    const extraction: StagedSourceExtraction = {
      projection: projectionFromBlocks(read.doc.blocks, 'plaintext-1'),
      metadata: {},
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'text', extraction });
  }

  /**
   * Reads one chosen HTML page into blocks and stages it for a later `source.import` (sources-and-evidence.md §2.5). The walk is the
   * same XHTML walker the import preview uses — no script runs, no image is fetched — but a source keeps only the text: pictures
   * are not resolved because the projection never quotes them. The encoding follows the plain-text rule: what decodes straight
   * decodes, an exotic encoding reads as the detection's suggested candidate, and what even that cannot read is refused.
   */
  async stageSourceHtml(bytes: Uint8Array): Promise<string> {
    const { decodePlainText } = await import('@caotang/import-read/text');
    const { htmlToBlocks } = await import('@caotang/import-html');
    let decoded = decodePlainText(bytes);
    if (decoded.status === 'ask') {
      if (decoded.suggested === undefined) throw new Error('the encoding of this HTML file cannot be read');
      decoded = decodePlainText(bytes, { encoding: decoded.suggested });
    }
    if (decoded.status !== 'decoded') throw new Error('the HTML file could not be read');
    const walked = htmlToBlocks(decoded.text);
    if (!walked.ok) throw new Error('the HTML file could not be read');
    // The page's <title> is the source's title metadata, as the import preview's reader answers it; the file name is the fallback.
    const titleMatch = decoded.text.match(/<title[^>]*>([\s\S]*?)<\/title>/iu);
    const title = (titleMatch?.[1] ?? '').replace(/\s+/gu, ' ').trim();
    const { projectionFromBlocks } = await import('@caotang/sources');
    const extraction: StagedSourceExtraction = {
      projection: projectionFromBlocks(walked.value.blocks, 'xhtml-walker-1'),
      metadata: title === '' ? {} : { title },
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'html', extraction });
  }

  /**
   * Stages an EPUB for the shelf (sources-and-evidence.md §2.5): the shared EPUB reader walks the spine in reading
   * order — no script runs, no picture is fetched — and its blocks are the projection, so the block reader, the
   * highlights and the agent's tools work as they do for any block source. The book's title names the source. A
   * DRM-protected book is refused with the protection named; what the reader cannot parse is refused unread.
   */
  async stageSourceEpub(bytes: Uint8Array): Promise<string> {
    const { readEpub } = await import('@caotang/import-epub');
    const result = await readEpub(bytes);
    if (!result.ok) {
      if (result.error.kind === 'drm') throw new Error('This ebook is protected by DRM, so it cannot be read.');
      throw new Error('The ebook could not be read.');
    }
    const { projectionFromBlocks } = await import('@caotang/sources');
    const extraction: StagedSourceExtraction = {
      projection: projectionFromBlocks(result.value.document.blocks, 'epub-1'),
      metadata: result.value.title === '' ? {} : { title: result.value.title },
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'epub', extraction });
  }

  /**
   * Stages an RTF file for the shelf (sources-and-evidence.md §2.5): the shared RTF reader answers its blocks — the
   * same reader the manuscript import uses — and they are the projection, so the block reader, the highlights and the
   * agent's tools work as they do for any block source. RTF carries no script and fetches nothing. What the reader
   * cannot parse is refused with its reason.
   */
  async stageSourceRtf(bytes: Uint8Array): Promise<string> {
    const { readRtf } = await import('@caotang/import-rtf');
    const result = readRtf(bytes);
    if (!result.ok) throw new Error(result.error.message);
    const { projectionFromBlocks } = await import('@caotang/sources');
    const extraction: StagedSourceExtraction = {
      projection: projectionFromBlocks(result.value.document.blocks, 'rtf-1'),
      metadata: {},
      scan: false,
    };
    return this.sourceStaging.stage({ bytes, kind: 'rtf', extraction });
  }

  /** Lets go of staged source PDFs: the writer cancelled, or the import was refused for good. Safe for an id already imported. */
  discardStagedSources(ids: readonly string[]): void {
    this.sourceStaging.discard(ids);
  }

  /**
   * Imports staged source PDFs through the command bus. One file is one `source.import`; several are the batch's all-or-nothing
   * undo group. A refusal is kept for the status line, as every dispatch's is, and a failed write leaves its token retryable.
   */
  async importStagedSources(items: readonly { readonly stagingId: string; readonly fileName: string; readonly via?: 'file' | 'drop' | 'import' }[]): Promise<Result<ExecutionOutcome, CommandError>> {
    const first = items[0];
    if (first === undefined) throw new Error('at least one staged source is required');
    const result = items.length === 1
      ? await executeAsync({
        id: newId('cmd'),
        name: 'source.import',
        params: { stagingId: first.stagingId, fileName: first.fileName, ...(first.via === undefined ? {} : { via: first.via }) },
        issuedBy: 'user',
        createdAt: Date.now(),
      } satisfies Command<CommandParams['source.import']>, this.bus, this.registry)
      : await executeAsync({
        id: newId('cmd'),
        name: 'source.importBatch',
        params: { items: items.map((item) => ({ stagingId: item.stagingId, fileName: item.fileName, ...(item.via === undefined ? {} : { via: item.via }) })) },
        issuedBy: 'user',
        createdAt: Date.now(),
      } satisfies Command<CommandParams['source.importBatch']>, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: items.length === 1 ? 'source.import' : 'source.importBatch', issuedBy: 'user', code: result.error.code });
    this.afterCommand();
    return result;
  }

  /* ------------------------------------------------------------------ *
   * Skills (extensibility.md §10): the writer's own instructions for the agent
   * ------------------------------------------------------------------ */

  /** The project's skills as the Skills panel lists them, with where each stands with the writer's review. */
  skills(): SkillsView {
    return skillsView(this.state, (name) => this.skillReviews.pinOf(name));
  }

  commandClient(): McpClient | undefined {
    return this.harnessOptions.mcp?.client;
  }

  /**
   * Reads one resource the writer picked in the composer (`mcp.readResource`, extensibility.md §6). The read is a bus command
   * so the activity log carries it with its MCP badge; the command is `agentRisk: 'never'`, and the harness's injected registration
   * is the one that checks the live catalog before it reaches the server.
   */
  async readMcpResource(serverKey: string, uri: string, viaTemplate?: string): Promise<Result<UntrustedResource, CommandError>> {
    await this.harnessReady();
    const command: Command<CommandParams['mcp.readResource']> = {
      id: newId('cmd'),
      name: 'mcp.readResource',
      params: { serverKey, uri, pickedBy: 'writer', ...(viaTemplate === undefined ? {} : { viaTemplate }) },
      issuedBy: 'user',
      createdAt: Date.now(),
    };
    const outcome = await executeAsync(command, this.bus, this.harness.registry);
    if (!outcome.ok) {
      this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: outcome.error.code });
      return outcome;
    }
    return { ok: true, value: outcome.value.result as UntrustedResource };
  }

  goalChecks(): GoalOptions['checks'] {
    const coherence = this.harnessOptions.coherence;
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
   * Records that the writer read the macro as it is now and approved it. The approval is of these bytes: any change to the
   * macro makes it unreviewed again. Resolves with false when there is no such macro.
   */
  /**
   * Approves exactly the macro the writer read: `pin` is the pin of the bytes the review screen showed. A macro that changed since —
   * a sync, a hand-edited file — does not match, and the approval is refused rather than trusting steps the writer never inspected.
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

  /**
   * Imports codex entries, and the Research pages that hold their text, as one command and so one undo step (`codex.importBatch`,
   * codex.md §7.1). The params are a plan's (`planCodexImportBatch`), built after the writer answered every collision in the preview;
   * a refusal lists every failing entry by name and writes nothing.
   */
  importCodexEntries(params: CommandParams['codex.importBatch']): Result<ExecutionOutcome, CommandError> {
    return this.dispatch('codex.importBatch', params);
  }

  /**
   * Imports an image as a shot's picture (`shot.importImage`, storyboard.md §3.1): the bytes are staged, the command names them
   * and the shot, and the file and the shot's `image` are one undo group. A refusal is kept for the status line, as every
   * dispatch's is.
   */
  async importShotImage(nodeId: string, bytes: Uint8Array): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['shot.importImage']> = {
      id: newId('cmd'),
      name: 'shot.importImage',
      params: { nodeId, stagingId: this.assetStaging.stage(bytes) },
      issuedBy: 'user',
      createdAt: Date.now(),
    };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    await this.refreshAssetRecords();
    this.afterCommand();
    return result;
  }

  /**
   * Imports several pictures, each as its own shot's image (`shot.importImages`, storyboard.md §6): the bytes are staged, one command
   * names them and the shots, and the files and every shot's `image` are one undo group. A refusal is kept for the status line, and
   * writes no file.
   */
  async importShotImages(items: readonly { readonly nodeId: string; readonly bytes: Uint8Array }[]): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['shot.importImages']> = {
      id: newId('cmd'),
      name: 'shot.importImages',
      params: { items: items.map(({ nodeId, bytes }) => ({ nodeId, stagingId: this.assetStaging.stage(bytes) })) },
      issuedBy: 'user',
      createdAt: Date.now(),
    };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    await this.refreshAssetRecords();
    this.afterCommand();
    return result;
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
    return this.largePhotoAnswer;
  }

  /**
   * Imports staged pictures as one `asset.importBatch`, one undo group (pictures.md §2.4). The large-photo question is the host's,
   * asked before the command when the batch holds a large photo; without an answer the command keeps originals. The answer is
   * remembered while the project is open (pictures.md §6.4 step 3), so a later batch without `largePhotos` reuses it and the question
   * is not asked again.
   */
  async importPictures(
    items: CommandParams['asset.importBatch']['items'],
    chosen?: CommandParams['asset.importBatch']['largePhotos'],
  ): Promise<Result<ExecutionOutcome, CommandError>> {
    if (chosen !== undefined) this.largePhotoAnswer = chosen;
    const largePhotos = chosen ?? this.largePhotoAnswer;
    const command: Command<CommandParams['asset.importBatch']> = {
      id: newId('cmd'),
      name: 'asset.importBatch',
      params: { items: [...items], ...(largePhotos === undefined ? {} : { largePhotos }) },
      issuedBy: 'user',
      createdAt: Date.now(),
    };
    const result = await executeAsync(command, this.bus, this.registry);
    const asking = !result.ok && (result.error.details as { largePhotoPrompt?: unknown } | undefined)?.largePhotoPrompt === true;
    if (!result.ok && !asking) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    await this.refreshAssetRecords();
    this.afterCommand();
    return result;
  }

  /* ------------------------------------------------------------------ *
   * Picture storage: the sweep, the re-link and the working copies (pictures.md §6.3, §6.4 step 3, §6.6.1)
   * ------------------------------------------------------------------ */

  /** Registers a root of the sweep's inventory that something outside the session holds (an agent card's drafts). Returns the way to let go of it. */
  addRetentionRoot(root: RetentionRoot): () => void {
    this.retentionRoots.add(root);
    return () => {
      this.retentionRoots.delete(root);
    };
  }

  /** Every root of §6.6.1 as one snapshot: the state's, the app's own, and the registered ones. Not authoritative when any root cannot be read. */
  private retentionSnapshot(): ReturnType<typeof collectRetention> {
    const host = hostRetentionRoots(
      {
        projectId: this.projectId,
        store: this.runtime,
        undo: () => this.undo,
        ledger: this.undoRetention,
        storage: browserStorage(),
        appDb: activeAppDb,
        keepPending: () => this.pending.keep(),
      },
      () => [...this.retentionRoots],
    );
    return collectRetention([...stateRetentionRoots(this.state), ...host]);
  }

  /** The files under `assets/` and whether the list is the whole of them: the port the sweep and the re-link read. */
  private async pictureListing(): Promise<{ readonly authoritative: boolean; readonly files: readonly string[] }> {
    return {
      authoritative: this.assets.listingAuthoritative(),
      files: (await this.assets.listPaths()).map((path) => path.slice(path.lastIndexOf('/') + 1)),
    };
  }

  /**
   * The exact files a sweep would remove now, for the writer to read before they confirm. Nothing is removed; `asset.sweep` reads the
   * listing and the roots again before it removes anything, so a file that stops being a candidate in between is left alone.
   */
  async previewPictureSweep(): Promise<SweepPreview> {
    await this.assets.ready();
    return previewSweep({ listing: await this.pictureListing(), state: this.state, retention: await this.retentionSnapshot() });
  }

  /** The records whose file is missing and an unrecorded file with the same bytes (pictures.md §6.3), or why the listing could not say. */
  async planPictureRelink(): Promise<RelinkPlan> {
    await this.assets.ready();
    return planRelinkPairs(this.state, { list: () => this.pictureListing(), readBytes: (path) => this.assets.readBytes(path) });
  }

  /** Runs `asset.sweep`: writer-confirmed, not undoable, and never the agent's. The result names what was removed and what remains. */
  sweepPictures(): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.runAsync('asset.sweep', {});
  }

  /** Runs `asset.relink` over the pairs the writer was shown, in one batch and one undo group. */
  relinkPictures(pairs: readonly CommandParams['asset.relink']['pairs'][number][]): Promise<Result<ExecutionOutcome, CommandError>> {
    return this.runAsync('asset.relink', { pairs: pairs.map((pair) => ({ ...pair })) });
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
      this.rejections.push({ command: 'asset.storeWorkingCopies', issuedBy: 'user', code: error.code });
      return { ok: false, error };
    }
    return this.runAsync('asset.storeWorkingCopies', { assetIds: [...assetIds] });
  }

  private async runAsync<N extends 'asset.sweep' | 'asset.relink' | 'asset.storeWorkingCopies'>(name: N, params: CommandParams[N]): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams[N]> = { id: newId('cmd'), name, params, issuedBy: 'user', createdAt: Date.now() };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: name, issuedBy: 'user', code: result.error.code });
    await this.refreshAssetRecords();
    this.afterCommand();
    return result;
  }

  /**
   * Commits an import preview (`binder.importTree`, import-preview.md §5): the whole proposed tree, its notes, the terms and codex rows
   * it adds, and its pictures, as one command and so one undo step. The pictures' bytes are staged here and the command names them by
   * `ref`, as the shot imports do; a refusal writes nothing and is kept for the status line.
   */
  async importTree(
    params: Omit<CommandParams['binder.importTree'], 'pictures'>,
    pictures: readonly { readonly ref: string; readonly bytes: Uint8Array; readonly alt?: string; readonly caption?: string }[] = [],
  ): Promise<Result<ExecutionOutcome, CommandError>> {
    const command: Command<CommandParams['binder.importTree']> = {
      id: newId('cmd'),
      name: 'binder.importTree',
      params: {
        ...params,
        ...(pictures.length === 0
          ? {}
          : {
              pictures: pictures.map((picture) => ({
                ref: picture.ref,
                stagingId: this.assetStaging.stage(picture.bytes),
                ...(picture.alt === undefined ? {} : { alt: picture.alt }),
                ...(picture.caption === undefined ? {} : { caption: picture.caption }),
              })),
            }),
      },
      issuedBy: 'user',
      createdAt: Date.now(),
    };
    const result = await executeAsync(command, this.bus, this.registry);
    if (!result.ok) this.rejections.push({ command: command.name, issuedBy: command.issuedBy, code: result.error.code });
    if (pictures.length > 0) await this.refreshAssetRecords();
    this.afterCommand();
    return result;
  }

  /**
   * Lists the project's stored images again, for the exporter. The exporter reads them synchronously, so this runs at each point the
   * images can have changed (the open, the import of a cover or a shot's picture, the attach of a folder, an export asked for), and a
   * compile reads what it last listed. A listing that fails is held as its error: the compile that needs the images is then refused
   * with it, and no shot list is written with every image named as having no file.
   */
  async refreshAssetRecords(): Promise<void> {
    // Listings can overlap (the constructor's and a later import's): only the newest one started is kept, so a slow early listing
    // taken before a bundle's images loaded never replaces a newer one.
    const generation = ++this.imageListings;
    let held: HeldImages;
    try {
      // The binding is awaited inside the try, so a store that will not open is this listing's failure, held the way a listing
      // that cannot read is. The callers that fire this without awaiting it (the constructor, the tab's focus) then never face an
      // unhandled rejection, and a compile refuses with the reason instead of waiting on a listing that never lands.
      await this.assets.ready();
      held = { records: await assetRecordsOf(this.assets.artifactFs()) };
    } catch (failure) {
      held = { failure };
    }
    // A superseded listing neither replaces the images nor moves the version: only the listing this session kept says the images
    // have been listed again, so a slow early listing that lands late does not make every view re-list what a newer one read.
    if (generation !== this.imageListings) return;
    this.heldImages = held;
    // The images have been listed again, so they can have changed: the views that show them read the
    // version this moves and list them again (media/hooks.ts). A keystroke does not list them.
    this.assetVersion += 1;
    this.bump();
  }

  /**
   * The version of the project's images.
   *
   * It moves when the images have been listed again, which is when they can have changed: the open,
   * an import, a folder attached, a settle, an export asked for (`exportsReady`, which lists before
   * each compile), and the tab coming back to the front (`watchForAssetChanges`). A view that shows
   * the images lists them again when this moves, so it does not list them on every change of the
   * session (media/hooks.ts).
   */
  assetsVersion(): number {
    return this.assetVersion;
  }

  /**
   * Lists the project's images again when the tab comes back to the front.
   *
   * The images are listed when they can have changed — the open, an import, a folder attached, a
   * settle, an export asked for — and a picture put into the project's folder from outside the app is
   * one more way they can have changed: the writer drops the file into the folder with another
   * program and comes back. The tab's focus is that moment, so the listing is then, and nowhere else:
   * a keystroke does not list the folder.
   *
   * The listeners are installed for every session, whatever its folder, so a folder attached later is
   * refreshable from the moment it exists; until then the handler returns without listing, because a
   * project without a folder has no images to pick up from outside the app. The listener is one for
   * the session, and the returned function lets go of it.
   */
  private watchForAssetChanges(): () => void {
    const page = window;
    const visibility = document;
    // A hidden tab coming to the front fires the window's focus and the document's visibilitychange for the same moment. One
    // moment asks for one listing, so the first signal of it is taken and the ones that follow are let through to nothing. The
    // platform does not promise to post the two in the same task, so the latch is not cleared on the next macrotask: it re-arms on
    // every signal and holds for a moment after the last of them, and one moment costs one listing however it arrives.
    let listing = false;
    let latch: ReturnType<typeof setTimeout> | null = null;
    const listAgain = (): void => {
      if (!this.assets.hasFolder()) return;
      if (latch !== null) clearTimeout(latch);
      latch = setTimeout(() => {
        listing = false;
        latch = null;
      }, ASSET_LISTING_LATCH_MS);
      if (listing) return;
      listing = true;
      void this.refreshAssetRecords();
    };
    const whenVisible = (): void => {
      if (visibility.visibilityState === 'hidden') return;
      listAgain();
    };
    page.addEventListener('focus', listAgain);
    visibility.addEventListener('visibilitychange', whenVisible);
    return () => {
      page.removeEventListener('focus', listAgain);
      visibility.removeEventListener('visibilitychange', whenVisible);
      if (latch !== null) clearTimeout(latch);
    };
  }

  /**
   * The images for one compile: what the last listing read. A listing that failed, or one that has not finished, is a refusal of the
   * export (an `ApplyRefusal`, which the bus returns as a refusal, not as a defect in the apply), so no shot list is written without them.
   */
  private imagesForExport(): AssetRecords {
    if (this.heldImages === null) throw this.exportNotReady();
    if ('failure' in this.heldImages) {
      const reason = this.heldImages.failure instanceof Error ? this.heldImages.failure.message : String(this.heldImages.failure);
      throw new ApplyRefusal({
        code: 'io-error',
        message: t`the images of this project could not be listed (${{ error: reason }}), so no export was written`,
        correctiveHint: t`make sure the project folder can be read, then compile again`,
        target: 'export.compile',
      });
    }
    return this.heldImages.records;
  }

  /** The refusal of a compile that arrives before what it reads is ready: the images are not listed, or the exporter is still loading. */
  private exportNotReady(): ApplyRefusal {
    return new ApplyRefusal({
      code: 'io-error',
      message: t`the images of this project are still being listed, so no export was written`,
      correctiveHint: t`compile again in a moment, when the listing has finished`,
      target: 'export.compile',
    });
  }

  /**
   * The exporter, loaded on first use: its download holds the renderers, which nothing before the first compile needs. A folder attached
   * before it is loaded is already in the export store, so the first exporter lists `exports/` with the folder's files in it.
   */
  private loadExporter(): Promise<ExporterService> {
    // A download that failed is not kept, so the next compile asks for it again.
    this.exporterModule ??= import('./lazy-exporter.js').catch((error: unknown) => {
      this.exporterModule = null;
      throw error;
    });
    return this.exporterModule.then((module) => {
      this.exporterService ??= module.exporterFor(() => this.state, this.exports, this.assets, () => this.imagesForExport());
      return this.exporterService;
    });
  }

  /** The image references the open dropped because `assets/` does not hold their files, one line each (storyboard.md §2.2). */
  imageNotices(): readonly string[] {
    return this.imageDropNotes;
  }

  /**
   * Resolves when the exporter has listed `exports/`, and the project's images are listed again. A compile waits for it, because the
   * names it reserves come from that listing and the images it names come from the one just read.
   */
  async exportsReady(): Promise<void> {
    // The Ink story and the dialogue tables compile the containers' Ink, which needs the compiler (ink-compiler.ts).
    await requestInkCompilerFor(this.state);
    await this.refreshAssetRecords();
    await (await this.loadExporter()).ready();
  }

  /**
   * The Draft of a compile (exporter.md §4): what the same request would write and leave out, from the project as it is now. A read: no bus
   * command runs, so there is no gate, activity row or undo entry, and nothing is written to `exports/` or the compile log. A media format
   * renders in its plan, so its gates and counts are only as current as `exportsReady` (the Ink compiler, the image listing).
   */
  previewExport(request: ExportPreviewRequest): ExportPreview {
    if (this.exporterService === null) throw new Error('The exporter is not loaded yet: await session.exportsReady() first.');
    return this.exporterService.preview(request);
  }

  /**
   * The Proof of a compile (exporter.md §4): the file the same request would write, made by the compile's own plan and renderer, for a format
   * whose file is text; a binary format has none. A read, like `previewExport`: no bus command, gate, activity row or undo entry, and nothing is
   * written to `exports/` or the compile log.
   */
  async proofExport(request: ExportPreviewRequest): Promise<ExportProof> {
    return (await this.loadExporter()).proof(request);
  }

  /** Resolves when every queued export write has settled, so the bytes of a finished compile are in the store. */
  exportsIdle(): Promise<void> {
    return this.exporterService?.idle() ?? Promise.resolve();
  }

  async exportJobSettled(id: string): Promise<ExportJob> {
    return (await this.loadExporter()).settled(id);
  }

  /** The export jobs that failed, oldest first. An export that wrote nothing has its reason here. */
  exportFailures(): readonly EmitFailure[] {
    return this.exporterService?.failures() ?? [];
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
    // An exporter that was already made has listed `exports/` without the folder, so it is made again. One that was never loaded is
    // made, later, over the store the folder is already in. One whose load failed is tolerated here: the attach is done, and
    // `loadExporter` keeps no failed download, so the next compile loads it again.
    const loaded = this.exporterModule === null ? null : await this.exporterModule.catch(() => null);
    if (loaded !== null) this.exporterService = loaded.exporterFor(() => this.state, this.exports, this.assets, () => this.imagesForExport());
    await this.refreshAssetRecords();
    await this.exporterService?.ready();
    this.bump();
    // A check that waited for a folder's list (the project had no browser copy) runs now that the list is in.
    await this.checkImageReferences();
  }

  /* ------------------------------------------------------------------ *
   * Undo
   * ------------------------------------------------------------------ */

  /**
   * The most recent undo group's last digest, phrased for the Undo button; `null` when there is nothing to undo. The writer's own
   * typing is named by its scene, in the writer's words, and not by the log's sentence with its revision number.
   * The log keeps that sentence for the Activity panel.
   */
  undoLabel(): string | null {
    const groups = this.undo.groups();
    const last = groups[groups.length - 1];
    if (last === undefined) return null;
    const newest = this.log.entriesForGroup(last.id).at(-1);
    if (newest?.command === 'doc.write' && newest.issuedBy === 'user') {
      const title = newest.affected[0]?.title;
      return title === undefined ? t`your typing` : t`your typing in “${{ title: isolate(title) }}”`;
    }
    return this.summaryOf(last);
  }

  /** What a group did, in the words the activity log gives its last row, or the group's own label when it has no row. */
  private summaryOf(group: UndoGroup): string {
    const entries = this.log.entriesForGroup(group.id);
    return entries[entries.length - 1]?.summary ?? group.label;
  }

  /**
   * The group `undoLast` takes back: the newest in the undo store, or `null` when there is none. It is the only group that
   * can be undone (see `undoGroup`), so it is the only one the activity panel offers an Undo for.
   */
  newestUndoGroupId(): string | null {
    const groups = this.undo.groups();
    return groups[groups.length - 1]?.id ?? null;
  }

  /**
   * Undo the most recent group. Pending typing is saved first, so it becomes a group of its own and is undone in its turn
   * rather than being silently discarded.
   */
  async undoLast(): Promise<SessionUndoOutcome> {
    await this.saved();
    const newest = this.newestUndoGroupId();
    if (newest === null) return { kind: 'empty' };
    return this.undoNow(newest);
  }

  /**
   * Undo one group, but only the newest one: the Activity panel's Undo. An older group's compensations put a body back to
   * what it was before that change, which would also take back every edit made after it, and the bus does not re-base those
   * later snapshots (command-bus §5). So an older group is refused, with the reason, until the groups after it are undone.
   * Pending typing is saved first, as for `undoLast`, and that save can itself be the newest group. A group that has already
   * been undone is not there to undo. A turn's checkpoint is not undone here: `restoreBefore` takes it back.
   */
  async undoGroup(id: string): Promise<SessionUndoOutcome> {
    await this.saved();
    if (this.undo.group(id) === undefined) {
      return { kind: 'failed', message: alreadyUndone() };
    }
    if (this.newestUndoGroupId() !== id) {
      return { kind: 'failed', message: laterChangesFirst() };
    }
    return this.undoNow(id);
  }

  /**
   * "Restore to before this turn" (agent-harness §5, editor-engine §7): puts the project back as it was before the group `id`
   * was made. Every group made after it is taken back first, newest first, and then `id` itself, so each document and each
   * binder change returns in the order it was made, which is the only order in which a body snapshot is exact (command-bus
   * §5). Pending typing is saved first, and typing made after the turn is taken back with it, as the confirmation says.
   * Nothing older than `id` is touched.
   *
   * With `step`, the group itself is not taken back whole: the later groups go first as above, and then `step` runs the group's own
   * restore to before one step of it (`UndoStore.undoFrom`, through the agent session that knows the step), so the steps before it
   * stay. The group is then not in `undone`: it is still on the stack, with those steps.
   */
  async restoreBefore(id: string, step?: () => Result<UndoOutcome, CommandError>): Promise<RestoreResult> {
    try { await this.saved(); }
    catch {
      return { ok: false, message: t`The project could not be saved, so nothing was restored. Keep this tab open and retry the failed save before restoring again.`, undone: [] };
    }
    const groups = this.undo.groups();
    const at = groups.findIndex((group) => group.id === id);
    if (at === -1) return { ok: false, message: alreadyUndone(), undone: [] };
    const undone: string[] = [];
    for (const group of groups.slice(at).reverse()) {
      const live = this.undo.group(group.id);
      if (this.newestUndoGroupId() !== group.id || live === undefined || live.entries.length !== group.entries.length || live.entries.some((entry, index) => entry !== group.entries[index])) {
        return { ok: false, message: t`The project changed while restoring. Your newer changes were kept. Review the restore again.`, undone };
      }
      const held = live.entries.length;
      const taken = step !== undefined && group.id === id ? this.settleUndo(step()) : this.undoNow(group.id);
      if (taken.kind !== 'done') {
        const reason = taken.kind === 'failed' ? taken.message : t`a change could not be taken back`;
        const own = step !== undefined && group.id === id;
        // A group that fails keeps only what failed, so one that lost entries had part of it taken back, whatever `undone` holds.
        const partly = (this.undo.group(group.id)?.entries.length ?? 0) < held;
        const count = undone.length;
        const later = count === 0 ? '' : ` ${t`${plural(count, { one: '# later change was already taken back.', other: '# later changes were already taken back.' })}`}`;
        const some = partly ? ` ${own ? t`Part of the step was taken back too.` : t`Part of that change was taken back too.`}` : '';
        return {
          ok: false,
          message: own
            ? t`The restore stopped part way, because the step could not be taken back: ${{ reason }}.${{ later }}${{ some }} Nothing before the step was touched.`
            : t`The restore stopped part way, because a later change could not be taken back: ${{ reason }}.${{ later }}${{ some }} Changes made before that one were not touched.`,
          undone,
        };
      }
      if (step === undefined || group.id !== id) undone.push(group.id);
      try { await this.saved(); }
      catch {
        return { ok: false, message: t`Some changes were taken back in this tab, but they could not be saved. Keep this tab open and retry the failed save before restoring again.`, undone };
      }
    }
    return { ok: true, later: Math.max(0, undone.length - (step === undefined ? 1 : 0)), undone };
  }

  /**
   * Whether the checkpoint `id` (from the step `fromCallId` on, when given) can be taken back without the changes made after it.
   * Pending typing is saved first, so it is one of those changes; typing that could not be saved leaves nothing proved. The answer is `restorePlan`'s: `exact` only on a proof that the
   * target and every later group touch different nodes, and `with-later` for everything else, including anything it cannot read.
   */
  async restorePlanFor(id: string, fromCallId?: string): Promise<RestorePlan> {
    await this.autosave.flush();
    return this.planNow(id, fromCallId);
  }

  private planNow(id: string, fromCallId?: string): RestorePlan {
    const ancestorsOf = (nodeId: string): readonly string[] => {
      const chain: string[] = [];
      for (let at = nodeById(this.state, nodeId); at !== undefined && at.parentId !== null; at = nodeById(this.state, at.parentId)) chain.push(at.parentId);
      return chain;
    };
    const groups = this.undo.groups();
    const target = { groupId: id, ...(fromCallId === undefined ? {} : { fromCallId }) };
    // The planner proves independence against the undo stack and the activity log only. Typing a flush could not store (a revision
    // conflict, a failed write) is in neither, so while any document is still dirty the stack is not the whole truth and nothing is proved.
    if (this.autosave.dirtyDocIds().length > 0) {
      const at = groups.findIndex((group) => group.id === id);
      return { kind: 'with-later', undo: target, later: at === -1 ? [] : groups.slice(at + 1).map((group) => group.id).reverse(), blockedBy: [], overlap: [], reason: 'unknown' };
    }
    return restorePlan(groups, this.log.entries(), target, ancestorsOf, (error) => console.error('restorePlan defect', error));
  }

  /**
   * "Restore only this (keep your later edits)": takes back the checkpoint `id`, or its steps from `fromCallId` on, and nothing after it.
   * The plan is made again here, after the typing is saved, because the writer's edits since the dialog opened may now meet the change; if
   * it is no longer exact nothing is restored and the writer is told, since the full restore would take those edits back and they chose
   * not to. A compensation that fails is reported and stops there, with what was done kept, as `restoreBefore` does.
   */
  async restoreExact(id: string, fromCallId?: string): Promise<RestoreResult & { readonly kept: number }> {
    await this.autosave.flush();
    const plan = this.planNow(id, fromCallId);
    if (plan.kind !== 'exact') {
      const unsaved = this.autosave.dirtyDocIds().length > 0;
      return {
        ok: false,
        message: unsaved
          ? t`Some of your typing could not be saved yet, so nothing was restored and your edits are as they were. Try again once it is saved.`
          : refusalOf(plan, id),
        undone: [],
        kept: 0,
      };
    }
    // Counted here, after the flush has saved any pending typing as a group of its own and before a whole-turn restore takes the group off the stack.
    const kept = this.laterChangesAfter(id).length;
    const taken = fromCallId === undefined ? this.undoNow(id) : this.settleUndo(this.undo.undoFrom(id, fromCallId));
    if (taken.kind !== 'done') {
      const reason = taken.kind === 'failed' ? taken.message : t`a change could not be taken back`;
      return { ok: false, message: t`The restore stopped part way, because the change could not be taken back: ${reason}. Your later edits were not touched.`, undone: [], kept: 0 };
    }
    return { ok: true, later: 0, undone: fromCallId === undefined ? [id] : [], kept };
  }

  /** The changes a restore to before `id` would also take back: each later group, oldest first, in the words the log gives it. */
  laterChangesAfter(id: string): readonly string[] {
    const groups = this.undo.groups();
    const at = groups.findIndex((group) => group.id === id);
    return at === -1 ? [] : groups.slice(at + 1).map((group) => this.summaryOf(group));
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

  private undoNow(id: string): SessionUndoOutcome {
    return this.settleUndo(this.undo.undo(id));
  }

  /** What follows an undo of any kind: stored text moved, so the session's own-write record is cleared, and the change is saved. */
  private settleUndo(outcome: Result<UndoOutcome, CommandError>): SessionUndoOutcome {
    // An undo moves stored text without going through `writeDocument`, so no write this session made describes the
    // stored body any more. The editor's own-write test must not match one of them against the undone text (EditorPane).
    this.written.clear();
    this.scheduleSave();
    this.bump();
    if (!outcome.ok) {
      return { kind: 'failed', message: outcome.error.message };
    }
    const failed = outcome.value.failures[0];
    return failed === undefined ? { kind: 'done' } : { kind: 'failed', message: failed.message };
  }

  /* ------------------------------------------------------------------ *
   * Coherence (coherence.md §3, §6–§8)
   * ------------------------------------------------------------------ */

  /**
   * Gives the session its coherence file, as the lifecycle loaded and reconciled it. From now on the file is the state's own
   * copy: the bus's coherence commands change it in memory, and every change is saved through `port` (see `afterCommand`).
   */
  attachCoherence(loaded: { readonly file: CoherenceFile; readonly writable: boolean; readonly notices: readonly string[] }, port: CoherencePort): void {
    this.state.coherence = loaded.file;
    this.coherencePort = port;
    this.coherenceWritable = loaded.writable;
    this.coherenceNotices = loaded.notices;
    this.coherenceQueued = JSON.stringify(loaded.file);
    this.bump();
  }

  /**
   * The coherence file as the session holds it, or `undefined` when none is attached. The state carries the store's structural
   * type; every value in it came through `attachCoherence` or a scan, both of which hold a whole `CoherenceFile`, so the
   * downcast is to the type the value already is.
   */
  coherenceFile(): CoherenceFile | undefined {
    return this.state.coherence as CoherenceFile | undefined;
  }

  runRestoreCoherenceText(fallback: string | null): string | null {
    if (this.coherencePort !== null && !this.coherenceWritable) throw new Error(t`The findings file is read-only. Reopen the project with a readable findings file before restoring a run.`);
    if (this.coherencePort?.storedText !== undefined) return this.coherencePort.storedText();
    return fallback;
  }

  async acknowledgeRunRestore(text: string): Promise<void> {
    await this.coherencePort?.restored?.(text);
    this.coherenceQueued = null;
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

  /** What the findings tab reads about the file: attached, writable, what the load noticed, and the last save's failure. */
  coherenceStatus(): CoherenceStatus {
    return {
      attached: this.state.coherence !== undefined,
      writable: this.coherenceWritable,
      notices: this.coherenceNotices,
      saveFailure: this.coherenceSaves.getSnapshot().failure ?? this.coherenceFolderFailure,
      canRetrySave: this.coherenceSaves.getSnapshot().failure !== null && !this.persistence.isStopped(),
    };
  }

  /**
   * Queues a save when the coherence file has changed since it was last queued. A body write does not change it, so typing
   * never saves the file. The save runs after the ones before it and never throws: a failure is kept for the findings tab,
   * and the file counts as not queued again, so the next command of any kind (typing included) tries the save again.
   */
  private queueCoherenceSave(): void {
    // A stopped session writes nothing (persistence.ts): not the findings either, since another tab may hold newer ones.
    if (this.persistence.isStopped()) return;
    const port = this.coherencePort;
    if (port === null || this.state.coherence === undefined || !this.coherenceWritable) return;
    const signature = JSON.stringify(this.state.coherence);
    if (signature === this.coherenceQueued) return;
    this.coherenceQueued = signature;
    void this.coherenceSaves.enqueue(async () => {
      const file = this.coherenceFile();
      if (file === undefined) return null;
      try {
        await port.save(file);
        return null;
      } catch (error) {
        if (error instanceof CoherenceFolderError) {
          // The browser's copy was saved; the folder's was not, and the findings tab says why.
          this.coherenceFolderFailure = t`Your findings could not be saved to the folder: ${{ error: error.message }}`;
          if (this.coherenceQueued === signature) this.coherenceQueued = null;
          return null;
        }
        const message = error instanceof Error ? error.message : String(error);
        // Unless a newer file has been queued behind this one, the next change queues this file again.
        if (this.coherenceQueued === signature) this.coherenceQueued = null;
        return t`Your findings could not be saved in this browser: ${{ error: message }}`;
      }
    });
  }

  /**
   * The deterministic scan over the manuscript (coherence.md §5.1, §7 tool 15): the checks run, the findings are upserted and
   * the run is recorded. The scan appends derived state and is not a command (command-bus §9), so it changes no manuscript
   * text. A scope over the guard is refused until the writer approves it, which the caller passes as `approvedLargeScope`.
   */
  scanCoherence(options: ScanOptions): ToolResult<ScanData> {
    const file = this.coherenceFile();
    if (file === undefined) return { ok: false, code: 'no-file', message: t`No findings file is open for this project.` };
    // The scope and the checks are the writer's choice on the Findings tab, and default to the whole manuscript and every
    // check. The dialogue facts are the branch checks' input (coherence.md §5.1, dialogue-narrative.md §5), read here so a scan
    // of the open project always sees the containers as they are now.
    const params: Record<string, unknown> = { scope: options.scope ?? { mode: 'full' } };
    if (options.checks !== undefined) params['checks'] = [...options.checks];
    // The branch checks compile Ink, which needs the compiler loaded. A scan that cannot compile says so and runs nothing, rather than
    // reporting a project with no branch findings.
    const projected = options.withheld === undefined ? undefined : projectScanInput(this.state, file, options.withheld, options.scope);
    const view = projected?.state ?? this.state;
    let dialogue: ReturnType<typeof dialogueFactsOf>;
    try {
      dialogue = dialogueFactsOf(view);
    } catch (error) {
      if (!(error instanceof InkCompilerNotLoaded)) throw error;
      void requestInkCompiler();
      return { ok: false, code: 'ink-loading', message: t`The Ink compiler is still loading, so the dialogue checks cannot run yet. Run the scan again in a moment.` };
    }
    const result = scanTool(params, {
      state: view,
      file,
      excludedDocIds: projected?.excludedDocIds,
      now: new Date(),
      detector: countInEntries,
      approvedLargeScope: options.approvedLargeScope,
      dialogue,
      ...(excludedBy(options.withheld) === undefined ? {} : { isExcluded: excludedBy(options.withheld) }),
    });
    if (result.ok && result.file !== undefined) {
      this.state.coherence = result.file;
      this.afterCommand();
    }
    return result;
  }

  scanInFlight(): boolean {
    return this.scanController !== null;
  }

  cancelScan(): void {
    this.scanController?.abort();
  }

  harnessWorker(): HarnessWorkerHandle {
    if (this.persistence.isStopped()) throw new Error(t`The background preparation was cancelled.`);
    this.cpuWorker ??= createHarnessWorker();
    return this.cpuWorker;
  }

  async scanCoherenceAsync(options: ScanOptions, signal?: AbortSignal): Promise<ToolResult<ScanData>> {
    if (this.persistence.isStopped()) return { ok: false, code: 'closed', message: t`The project closed before the scan finished. Your findings are unchanged.` };
    const file = this.coherenceFile();
    if (file === undefined) return { ok: false, code: 'no-file', message: t`No findings file is open for this project.` };
    if (this.scanController !== null) return { ok: false, code: 'busy', message: t`A scan is already running. Wait for it to finish, or cancel it.` };
    if (this.coherenceReview.snapshot().kind === 'running') return { ok: false, code: 'busy', message: t`A review is running. Wait for it to finish before scanning.` };

    const controller = new AbortController();
    this.scanController = controller;
    this.bump();
    const onExternalAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    if (signal?.aborted === true) controller.abort();

    const scope = options.scope;
    const params: Record<string, unknown> = { scope: scope?.mode === 'doc' ? { mode: 'doc', docIds: [...scope.docIds] } : { mode: scope?.mode ?? 'full' } };
    if (options.checks !== undefined) params['checks'] = [...options.checks];
    const withheld = options.withheld === undefined ? undefined : new Set(options.withheld);
    const readPolicy = withheld === undefined ? undefined : this.harnessRuntime?.harness.readPolicy();
    try {
      if (controller.signal.aborted) return { ok: false, code: 'cancelled', message: t`The scan was cancelled. Your findings are unchanged.` };
      const signature = JSON.stringify(file);
      const capturedScope = params['scope'] as ScopeSpec;
      const projected = projectScanInput(this.state, file, withheld, capturedScope);
      const inputVersion = (input: typeof projected): string => JSON.stringify({
        manifest: input.state.manifest,
        documents: [...input.state.documents].map(([id, document]) => [id, document.revision]),
        excludedDocIds: input.excludedDocIds,
      });
      const version = inputVersion(projected);
      let outcome: ScanComputeOutcome;
      try {
        outcome = await this.harnessWorker().scan(
          { ...projected, params, ...(options.approvedLargeScope ? { approvedLargeScope: true } : {}) },
          controller.signal,
        );
      } catch {
        if (controller.signal.aborted) return { ok: false, code: 'cancelled', message: t`The scan was cancelled. Your findings are unchanged.` };
        return { ok: false, code: 'worker-unavailable', message: t`The scan could not run in the background. Nothing was written. Try again, or reopen the project in a browser with worker support.` };
      }
      if (controller.signal.aborted) return { ok: false, code: 'cancelled', message: t`The scan was cancelled. Your findings are unchanged.` };
      if (this.persistence.isStopped()) return { ok: false, code: 'closed', message: t`The project closed before the scan finished. Your findings are unchanged.` };
      if (JSON.stringify(this.coherenceFile()) !== signature) return { ok: false, code: 'stale', message: t`The findings changed while this scan ran. Run the scan again to see the current result.` };
      if (withheld !== undefined) {
        const live = this.harnessRuntime?.harness.withheld('coherence.scan');
        if (this.harnessRuntime?.harness.readPolicy() !== readPolicy || live === undefined || live.size !== withheld.size || [...withheld].some((id) => !live.has(id))) {
          return { ok: false, code: 'stale', message: t`The read rules changed while this scan ran. Run the scan again to see the current result.` };
        }
      }
      if (inputVersion(projectScanInput(this.state, file, withheld, capturedScope)) !== version) return { ok: false, code: 'stale', message: t`The project changed while this scan ran. Run the scan again to see the current result.` };
      if (!outcome.ok) return outcome;
      const result = publishScan(outcome, { state: this.state, file, now: new Date() });
      if (result.ok && result.file !== undefined) {
        this.state.coherence = result.file;
        this.afterCommand();
      }
      return result;
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
      this.scanController = null;
      this.bump();
    }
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
   * it is saved through the port like every other coherence change (see `queueCoherenceSave`).
   */
  applyCoherenceFile(file: CoherenceFile): void {
    this.state.coherence = file;
    this.afterCommand();
  }

  /**
   * Makes a folder a place the findings file is saved to, and writes the file into it now. Called when the writer saves the
   * project to a folder, so the folder's copy of the findings is current from then on. The write waits behind the saves queued
   * before it, so two writes to the file never run at once, and a file that is not writable is not written to a folder either.
   */
  async attachCoherenceFolder(root: DirectoryHandleLike): Promise<void> {
    if (this.persistence.isStopped()) return;
    const port = this.coherencePort;
    if (port === null || this.state.coherence === undefined || !this.coherenceWritable) return;
    const attached = this.coherenceSaves.enqueue(async () => {
      const file = this.coherenceFile();
      if (file === undefined) return null;
      try {
        await port.attachFolder(root, file);
        this.coherenceFolderFailure = null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.coherenceFolderFailure = t`Your findings could not be saved to the folder: ${{ error: message }}`;
      }
      return this.coherenceSaves.getSnapshot().failure;
    });
    await attached;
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

  private saveSources(): readonly SaveSource[] {
    const status = this.persistence.getStatus();
    const documentConflict = [...this.state.documents.keys()].some((id) => this.autosave.status(id).revisionConflict);
    return [
      { state: status === 'idle' ? 'saved' : status === 'writing' ? 'saving' : status, channel: 'project' },
      { state: documentConflict ? 'failed' : this.autosave.dirtyDocIds().length > 0 ? 'saving' : 'saved', channel: 'documents' },
      ...[this.coherenceSaves, ...(this.tasksHome_ === null ? [] : [this.tasksHome_.saveChannel]), ...this.appSaveChannels].map(channelSource),
    ];
  }

  /** The runtime store this project lives in: the agent's run log is kept beside it (agent-harness §5.1). */
  runtimeStore(): RuntimeStore {
    return this.runtime;
  }

  async captureRunBaseline(runId: string): Promise<void> {
    await (await this.runRecovery()).capture(runId);
  }

  async prepareRunRestore(runId: string): Promise<string> {
    return (await this.runRecovery()).prepare(runId);
  }

  async restoreRun(runId: string, expected: string, onRestored?: (groups: readonly string[]) => () => void): Promise<RestoreResult> {
    return (await this.runRecovery()).restore(runId, expected, onRestored);
  }

  private runRecovery(): Promise<RecoveryModule.RunRecovery> {
    if (this.recovery !== undefined) return this.recovery;
    let load: Promise<typeof RecoveryModule>;
    if (recoveryFailures === 0 || runRecoveryUrl === undefined) load = import('./run-recovery.js');
    else {
      const url = new URL(runRecoveryUrl, import.meta.url);
      url.searchParams.set('retry', String(recoveryFailures));
      load = import(/* @vite-ignore */ url.href) as Promise<typeof RecoveryModule>;
    }
    this.recovery = load.then(({ RunRecovery }) => new RunRecovery(this, this.persistence, this.undoRetention, (id) => { this.undoNow(id); }, this.registry)).catch((error: unknown) => {
      this.recovery = undefined;
      recoveryFailures += 1;
      throw error;
    });
    return this.recovery;
  }

  /**
   * Resolves when the store holds every change made so far, the agent's included, and refuses when it cannot: the agent writes a step's
   * record only after this, so the record means the step is on disk. Lighter than `settle`, which also reads the project's pictures.
   */
  async saved(): Promise<void> {
    await this.autosave.flush();
    await this.persistence.settle();
    await this.coherenceSaves.settled();
    await this.tasksHome_?.settled();
    await Promise.all(this.appSaveChannels.map((channel) => channel.settled()));
    const state = this.saveState();
    if (state === 'failed' || state === 'conflict') throw new Error('the project could not be saved');
  }

  /** Resolves when the store holds everything this session has done so far. */
  async settle(): Promise<void> {
    // The open loads a bundle's images before it settles, so the listing the exporter reads is taken after them (refreshAssetRecords).
    await this.refreshAssetRecords();
    await this.checkImageReferences();
    await this.autosave.flush();
    await this.persistence.settle();
    await this.coherenceSaves.settled();
    await this.tasksHome_?.settled();
    await Promise.all(this.appSaveChannels.map((channel) => channel.settled()));
  }

  /**
   * The open's image check (storyboard.md §2.2): an image reference whose file `assets/` does not hold is dropped, with one notice
   * per drop, and the save that follows writes the manifest without it. It runs once per session, at the first call that finds the
   * asset list authoritative: every open settles the session, which runs it, so the notices are on the session before any view
   * opens, and the storyboard's own call is then a no-op. A list that is not authoritative (no browser copy and no folder listed, or
   * a listing that failed) drops nothing and leaves the check to run when a later listing is (`attachFolder`).
   */
  async checkImageReferences(): Promise<void> {
    // After the check, a call only retries a backfill that failed (a later authoritative listing); one that ran is a no-op.
    if (this.imagesChecked) return this.backfillPictureRecords();
    await this.assets.ready();
    if (this.imagesChecked || !this.assets.listingAuthoritative()) return;
    this.imagesChecked = true;
    const notices = dropDanglingImages(this.state, this.assets.presentIds());
    if (notices.length > 0) {
      this.imageDropNotes = notices;
      this.persistence.schedule();
      this.bump();
    }
    await this.backfillPictureRecords();
  }

  /**
   * The open's backfill of the picture registry (pictures.md §6.2): every used picture whose file the listing holds gets a record in
   * `assets[]`, with its hash and size, written with the next save, the way the identifier and the language were back-filled. It runs
   * once per session, after the image check, against the same authoritative listing, so a dropped reference is never given a record.
   * A listing or read that fails costs the backfill, never the open: it is skipped, and the next call that finds the listing
   * authoritative (a settle, the storyboard opening, a folder attached) tries it again. It is marked done only when it has run.
   */
  private backfillPictureRecords(): Promise<void> {
    if (this.picturesBackfilled) return Promise.resolve();
    this.picturesBackfill ??= this.runPictureBackfill().finally(() => {
      this.picturesBackfill = null;
    });
    return this.picturesBackfill;
  }

  private async runPictureBackfill(): Promise<void> {
    let added: readonly string[];
    try {
      await this.assets.ready();
      if (!this.assets.listingAuthoritative()) return;
      const result = await backfillAssetRecords(
        this.state,
        { list: () => this.pictureListing(), readBytes: (path) => this.assets.readBytes(path) },
        new Date(),
      );
      added = result.created;
    } catch {
      // Nothing is lost: a picture without a record is still shown and exported, and the records are filled in by a later try.
      return;
    }
    this.picturesBackfilled = true;
    if (added.length === 0) return;
    this.persistence.schedule();
    this.bump();
  }

  /**
   * Records that the writer has a copy of the project as it stands: a bundle was just made, or the project was just opened.
   * `changedSinceExport` is measured from here.
   */
  markExported(): void {
    this.exportBaseline = this.contentSignature();
  }

  /**
   * Whether the project has changed since `markExported` last ran. `false` before the first mark, so a session nobody has
   * taken a baseline for is never nagged to export. Across a reload there is no baseline (the copy the browser holds is
   * not a copy the writer made), which is the limit of this check.
   */
  changedSinceExport(): boolean {
    return this.exportBaseline !== null && this.exportBaseline !== this.contentSignature();
  }

  /** What makes two states the same project for the export check: the manifest, every body and revision, and the findings. */
  private contentSignature(): string {
    const documents = [...this.state.documents.values()]
      .map((doc) => [doc.id, doc.revision, doc.body] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return JSON.stringify([this.state.manifest, documents, this.state.coherence ?? null]);
  }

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

  /**
   * Replaces the digests of the folder copy this session holds, after a save into its folder changed some of those files: the text and the
   * documents named stay as they were. A session with no folder copy has nothing to replace, so the call changes nothing.
   */
  setFolderDigests(digests: ReadonlyMap<string, string>): void {
    if (this.folderCopy === null) return;
    this.folderCopy = { ...this.folderCopy, digests: new Map(digests) };
  }

  /** The session log this session reads: the native project folder's `sessions.jsonl` when the session was given a `sessionLog`, and the runtime store's otherwise (project-format §4). */
  sessionLog(): Promise<SessionRecord[]> {
    return this.artifactSessions?.read() ?? readSessions(this.runtime, this.projectId);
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
        this.detachCoherenceFlush();
        this.scanController?.abort();
        this.cpuWorker?.dispose();
        this.cpuWorker = null;
        this.sourcePdfHost?.dispose();
        this.sourcePdfHost = null;
        this.harnessRuntime?.dispose();
        this.detachPendingKeep();
        if (this.pendingTimer !== null) clearTimeout(this.pendingTimer);
        this.pendingTimer = null;
        // The tab's focus signals are let go too, so a closed session does not list the project's images any more.
        this.detachAssetRefresh();
        this.transcriptionReviews.cancel();
        this.coherenceReview.dismiss();
        this.coherenceReview.stop();
        await attempt(() => this.coherenceReview.settled());
        await attempt(() => this.harnessRuntime?.imageStager.releaseAll());
        await attempt(() => this.autosave.flush());
        await attempt(() => this.persistence.settle());
        await attempt(() => this.coherenceSaves.settled());
        await attempt(() => this.tasksHome_?.settled());
        for (const channel of this.appSaveChannels) await attempt(() => channel.settled());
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
          this.onClosed?.();
        }
      }
    });
  }
}

/**
 * The mention counts of one body against the codex, for a scan: the codex's own detector, run over the text, with the spellings
 * the body adds (a screenplay's cue names). A scan has no per-document cache of its own, so it counts here.
 */
function countInEntries(body: string, entries: readonly CodexEntry[], terms: readonly DocumentTerm[] = []): ReadonlyMap<string, number> {
  return countMentions(body, compileCodex(entries), terms);
}


/** A listing of the project's images that has finished, or the error it gave. */
type HeldImages = { readonly records: AssetRecords } | { readonly failure: unknown };
