/**
 * The agent controller: one per open project. It runs a turn on the harness's agent session, folds the turn's events into
 * views (agent-model.ts), holds the decision the loop is waiting for, and carries each drafted scene to its editor's ghost
 * preview (agent-harness §8).
 *
 * ## The decision is the user's, and the loop waits for it
 *
 * `createAgentSession` asks `decide` for every card and does nothing until it is answered. `decide` parks the card here
 * and resolves when the panel or the ghost calls `answer`. Approval first saves the writer's typing, so the agent applies
 * to the text the writer sees (the revision backstop still guards the rest, command-bus §6).
 *
 * ## Approval needs each draft on screen
 *
 * Prose is never applied without a preview (agent-harness §8). A pending card that drafts a scene can be approved only once
 * the draft has been on screen in its scene while the card was shown. The ghost region belongs to one open document, so a
 * plan that drafts several scenes is approved once each has been shown in turn; a draft not yet shown is written out in the
 * card (`draftCheckOf`). A scene is on screen only while its editor is shown, so the corkboard does not count.
 *
 * ## The ghost
 *
 * A drafted scene reaches the editor as a `ghost` event that names the scene as the model wrote it. `documentIdFor` resolves
 * the name the way the harness does, so the draft goes to the editor of the scene it will land in. Each open document has one
 * ghost region (editor-engine §8): the text is handed to the region of the draft's document when it is mounted, and that
 * document is opened first if it is not. Apply, Retry and Discard are the ghost's own callbacks, and they answer the decision
 * the loop is waiting on.
 *
 * ## Stop, steer and the queue
 *
 * Each turn has an `AbortController` of its own, and its signal rides in the turn's options. `stop` aborts it and answers a parked
 * card with Cancel, so a stopped turn ends exactly as a cancelled one does (agent-harness §2, "Stop and steer"). `steer` hands a note
 * to the running turn, which the model reads at its next request; a note the turn ends without delivering becomes the first queued
 * message. The queue holds messages typed while a turn ran: each is a future turn, started once the one before has settled, so no
 * two turns ever run at once (decisions.md: "An approved turn stays busy until it settles"). The queue is view state of this
 * controller: it is not project state, it is not undoable, and it never reaches the bus or the activity log.
 *
 * ## Background tasks
 *
 * A planner's plan that needs five or more model calls is offered to the background before any call is made (`beforeStage`): the
 * offer is parked here like a card, and the writer's answer is Run now, Run in background or Cancel. A plan sent to the background
 * becomes a task in the project's queue (task-queue.ts), the turn ends with a report that says so, and the writer can send the next
 * intent at once. The queue only stages. A ready task is reviewed from the Tasks list as a turn of its own (`reviewTask`): the
 * card, the ghost previews and the apply are the ordinary path, and no model call is made for a draft already held.
 *
 * ## Permission modes
 *
 * The mode (agent-harness §4) is the app's `agent.defaultMode` setting until the writer picks another for this panel; that pick is
 * the session override, held here and never saved. The loop reads it at each card, so a switch in the middle of a turn applies from
 * the next card. A card the mode approves never reaches `decide`: the loop applies it, and `beforeAutoApply` saves the writer's typing
 * first, as an approval here does. If the typing cannot be saved, the card is not applied: it is put to the writer with the reason, as a stale card is. Plan-only keeps the writes it refused, and "Switch to Ask and run this plan" sends them as a plan.
 *
 * ## Interrupted runs
 *
 * Every turn is logged ahead of its work in the runtime database (agent-harness §5.1). A run a reload, a crash or a closed tab left
 * unfinished is found marked interrupted when the project opens (lifecycle.ts), and the panel offers it as a card: Resume and Discard log.
 * Resume is the writer's click and nothing else: it can re-issue a paid model call. The log is checked against the project first, and a
 * write that did not land or a document that moved on is said by name instead of resuming. Discard log deletes the log and keeps the writes.
 *
 * ## Restore
 *
 * "Restore to before this turn" is the session's `restoreBefore`. It takes back every change made after the turn as well, so
 * the document ends where it was before the turn, and the confirmation says so.
 *
 * A turn has two axes. The project is restored as above, and every turn whose changes went with it is marked restored in the
 * agent's conversation, so the next prompt does not assume that work is there. The conversation is rewound apart from the project:
 * the turn and the ones after it stay in the panel, collapsed, and are no longer sent to the model. Both are the writer's action;
 * the agent has no tool for either. Conversation markers are retained with the session; live undo groups still belong to this tab.
 */

import { plural, select, t } from '@lingui/core/macro';
import type { GhostPreview } from '@caotang/editor/tiptap';
import type { ProfileView, TaskRole, ThinkingLevel, UsageTotals } from '@caotang/gateway';
import {
  checkMacro,
  docResolverFor,
  expandMacro,
  isMacroCommand,
  macroCommandName,
  macroIntent,
  parseSlash,
  resolveSlash,
  RUN_LOG_VERSION,
  structureDigest,
  summarizeRun,
  parseRunEvents,
  withheldAnywhere,
  backgroundCoherenceModel,
  reviewContextOf,
  reviewCostAt,
  excludedBy,
  withheldState,
  DEFAULT_ACTIVE_MS,
  PERMISSION_MODES,
  TRACE_REVIEWS,
  turnMarkerFields,
  type ContextConfig,
  type ContextComputeAsync,
  type ContextOverrides,
  type AgentAttachment,
  type RequestContextPreview,
  type LanguagePolicy,
  type AgentEvent,
  type AgentSession,
  type BudgetSpend,
  type Decision,
  type OfferAnswer,
  type PendingCard,
  type PermissionMode,
  type PlanStep,
  type PlanCardView,
  type PlanOffer,
  type PlanOfferReview,
  type BudgetMeter,
  type Goal,
  type GoalCheckpoint,
  type WriteScope,
  type RunLimits,
  type RunLogPort,
  type RunRecord,
  type ToolName,
  type TraceSink,
  type TraceInput,
  type TurnOptions,
  type TurnReport,
  type SubmitOptions as SessionSubmitOptions,
  unattendedPolicyProblem,
  createBudgetMeter,
  type UnattendedJob,
  type UnattendedJobOutcome,
  type MorningReport,
  type UnattendedPolicy,
} from '@caotang/harness';
import { computeReview, emptyCoherenceFile, emptyReviewCheckpoint, planReview, publishReview, reviewExecutionPlanOf, type CoherenceRun, type DeterministicCheckId, type ReviewCheckpoint, type ReviewComputed, type ReviewExecutionPlan, type ReviewPlan, type ScopeSpec } from '@caotang/coherence';
import { goalWatchOf, type GoalWatchView } from './goal-watch.js';
import { createMcpTransport } from '@caotang/mcp-client';
import { newId } from '@caotang/ids';
import { createRunLogPort, getRevision, nodeById, readRun, readRuns, rowHasRunBaseline, valueRetentionRoot, readAgentSessions, saveAgentSession, settleAgentSessionTurn, removeAgentSession, pruneAgentSessions, agentSessionReferences, appendGoalCheckpoint, checkpointReadable, goalRowReadable, createGoalRun, deleteGoalRun, markGoalsInterrupted, openGoalRecovery, readGoalRun, readGoalRuns, recordGoalIteration, resumeGoalRun, settleGoalRun, type AgentSessionRow, type AgentSessionTurnRef, type GoalRunRow, type SessionSummary } from '@caotang/store';
import { captureTextAnchor } from '@caotang/storyboard';

import { registerAgent } from './agent-registry.js';
import { downloadBytes } from './download.js';
import { activeAppDb } from './app-db.js';
import { folderArtifactFs, isSameFolder, type DirectoryHandleLike } from './fs-access.js';
import { folderWithPermission } from './folder-memory.js';
import { documentIdFor, draftCheckOf, newTurnRecord, reduceTurn, type DraftCheck, type GhostView, type TurnView, type TurnRecord } from './agent-model.js';
import { fixPlanFor } from './findings-model.js';
import { DEFAULT_AGENT_SETTINGS, type AgentSettings } from './settings.js';
import { requestInkCompilerFor } from './ink-compiler.js';
import type { ProviderService } from './providers.js';
import type { ProjectSession, RestoreResult } from './session.js';
import { textDigest, type RestorePlan } from '@caotang/bus';
import { TaskQueue, type TaskAgent, type TaskReviewRunner, type EnqueueResult } from './task-queue.js';
import { announcementFor, viewOf, type TaskView } from './task-model.js';
import { TaskStore, type TaskRecord, type TaskReviewReport } from './task-store.js';
import { bodyHash, effectiveMode, effectiveWhenDue, type AgentTask } from '@caotang/tasks';
import { TaskConsents } from './task-consents.js';
import { freezeDeep, reviewCallCap, type QueuedReviewApproval, type QueuedReviewPrepared, type QueuedReviewPreview, type QueuedReviewRoute } from './queued-review.js';
import type { ReviewChoice } from './coherence-review.js';
import type * as LazyHarness from './lazy-harness.js';
import { uiLocale } from '../i18n/format-locale.js';
import { isolate } from '@caotang/i18n';
import { contextNote, helpNote, restoreTarget, type CommandNote, type LineOutcome } from './slash-model.js';
import { commandArguments, expandSkillCommand, projectCommands, type ProjectCommand } from './project-commands.js';
import { currentEditorCaret } from './editor-selection.js';
import { initialAgentState, controllerTurn, stepAgentState, agentControllerTable, type AgentStateEvent, type ParkedOffer } from './agent-state.js';
import { groupUsage, type UsageGroup } from './usage-model.js';
import { contextChoices, copyContext } from './context-choices.js';
import { formatCount } from '../i18n/locale.js';
import { sessionSelectionMachine, type SessionSelection } from './agent-session-state.js';
import { saveChannelMachine, type SaveChannelState } from './save-channel.js';
import { projectSessionTurn, recordedSessionTokens, recentSessionTurns, sessionMarkdown, sessionPresentation, type SessionTurnPresentation } from './agent-session-model.js';
import { createWakeLockRequest, startUnattendedRun, type UnattendedRunHandle } from './unattended';

/** The agent loop's factories and the session's harness, a separate download that the first turn or task asks for (lazy-harness.ts). */
type HarnessModule = typeof LazyHarness;

/** The download is one request for the page: a later turn reuses it, and one that failed is asked for again. */
let harnessModule: Promise<HarnessModule> | null = null;
function loadHarnessModule(): Promise<HarnessModule> {
  harnessModule ??= import('./lazy-harness.js').catch((error: unknown) => {
    harnessModule = null;
    throw error;
  });
  return harnessModule;
}

/** How L6 words the time of a restore: the writer's own clock, as `HH:MM`. */
function localClockTime(epochMs: number): string {
  const at = new Date(epochMs);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/** The profile, model and thinking level whose limits a session's prompts are assembled with (context-assembly §5). */
interface LimitPins {
  readonly profileId: string;
  readonly model?: string;
  readonly thinking?: ThinkingLevel;
}

/** The pins of a role's resolution, or undefined when no profile exists. */
function pinsOf(resolved: { readonly profile: ProfileView; readonly model: string; readonly thinking?: ThinkingLevel } | undefined): (LimitPins & { readonly model: string }) | undefined {
  if (resolved === undefined) return undefined;
  return { profileId: resolved.profile.id, model: resolved.model, ...(resolved.thinking === undefined ? {} : { thinking: resolved.thinking }) };
}

/** Where a turn runs. The demo intents run on the built-in demo profile, whatever is active (context-assembly §6). */
export interface SubmitOptions {
  readonly contextOverrides?: ContextOverrides;
  readonly writerSkill?: SessionSubmitOptions['writerSkill'];
  readonly outsidePrompt?: SessionSubmitOptions['outsidePrompt'];
  /** External resources the writer attached to this turn, rendered in L7 as untrusted data. */
  readonly attachments?: readonly AgentAttachment[];
  readonly demo?: boolean;
  /** Deferred rows loaded for this turn before the planner's first request, besides the ones the active document preloads. */
  readonly preload?: readonly ToolName[];
  /** The spend an interrupted run had when it stopped: a resumed turn's meter starts from it, so the run's limits count what it already used. */
  readonly restoredSpend?: BudgetSpend;
  /** The task role the turn's model calls run under (provider-gateway §6). Default `chat`; a recurring task's turn runs under `background`. */
  readonly role?: TaskRole;
  /**
   * The permission mode this turn runs under in place of the panel's, for the cards it shows. The caller has already taken the lowest
   * of the modes in play (`effectiveMode`), so this only ever lowers a turn; the panel's pick is not changed.
   */
  readonly mode?: PermissionMode;
  /** The most model calls this turn may make. A recurring task's `maxModelCalls`; it can only lower the setting's limit, never raise it. */
  readonly maxModelCalls?: number;
  /** Shows a card even for a single reversible step (`/plan`). It adds a card and nothing else: the mode and the rules decide it as they decide any card. */
  readonly forcePlan?: boolean;
  /** A plan the app built whose steps are all reads runs at once, with no card (a macro of reads). */
  readonly readsWithoutCard?: boolean;
  /** The turn's intent and outcome are never sent to a model (a macro run): the planner's conversation memory leaves it out. */
  readonly hiddenFromPlanner?: boolean;
  /** The slash command that started the turn (`draft`), which the report and the run log name. */
  readonly command?: string;
}

/**
 * A durable goal as recovery offers it (agent-harness §7.2). A goal whose tab died is `interrupted` and stays that way until the
 * writer resumes or discards it: nothing here restarts a run on its own.
 */
export interface GoalRecoveryView {
  readonly goalId: string;
  readonly watch: GoalWatchView | null;
  readonly outcome: string | null;
  /** The writer's words, from the stored checkpoint. */
  readonly intent: string;
  readonly status: 'running' | 'interrupted' | 'settled';
  /** The iteration the checkpoint was saved for. */
  readonly nextIteration: number;
  /** Turns the goal's iterations ran, as the record names them. */
  readonly turns: number;
  /** How the run ended, for a settled goal. */
  readonly reason: string | null;
  /** The stored checkpoint is not one this build can read: it is offered for discarding only. */
  readonly unreadable: boolean;
  /** Whether Resume is offered: an interrupted goal with a readable checkpoint. */
  readonly resumable: boolean;
  readonly note: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface GoalDraft {
  readonly id: number;
  readonly intent: string;
  readonly scope: ScopeSpec;
  readonly coherenceChecks: readonly DeterministicCheckId[];
}

/** A run the project was left with, as the panel's interrupted-run card shows it (agent-harness §5.1). */
export interface InterruptedRunView {
  readonly runId: string;
  readonly createdAt?: number;
  readonly feedback?: { readonly tone: 'error' | 'status'; readonly text: string } | null;
  readonly status?: RunRecord['status'];
  readonly outcome?: RunRecord['outcome'];
  readonly restorable?: boolean;
  readonly pending?: 'resume' | 'prepare' | 'restore' | 'export' | 'discard' | null;
  readonly cannotResume?: boolean;
  /** What the writer asked for. */
  readonly intent: string;
  /** Steps applied, and the steps of the plan the run was on. */
  readonly applied: number;
  readonly total: number;
  /** Raw usage for live locale formatting, an older formatted view, or `null` when the log holds none. */
  readonly spend: string | { readonly spend: BudgetSpend; readonly limits: RunLimits } | null;
  /** Whether Resume is offered. */
  readonly resumable: boolean;
  /** Why it is not, or what to know before resuming, as a sentence. */
  readonly note: string | null;
  /**
   * The run's applied/total/spend detail has not been read yet (#588): a settled run lists from its row alone, and the
   * event stream is read on demand for the cards in view, never serially for every retained run at load.
   */
  readonly detailPending?: boolean;
}

/** A message the writer typed while a turn ran. It is a future turn: it starts once the turn before it has settled. */
export interface QueuedMessage {
  readonly id: string;
  readonly intent: string;
  readonly options: SubmitOptions;
  /** A steering note the running turn ended before delivering, moved here so it is not lost. */
  readonly fromUndeliveredNote?: boolean;
}

/** A note sent to the running turn that has not reached the model yet. */
export interface PendingNote {
  readonly noteId: string;
  readonly text: string;
  /** Where it lands: the next model call, or after the decision of the card that waits. */
  readonly lands: 'next-model-call' | 'after-decision';
}

/** What `steer` did with a note. */
export type SteerResult = 'sent' | 'card-waiting' | 'idle' | 'refused';

/** The plan the writer is asked about before it is staged, and what the Run in background button may do. */
export interface OfferView {
  readonly offer: PlanOffer;
  /** Why the plan cannot go to the background in this browser, in a sentence, or `null` when it can. */
  readonly unavailable: string | null;
  /** Why the last Run in background was refused, in a sentence, or `null`. */
  readonly error: string | null;
}

/** What the controller needs of the background queue beyond the project: a test stands in for the store and the clock. */
export interface BackgroundOptions {
  readonly store?: TaskStore;
  readonly locksAvailable?: () => boolean;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** A stored goal row as the panel offers it: the words from its checkpoint, and whether this build can resume it. */
function goalRecoveryView(row: GoalRunRow): GoalRecoveryView {
  const validRow = goalRowReadable(row);
  const readable = validRow && checkpointReadable(row.checkpoint, row.goalId);
  const checkpoint = readable ? row.checkpoint as GoalCheckpoint : null;
  const result = validRow ? row.result : undefined;
  return {
    goalId: row.goalId,
    watch: checkpoint === null ? null : goalWatchOf(checkpoint),
    outcome: result?.status ?? null,
    intent: checkpoint?.goal.intent ?? '',
    status: validRow ? row.status : 'interrupted',
    nextIteration: checkpoint?.nextIteration ?? 1,
    turns: Array.isArray(row.iterationRunIds) ? row.iterationRunIds.length : 0,
    reason: result === undefined ? null : `${result.status}: ${result.reason}`,
    unreadable: !readable,
    resumable: readable && row.status === 'interrupted',
    note: null,
    createdAt: Number.isFinite(row.createdAt) ? row.createdAt : 0,
    updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
  };
}

export interface AgentSnapshot {
  readonly sessionId: string;
  readonly sessionLoad: SessionSelection;
  readonly sessionSave: SaveChannelState;
  readonly sessionMemory: readonly { readonly role: TaskRole; readonly turns: number; readonly summary?: SessionSummary; readonly withheld: boolean }[];
  readonly summaryNotice: string | null;
  readonly conversationSessions: readonly (AgentSessionRow & { readonly tokens: number | null })[];
  readonly storedTurnIds: ReadonlySet<string>;
  readonly sessionUsage: { readonly totals: UsageTotals; readonly rows: readonly UsageGroup[] };
  readonly usageProfiles: readonly Pick<ProfileView, 'id' | 'name'>[];
  readonly phase: ReturnType<typeof initialAgentState>['kind'];
  /** Every turn this project has run in this visit, oldest first. */
  readonly turns: readonly TurnView[];
  /** The decision the loop is waiting for, or `null`. */
  readonly pending: PendingCard | null;
  /** A turn is running. The panel queues what the writer types meanwhile instead of starting another. */
  readonly busy: boolean;
  /** Stop is offered: a turn runs, or a card waits. */
  readonly stoppable: boolean;
  /** Stop was pressed and the turn has not settled yet. */
  readonly stopping: boolean;
  /** The runs this project was left with unfinished, oldest first. */
  readonly interrupted: readonly InterruptedRunView[];
  /** The durable goals this project holds, newest first: a run a reload or a closed tab abandoned is offered for an explicit resume. */
  readonly goals: readonly GoalRecoveryView[];
  /** The goal an action is under way for, or `null`. */
  readonly goalAction: 'running' | 'start' | 'resume' | 'discard' | null;
  readonly activeGoalId: string | null;
  readonly goalDraft: GoalDraft | null;
  readonly goalUnavailable: string | null;
  readonly runHistory: readonly InterruptedRunView[];
  readonly runHistoryLoad: { readonly kind: 'loading' | 'ready' } | { readonly kind: 'failed'; readonly message: string };
  readonly runCopyFailure: string | null;
  /** The messages typed while a turn ran, in the order they will run. */
  readonly queue: readonly QueuedMessage[];
  /** The queue waits instead of running, after a turn that stopped on a question or never ran. */
  readonly queuePaused: boolean;
  /** Notes sent to the running turn that it has not read yet. */
  readonly notes: readonly PendingNote[];
  /** A line for a screen reader's status region: what Stop, a note or the queue just did. Empty when there is nothing to say. */
  readonly announcement: string;
  /** The turns whose held plan has been sent, so it is offered once. */
  readonly heldRun: readonly string[];
  /** The permission mode in force (agent-harness §4). */
  readonly mode: PermissionMode;
  /** The modes the panel offers: `auto` is left out while Settings › Agent has it off. */
  readonly modes: readonly PermissionMode[];
  /** The name of the active provider, or `null` when none is active. */
  readonly providerName: string | null;
  /** Whether the active provider is the demo one, which answers only the demo intents. */
  readonly providerIsDemo: boolean;
  /** The drafts of the card the loop is showing: one for each drafted scene. */
  readonly ghosts: readonly GhostView[];
  /** What the pending card's drafts need before it can be approved, or `null` when no card waits. */
  readonly drafts: DraftCheck | null;
  /** Whether the pending card may be approved now: it is approvable, and every draft has been on screen. */
  readonly approvable: boolean;
  /** Why the last action did not go through, for the panel. `null` when there is nothing to say. */
  readonly message: string | null;
  /** The plan that waits for the writer to choose how it runs, or `null`. */
  readonly offer: OfferView | null;
  /** The project's background tasks, oldest first, as the project stood when the snapshot was made (`taskViews` reads it now). */
  readonly tasks: readonly TaskView[];
  /** What the last slash command said under the Intent box (help, a missing argument, the context), or `null`. */
  readonly command: CommandNote | null;
  /** The turns whose approved edits are still marked for review, with how many suggestions each has left (editor-engine §15). */
  readonly reviews: readonly ReviewView[];
}

/** One turn's suggestions that wait for the writer to keep or put back. */
export interface ReviewView {
  readonly turnId: string;
  readonly pending: number;
}

/** What one open editor holds marked, and the call that keeps or puts back a turn's suggestions in it. */
export interface ReviewHold {
  readonly views: readonly ReviewView[];
  resolve(turnId: string, mode: 'accept' | 'reject'): number;
}

/** An agent apply that landed in the store, as the editor pane is told about it so it can show the edit as marks. */
export interface AgentApply {
  readonly docId: string;
  /** The revision the editor asked about. */
  readonly revision: number;
  /** The id of the plan step that made the edit. The editor keeps it in its own map; no mark carries it. */
  readonly toolCallId: string;
}

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

/** What the panel says when the queue waits after a turn that stopped on a question. */
export function queuePausedText(): string {
  return t`The last turn stopped on a question. Answer it or choose Run the queue.`;
}

// Said without a pointer to the first-run card, which the writer can dismiss for good (settings firstRun), so it may not be on screen.
function noProviderText(): string {
  return t`No provider is active. Add one in Settings > Providers to use the agent.`;
}

export { agentFor } from './agent-registry.js';

export class AgentController {
  private turns: TurnRecord[] = [];
  private state = initialAgentState();
  private startupTrace: { at: number; from: AgentSnapshot['phase']; event: AgentStateEvent['type']; to: AgentSnapshot['phase'] }[] = [];
  private endTrace: Extract<TraceInput, { kind: 'turn.end' }> | null = null;
  /** The turn whose `turn.start` reached the trace last; the controller's rows for any other turn wait for theirs (#1032). */
  private tracedTurnId: string | null = null;
  private turnsStarted = 0;
  private queueSeq = 0;
  private announcement = '';
  private readonly runLog: RunLogPort;
  private runCopyWork: Promise<void> = Promise.resolve();
  private runCopyFailure: string | null = null;
  /**
   * The agent session one open panel keeps across turns (context-assembly §2, L6), one for each task role a turn has run under
   * (`SubmitOptions.role`; the chat conversation is the `chat` one): the loop's
   * `started` RecentTurn array lives in this session's closure, so two turns through one controller
   * share the prior turns and the next turn's assembled prompt carries them as L6. It is created on the
   * first turn of its role and never rebuilt: the profile, model and thinking level are the turn's own
   * (`TurnOptions`), so a provider switch keeps the conversation. Stored run projections seed a reopened or forked session;
   * per-turn state is cleared by `harness.endTurn` on every settlement, including cancellation and failure.
   */
  private sessions = new Map<TaskRole, AgentSession>();
  private readonly conversationAgents = new Map<string, Map<TaskRole, AgentSession>>();
  private selection: SessionSelection = { kind: 'unloaded' };
  private selectionRequest = 0;
  private sessionLoading: Promise<boolean> | null = null;
  private sessionWrites: Promise<void> = Promise.resolve();
  private drainingQueue = false;
  private turnSettled: Promise<void> = Promise.resolve();
  private sessionSave: SaveChannelState = { kind: 'idle', failure: null };
  private conversations: AgentSessionRow[] = [];
  private conversation: AgentSessionRow | null = null;
  private readonly presentations = new Map<string, SessionTurnPresentation>();
  private readonly sessionRunRows = new Map<string, RunRecord>();
  /** The durable goals this project holds, as recovery offers them. */
  private goals: readonly GoalRecoveryView[] = [];
  /** The meter a goal run shares across its iterations; the session's turns reserve from it while the run lasts. */
  private goalMeter: BudgetMeter | null = null;
  private goalScope: WriteScope | null = null;
  /** The goal a run is under way for, so no other turn starts beside it. */
  private goalRunning: string | null = null;
  private goalAbort: AbortController | null = null;
  private goalAction: 'start' | 'resume' | 'discard' | null = null;
  private goalActionId: string | null = null;
  private goalDraft: GoalDraft | null = null;
  private goalDraftSeq = 0;
  private goalLoadSeq = 0;
  private readonly runForTurn = new Map<string, string>();
  private readonly roleForTurn = new Map<string, TaskRole>();
  private readonly liveTurnIds = new Set<string>();
  private readonly hiddenTurnIds = new Set<string>();
  private summaryNotice: string | null = null;
  /**
   * The profile, model and thinking level the running turn of each role resolved to, so its session's prompts carry that model's
   * limits (context-assembly §5): the window the plan card warns against, and the price and output cap its cost reads. A role with
   * no turn running reads what it would resolve to now.
   */
  private readonly limitPins = new Map<TaskRole, LimitPins>();
  /** Names the current conversation's new turns; a switch selects its stored identity. */
  private sessionId = newId('cmd').slice('cmd_'.length);
  private letGoOfUsage: () => void = () => undefined;
  private usageCache: { revision: number; value: AgentSnapshot['sessionUsage'] } | null = null;
  /** The mode the writer picked for this panel over the setting's default. Not saved: a reload starts from the setting again. */
  private modeOverride: { readonly mode: PermissionMode } | null = null;
  private readonly heldRun = new Set<string>();
  /** The drafts of the card the loop is showing. Each is a value of its own, so a draft shown for an earlier card is never this one. */
  private ghosts: GhostView[] = [];
  /** The drafts that have been on screen in their scene while their card is shown. */
  private readonly previewed = new Set<GhostView>();
  /** Keys `${cardRevision}:${stepIndex}` of drafts whose diff the review view showed at the card's current revision (issue #75). */
  private readonly reviewedInDialog = new Set<string>();
  /** The documents whose editor is on screen now. A draft is on screen only in one of these. */
  private readonly visibleDocs = new Set<string>();
  private readonly editors = new Map<string, GhostPreview>();
  /** The text a scene's draft has streamed so far, by document, while the model writes it (agent-harness §8). */
  private readonly streams = new Map<string, string>();
  private message: string | null = null;
  /** The steps whose approved drafts have not reached the editor of their document yet, by document, in the order they land (editor-engine §15). */
  private readonly armed = new Map<string, string[]>();
  /** The turn each approved step belongs to, by step id. */
  private readonly appliedIn = new Map<string, string | null>();
  /** What the open editors in review mode hold marked, by document (ReviewSide.tsx). */
  private readonly reviewing = new Map<string, ReviewHold>();
  /** What the last slash command said under the Intent box. View state: never saved, never sent to a model. */
  private commandNote: CommandNote | null = null;
  private commandGeneration = 0;
  private readonly listeners = new Set<() => void>();
  private snapshotValue: AgentSnapshot;
  /** Lets go of the sweep's root for the drafts this controller holds (`attach` registers it). */
  private letGoOfRetention: () => void = () => undefined;
  /**
   * Whether the writer was told that the interrupted runs could not be checked; the check runs after every turn, so once is enough
   * until a check works again, which tells again if the log later stops being readable.
   */
  private runLogUnreadableTold = false;
  /** The number of the latest check of the interrupted runs, so a check that finishes after a newer one has started is dropped. */
  private loadSeq = 0;
  private runHistoryLoad: AgentSnapshot['runHistoryLoad'] = { kind: 'loading' };
  private readonly tasks: TaskQueue;
  private preparedReview: { readonly id: string; readonly approval: QueuedReviewApproval } | null = null;
  private preparedOfferApproval: QueuedReviewApproval | null = null;
  /** The parked offer's own steps and choices, owned by the controller: what is queued is what was offered, never a caller's copy. */
  private preparedOffer: { readonly steps: readonly PlanStep[]; readonly contextOverrides?: ContextOverrides } | null = null;
  private offerAnswer: { readonly held: ParkedOffer; readonly abort: AbortController } | null = null;
  /** The status each task had when the panel last heard of it, so only a change is announced. */
  private readonly taskStatus = new Map<string, TaskRecord['status']>();
  /** Opening and closing the queue run one after the other, so a panel that attaches twice reads the tasks once at a time. */
  private queueWork: Promise<void> = Promise.resolve();

  private get turn() { return controllerTurn(this.state); }
  private get actionBusy() { return (this.selection.kind === 'loading' && this.sessionLoading === null) || this.turn !== null || this.state.interrupted.some((run) => run.pending !== null && run.pending !== undefined); }
  private get busy() { return this.selection.kind === 'loading' || this.actionBusy || this.goalRunning !== null || this.goalAction !== null; }
  private get detached() { return this.state.kind === 'detached'; }
  private get stopping() { return this.state.kind === 'stopping' || (this.state.kind === 'detached' && this.state.from === 'stopping'); }
  private get pending() { return this.state.kind === 'parked-on-card' ? this.state.decision.pending : null; }
  private get resolveDecision() { return this.state.kind === 'parked-on-card' ? this.state.decision.resolve : null; }
  private get approving() { return this.state.kind === 'approving' ? this.state.approval : null; }
  private get offer() { return this.state.kind === 'parked-on-offer' ? this.state.offer : null; }
  private get turnAbort() { return this.turn?.owner ?? null; }
  private get meter() { return this.turn?.meter ?? null; }
  private get runningAgent() { return this.turn?.agent ?? null; }
  private get runningTurnId() { return this.turn?.turnId ?? null; }
  private get runMode() { return this.turn?.mode ?? null; }
  private get runCalls() { return this.turn?.calls ?? null; }
  private get intentForNextTurn() { return this.turn?.intent ?? null; }
  private get commandForNextTurn() { return this.turn?.command ?? null; }
  private get providerForNextTurn() { return this.turn?.provider ?? null; }
  private get queue() { return this.state.queue.messages; }
  private get queuePaused() { return this.state.queue.paused; }
  private get pendingNotes() { return this.state.notes.pending; }
  private get earlyNotes() { return this.state.notes.early; }
  private get interrupted() { return this.state.interrupted.filter((run) => (run.status === undefined || run.status === 'interrupted') && run.cannotResume !== true); }

  private move(event: AgentStateEvent): void {
    const previous = this.state;
    this.state = stepAgentState(previous, event);
    if (this.state === previous) return;
    const row = { at: this.clock(), from: previous.kind, event: event.type, to: this.state.kind };
    const turnId = this.runningTurnId ?? controllerTurn(previous)?.turnId ?? null;
    if (turnId === null) {
      this.startupTrace = this.busy ? [...this.startupTrace, row] : [];
      return;
    }
    // A turn that began while traces were off keeps no rows: dropping them is not holding the tail of an unrecorded turn (#1032).
    if (turnId !== this.tracedTurnId) return;
    for (const pending of [...this.startupTrace, row]) this.writeTrace({ kind: 'machine', turnId, machine: agentControllerTable.id, ...pending });
    this.startupTrace = [];
  }

  private writeTrace(record: TraceInput): void {
    try {
      this.traceSink()?.write(record);
    } catch {
      return;
    }
  }

  /** Keeps the project as the turn that just started found it, for a replay of it (§8.1). Off, nothing is kept. */
  private keepSnapshot(turnId: string): void {
    const trace = (this.providers as Partial<ProviderService>).trace;
    if (trace === undefined || !trace.enabled) return;
    trace.snapshots.keep(turnId, this.session.state);
  }

  traceMachine(record: Pick<Extract<TraceInput, { kind: 'machine' }>, 'machine' | 'subjectId' | 'from' | 'event' | 'to'>): void {
    this.writeTrace({ kind: 'machine', at: this.clock(), turnId: TRACE_REVIEWS, ...record });
  }

  constructor(
    private readonly session: ProjectSession,
    private readonly providers: ProviderService,
    /** The assembler's budgets, read at each turn so a change in Settings applies to the next one (context-assembly §3). */
    private readonly contextConfig: () => ContextConfig = () => ({}),
    /** Whether every tool is declared on every request, read at each request so Settings › Agent applies to the next one (agent-harness §3). */
    private readonly loadEveryTool: () => boolean = () => false,
    background: BackgroundOptions = {},
    /** The Agent settings, read at each card and turn so a change in Settings applies to the next one (agent-harness §4). */
    private readonly agentSettings: () => AgentSettings = () => DEFAULT_AGENT_SETTINGS,
    private readonly sessionLimits: () => { readonly days: number; readonly count: number } = () => ({ days: 30, count: 50 }),
  ) {
    this.tasks = new TaskQueue({
      projectId: session.projectId,
      store: background.store ?? new TaskStore(),
      agentFor: (task, sessionId, maxModelCalls) => this.agentForTask(sessionId, maxModelCalls, task),
      reviewFor: (task, sessionId) => this.reviewRunnerFor(task, sessionId),
      foregroundBusy: () => this.busy,
      callCap: (task) => task.recurringTaskId === undefined ? task.cap : Math.min(task.cap, this.agentSettings().budget.maxModelCalls ?? 8),
      ...(background.locksAvailable === undefined ? {} : { locksAvailable: background.locksAvailable }),
      ...(background.sleep === undefined ? {} : { sleep: background.sleep }),
    });
    const port = createRunLogPort(session.runtimeStore());
    this.runLog = { ...port, append: async (runId, events, patch) => {
      await port.append(runId, events, patch);
      for (const event of events) if (event.t === 'turn.start') {
        this.runForTurn.set(event.turnId, runId);
        if (this.goalRunning !== null) await recordGoalIteration(session.runtimeStore(), this.goalRunning, runId, this.clock());
        if (event.hiddenFromPlanner === true) this.hiddenTurnIds.add(event.turnId);
      }
      this.runCopyWork = this.runCopyWork.then(() => this.copyRunLogs(runId)).catch((error: unknown) => {
        this.runCopyFailure = t`The folder copy could not be written: ${{ reason: error instanceof Error ? error.message : String(error) }}. The browser’s run log is safe. Check folder access, then retry.`;
        this.bump();
      });
    } };
    this.tasks.subscribe(() => this.onTasksChanged());
    this.snapshotValue = this.buildSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The current snapshot. It changes identity only when something the panel shows has changed. */
  snapshot = (): AgentSnapshot => this.snapshotValue;

  /** Tells the subscribers the provider or another input changed, so the snapshot is read again. */
  refresh(): void {
    this.bump();
  }

  private bump(): void {
    this.snapshotValue = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }

  private buildSnapshot(): AgentSnapshot {
    const active = this.providers.active();
    const drafts = this.draftCheck();
    const ledger = this.providers.gateway.ledger;
    const readPolicy = this.sessions.size === 0 ? undefined : this.session.harness.readPolicy();
    if (this.usageCache?.revision !== ledger.revision) {
      this.usageCache = {
        revision: ledger.revision,
        value: {
          totals: ledger.sessionTotals(this.sessionId),
          rows: groupUsage(ledger.turnRows().filter((row) => row.sessionId === this.sessionId)),
        },
      };
    }
    return {
      sessionId: this.sessionId,
      sessionLoad: this.selection,
      sessionSave: this.sessionSave,
      sessionMemory: (['chat', 'drafting', 'background'] as const).map((role) => {
        const summary = this.conversation?.summaries?.[role];
        const refs = this.conversation?.turns.filter((ref) => ref.role === role) ?? [];
        const turns = refs.filter((ref) => ref.rewound !== true && this.presentations.get(ref.runId)?.hidden !== true).length;
        return { role, turns, ...(summary === undefined ? {} : { summary }), withheld: summary !== undefined && readPolicy !== undefined && summary.readPolicy !== readPolicy };
      }),
      summaryNotice: this.summaryNotice,
      conversationSessions: this.conversations.map((row) => ({ ...row, tokens: row.turns.reduce<number | null>((sum, ref) => {
        const tokens = recordedSessionTokens(this.sessionRunRows.get(ref.runId));
        return sum === null || tokens === null ? null : sum + tokens;
      }, 0) })),
      storedTurnIds: new Set(this.turns.filter((turn) => !this.liveTurnIds.has(turn.turnId)).map((turn) => turn.turnId)),
      sessionUsage: this.usageCache.value,
      usageProfiles: this.providers.gateway.profiles.list().map(({ id, name }) => ({ id, name })),
      phase: this.state.kind,
      turns: this.turns.map((turn) => {
        const ref = this.conversation?.turns.find((item) => this.presentations.get(item.runId)?.turn.turnId === turn.turnId);
        const marker = [...this.sessions.values()].map((agent) => agent.turnMarker(turn.turnId)).find((value) => value !== undefined);
        const fields = marker === undefined ? { rewound: ref?.rewound === true, ...(ref?.restoredAt === undefined ? {} : { restoredAt: ref.restoredAt }), ...(ref?.restoredFromStep === undefined ? {} : { restoredFromStep: ref.restoredFromStep }) } : turnMarkerFields(marker);
        return { ...turn, ...fields, restoredAt: fields.restoredAt ?? null, restoredFromStep: fields.restoredFromStep ?? null };
      }),
      pending: this.pending,
      busy: this.busy,
      stoppable: this.turn !== null || this.pending !== null || this.goalAbort !== null,
      stopping: this.stopping || this.goalAbort?.signal.aborted === true,
      interrupted: this.interrupted,
      goals: this.goals,
      goalAction: this.goalRunning !== null ? 'running' : this.goalAction,
      activeGoalId: this.goalRunning ?? (this.goalAction === 'start' || this.goalAction === 'resume' ? this.goalActionId : null),
      goalDraft: this.goalDraft,
      goalUnavailable: this.goalUnavailable,
      runHistory: this.state.interrupted,
      runHistoryLoad: this.runHistoryLoad,
      runCopyFailure: this.runCopyFailure,
      queue: this.queue,
      queuePaused: this.queuePaused,
      notes: this.pendingNotes,
      announcement: this.announcement,
      heldRun: [...this.heldRun],
      mode: this.mode(),
      modes: PERMISSION_MODES.filter((mode) => mode !== 'auto' || !this.agentSettings().lockAuto),
      providerName: active?.name ?? null,
      providerIsDemo: active?.kind === 'mock',
      ghosts: this.ghosts,
      drafts,
      approvable: this.pending !== null && this.pending.card.approvable && (drafts === null || drafts.blocked === null),
      message: this.message,
      offer: this.offer?.view ?? null,
      tasks: this.tasks.snapshot().map((task) => viewOf(task, this.session.state)),
      command: this.commandNote,
      reviews: [...this.reviewing.values()].flatMap((hold) => hold.views),
    };
  }

  /* ------------------------------------------------------------------ *
   * Turns
   * ------------------------------------------------------------------ */

  /**
   * Runs one turn for `intent`. One turn runs at a time. A turn with no provider to run on is refused with a message, and no
   * model call is made. A demo turn runs on the built-in demo profile, whichever profile is active.
   */
  async submit(intent: string, options: SubmitOptions = {}): Promise<TurnReport | null> {
    options = { ...options, contextOverrides: copyContext(options.contextOverrides) };
    const trimmed = intent.trim();
    if (trimmed === '') return null;
    // A turn about a dialogue container or a storyboard starts with that module's tools loaded (PRELOAD_BY_CONTEXT), so it
    // costs no search. The node is the one the writer has selected, which is the document the centre pane shows.
    const node = this.activeNode();
    return this.turnWith(trimmed, options, (agent, turn, loop) =>
      agent.submit(trimmed, {
        preload: [...new Set([...loop.preloadFor(node), ...(options.preload ?? [])])],
        ...turn,
        ...(options.forcePlan === true ? { forcePlan: true } : {}),
        ...(options.writerSkill === undefined ? {} : { writerSkill: options.writerSkill }),
        ...(options.outsidePrompt === undefined ? {} : { outsidePrompt: options.outsidePrompt }),
        ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
        ...(options.hiddenFromPlanner === true ? { hiddenFromPlanner: true } : {}),
      }),
    );
  }

  /* ------------------------------------------------------------------ *
   * Slash commands
   * ------------------------------------------------------------------ */

  /**
   * Runs a line the Intent box sent (agent-harness §2, "Slash commands"). A line that is not a command is a request, queued while a turn
   * runs. A command is resolved here, before any model call: it becomes the plan it names (a turn of its own, whose card is decided like
   * any other), a request the panel forced to a card (`/plan`), an answer shown under the box (help, a missing or ambiguous argument,
   * the context), or the restore the panel confirms. While a turn runs, the commands that would start a turn or restore one wait for it
   * to end, and the text is kept; help and the context are answered at once.
   */
  sendLine(text: string, supplied: Readonly<Record<string, string>> = {}, promptSelection?: string, contextOverrides?: ContextOverrides, attachments: readonly AgentAttachment[] = []): LineOutcome {
    const choices = copyContext(contextOverrides);
    const line = text.trim();
    if (line === '') return { kind: 'shown' };
    const commandGeneration = ++this.commandGeneration;
    this.commandNote = null;
    const parsed = parseSlash(line);
    const projectCommand = parsed === undefined ? undefined : this.commands().find((command) => command.name === parsed.name);
    if ((projectCommand === undefined && parsed?.name.startsWith('mcp-') === true) ||
      ((promptSelection !== undefined || Object.keys(supplied).length > 0) &&
        (projectCommand?.kind !== 'mcp' || promptSelection === undefined || promptSelection !== this.promptSelection(projectCommand)))) {
      this.commandNote = { kind: 'info', title: t`The prompt was not run. Review the server in Settings › MCP, then try again.`, lines: [] };
      this.bump();
      return { kind: 'kept' };
    }
    if (projectCommand !== undefined) return this.sendProjectCommand(projectCommand, line, supplied, choices, attachments);
    const resolved = resolveSlash(line, this.slashContext());
    const starts = resolved.kind === 'plan' || (resolved.kind === 'intent' && resolved.command !== undefined) || (resolved.kind === 'session' && resolved.action === 'restore');
    if (this.busy && starts) {
      this.commandNote = { kind: 'info', title: t`A turn is running`, lines: [t`Commands that start or restore a turn run between turns. Wait for this one to end or stop it, then send the line again.`] };
      this.bump();
      return { kind: 'kept' };
    }
    switch (resolved.kind) {
      case 'intent': {
        if (resolved.note !== undefined) this.commandNote = { kind: 'info', title: 'Sent as a request', lines: [resolved.note] };
        const options: SubmitOptions = { contextOverrides: choices, ...(attachments.length === 0 ? {} : { attachments }), ...(resolved.command === undefined ? {} : { command: resolved.command }), ...(resolved.forcePlan === true ? { forcePlan: true } : {}) };
        if (this.busy) this.enqueue(resolved.intent, options);
        else void this.submit(resolved.intent, options);
        this.bump();
        return { kind: 'sent' };
      }
      case 'plan':
        // An app-built plan makes no planner call, so it cannot carry the writer's attachments: the chips stay for the next request.
        void this.submitPlan(resolved.intent, resolved.plan, { command: resolved.command, contextOverrides: choices });
        return attachments.length === 0 ? { kind: 'sent' } : { kind: 'sent', attachmentsConsumed: false };
      case 'ask':
        this.commandNote = { kind: 'ask', title: resolved.message, lines: resolved.candidates ?? [] };
        this.bump();
        return { kind: 'kept' };
      case 'session': {
        if (resolved.action === 'help') {
          const help = helpNote(resolved.arg);
          this.commandNote = { ...help, lines: [...help.lines, ...this.commands().map((command) => `/${command.name} ${command.args.map((arg) => arg.hint).join(' ')} — ${command.description}`)] };
          this.bump();
          return { kind: 'shown' };
        }
        if (resolved.action === 'context') {
          // The preview is the chat session's, which needs the harness's download; the note appears under the box once it has loaded.
          void this.showContext(choices, commandGeneration, attachments);
          return { kind: 'shown' };
        }
        const target = restoreTarget(
          this.turns.map((turn) => ({
            turnId: turn.turnId,
            report: turn.report,
            checkpoint: turn.checkpoint !== null,
            stands: turn.checkpoint !== null && this.session.undo.group(turn.checkpoint.undoGroupId) !== undefined,
          })),
          resolved.arg,
        );
        if ('says' in target) {
          this.commandNote = { kind: 'info', title: target.says, lines: [] };
          this.bump();
          return { kind: 'kept' };
        }
        this.bump();
        return { kind: 'restore', turnId: target.turn.turnId, summary: target.turn.report?.summary ?? '' };
      }
    }
  }

  commands(): readonly ProjectCommand[] {
    const client = this.session.commandClient();
    const prompts = client?.settings().servers.flatMap((server) => server.enabled && client.healthOf(server.key)?.state !== 'configured' ? client.listPrompts(server.key) : []) ?? [];
    return projectCommands(this.session.skills().rows, this.session.macros(), prompts);
  }

  private sendProjectCommand(command: ProjectCommand, line: string, supplied: Readonly<Record<string, string>>, contextOverrides?: ContextOverrides, attachments: readonly AgentAttachment[] = []): LineOutcome {
    const keep = (title: string, missing?: string, values?: Readonly<Record<string, string>>): LineOutcome => {
      this.commandNote = { kind: 'ask', title, lines: [], ...(missing === undefined ? {} : { argument: { name: missing, line, ...(values === undefined ? {} : { values, ...(command.kind === 'mcp' ? { promptSelection: this.promptSelection(command) } : {}) }) } }) };
      this.bump();
      return { kind: 'kept' };
    };
    if (this.busy) return keep(t`A turn is running. Wait for it to end or stop it, then send the command again.`);
    if (command.kind === 'skill') {
      const row = command.row;
      if (row.review !== 'reviewed') return keep(t`Read and approve this skill in Skills, then send the command again.`);
      const node = this.activeNode();
      const caret = currentEditorCaret();
      const document = caret === null || caret.dirty ? undefined : this.session.state.documents.get(caret.docId);
      const selection = document === undefined || caret === null || caret.from === caret.to ? null : captureTextAnchor(document.body, caret.from, caret.to, document.revision);
      const expanded = expandSkillCommand(command, line, {
        ...(node === undefined || !this.session.state.documents.has(node.id) || withheldAnywhere({ rules: this.session.rulesNow() }, this.session.state).has(node.id) ? {} : { DOC: node.title }),
        ...(selection === null || selection === undefined || withheldAnywhere({ rules: this.session.rulesNow() }, this.session.state).has(caret!.docId) ? {} : { SELECTION: JSON.stringify({ doc: caret!.docId, ...selection }) }),
      });
      if (!expanded.ok) {
        const name = expanded.error.missing.slice(1);
        if (name === 'SELECTION' || name === 'DOC') return keep(t`Focus a document and select saved text in the editor, then send the command again.`);
        return keep(t`Add the missing argument to run this command.`, name);
      }
      void this.submit(expanded.value, { command: command.name, contextOverrides, writerSkill: { name: row.name, pin: row.skill.pin, body: expanded.value }, hiddenFromPlanner: true, ...(attachments.length === 0 ? {} : { attachments }) });
      this.commandNote = { kind: 'info', title: t`This command stays in the foreground so its skill restrictions or outside-text warnings are kept.`, lines: [] };
      this.bump();
      return { kind: 'sent' };
    }
    const args = commandArguments(line, command.args, supplied);
    if (args.missing !== undefined) return keep(t`Add the missing argument to run this command.`, args.missing, command.kind === 'mcp' ? args.values : undefined);
    if (command.kind === 'macro') {
      const values = Object.fromEntries(Object.entries(args.values).flatMap(([name, value]) => {
        const spec = command.macro.params.properties[name];
        if ((spec?.kind === 'integer' || spec?.kind === 'number') && !command.macro.params.required.includes(name) && value.trim() === '') return [];
        return [[name, spec?.kind === 'integer' || spec?.kind === 'number' ? Number(value) : spec?.kind === 'boolean' ? (value === 'true' ? true : value === 'false' ? false : value) : value]];
      }));
      const result = this.runMacro(command.macro.id, values, contextOverrides);
      // A macro replays a fixed plan without a planner call, so attachments are not consumed: the chips stay for the next request.
      return result.started ? (attachments.length === 0 ? { kind: 'sent' } : { kind: 'sent', attachmentsConsumed: false }) : keep(result.problem);
    }
    void this.runPrompt(command, args.values, contextOverrides, attachments);
    return { kind: 'sent' };
  }

  private promptSelection(command: Extract<ProjectCommand, { kind: 'mcp' }>): string {
    return JSON.stringify({ prompt: command.prompt, server: this.session.commandClient()?.serverFor(command.prompt.serverKey) });
  }

  private async runPrompt(command: Extract<ProjectCommand, { kind: 'mcp' }>, args: Record<string, string>, contextOverrides?: ContextOverrides, attachments: readonly AgentAttachment[] = []): Promise<void> {
    const client = this.session.commandClient();
    if (client === undefined) return;
    const abort = this.begin(t`Run the selected connected-server prompt.`, command.name);
    this.commandNote = { kind: 'info', title: t`Reading the connected-server prompt…`, lines: [] };
    this.bump();
    let text: string | undefined;
    try {
      const result = await createMcpTransport(client).readPrompt(command.prompt.serverKey, command.prompt.name, args, { signal: abort.signal });
      if (abort.signal.aborted || this.detached) return;
      text = result.messages.map((message) => `${message.role}:\n${(message.content as { readonly type: 'text'; readonly text: string }).text}`).join('\n\n');
    } catch (error) {
      this.commandNote = { kind: 'info', title: t`The prompt was not run. Review the server in Settings › MCP, then try again.`, lines: [error instanceof Error ? error.message : String(error)] };
    } finally {
      this.move({ type: 'finish', owner: abort, keepEarly: true });
      if (text === undefined) this.afterTurn(null);
      this.bump();
    }
    if (text === undefined) return;
    this.commandNote = {
      kind: 'prompt',
      title: t`Messages from ${{ serverName: command.prompt.serverName }}, not written by you`,
      lines: [],
      prompt: {
        command: command.name,
        serverName: command.prompt.serverName,
        name: command.prompt.name,
        text,
        ...(contextOverrides === undefined ? {} : { contextOverrides }),
        ...(attachments.length === 0 ? {} : { attachments }),
      },
    };
    this.bump();
  }

  /** Sends the connected-server prompt whose messages the writer just read in full. Opening the preview never sends anything. */
  confirmPrompt(): void {
    const note = this.commandNote;
    if (note?.kind !== 'prompt' || note.prompt === undefined || this.busy) return;
    const prompt = note.prompt;
    this.commandNote = { kind: 'info', title: t`This command stays in the foreground so its skill restrictions or outside-text warnings are kept.`, lines: [] };
    this.bump();
    void this.submit(t`Run the selected connected-server prompt.`, {
      command: prompt.command, hiddenFromPlanner: true,
      ...(prompt.contextOverrides === undefined ? {} : { contextOverrides: prompt.contextOverrides }),
      ...(prompt.attachments === undefined ? {} : { attachments: prompt.attachments }),
      outsidePrompt: { serverName: prompt.serverName, name: prompt.name, text: prompt.text },
    });
  }

  /** `/context`: what the next chat turn would send, as a note under the Intent box (agent-harness §2). */
  private async showContext(contextOverrides: ContextOverrides | undefined, generation: number, attachments: readonly AgentAttachment[] = []): Promise<void> {
    const running = this.busy;
    if (!running) {
      this.commandNote = { kind: 'context', title: t`Loading the context preview…`, lines: [] };
      this.bump();
    }
    let request: RequestContextPreview | null | undefined;
    try {
      request = running ? this.turns.find((turn) => turn.turnId === this.runningTurnId)?.requestContext : await this.previewRequest('', { contextOverrides, ...(attachments.length === 0 ? {} : { attachments }) });
    } catch {
      if (generation !== this.commandGeneration) return;
      this.commandNote = { kind: 'info', title: t`The context preview could not load.`, lines: [t`Run /context again to retry. No request was sent.`] };
      this.bump();
      return;
    }
    if (generation !== this.commandGeneration) return;
    if (!running && this.busy) return this.showContext(contextOverrides, generation, attachments);
    if (request === null || request === undefined) {
      if (running) {
        this.commandNote = { kind: 'context', contextRunning: true, title: t`Current request context`, lines: [t`No active planner request is available yet.`] };
      } else {
        this.commandNote = { kind: 'info', title: t`Context preview is unavailable.`, lines: [t`Choose a provider in Settings, then run /context again. No request was sent.`] };
      }
      this.bump();
      return;
    }
    this.commandNote = {
      ...contextNote({ promptTokens: request.meter.promptTokens, layers: request.preview.layers,
        dropped: request.preview.layers.flatMap((layer) => layer.drops.map((drop) => `${drop.label}: ${drop.text}`)) }),
      title: running ? t`Current request context` : t`The next request would send about ${{ tokens: formatCount(request.meter.promptTokens) }} tokens`, requestContext: request, contextRunning: running,
    };
    this.bump();
  }

  contextChoices() {
    return contextChoices(this.session.state, withheldAnywhere({ rules: this.session.rulesNow() }, this.session.state));
  }

  async previewRequest(intent: string, options: SubmitOptions = {}): Promise<RequestContextPreview | null> {
    const contextOverrides = copyContext(options.contextOverrides);
    const loop = await this.harnessLoop();
    const pinned = this.providers.resolveForRole?.('chat', 'plan');
    const profile = pinned?.profile ?? this.providers.active();
    if (profile === undefined) return null;
    return this.sessionFor('chat', loop).previewRequest(intent, {
      contextOverrides,
      ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
      preload: loop.preloadFor(this.activeNode()),
      ...(profile === undefined ? {} : { profileId: profile.id }),
      ...(pinned?.model === undefined ? {} : { model: pinned.model }),
      ...(pinned?.thinking === undefined ? {} : { thinking: pinned.thinking }),
    });
  }

  /** Clears what the last slash command said under the Intent box. */
  dismissCommandNote(): void {
    this.commandGeneration++;
    if (this.commandNote === null) return;
    this.commandNote = null;
    this.bump();
  }

  /** What a slash command reads of the project: the documents the agent may see, by title, and the saved export recipes. */
  private slashContext() {
    const state = this.session.state;
    return {
      // The rules are read from the session, not the harness, so a command resolves before the harness's download has been asked for.
      resolve: docResolverFor(state, withheldAnywhere({ rules: this.session.rulesNow() }, state)),
      recipes: (state.manifest.recipes ?? []).map((recipe) => ({ name: recipe.name, format: recipe.format })),
    };
  }

  trySubmit(intent: string, options: SubmitOptions = {}, plan?: { readonly steps: readonly PlanStep[] }):
    { readonly started: false } | { readonly started: true; readonly report: Promise<TurnReport | null> } {
    if (this.state.kind !== 'idle' || this.busy || this.sessionSave.failure !== null) return { started: false };
    return { started: true, report: plan === undefined ? this.submit(intent, options) : this.submitPlan(intent, plan, options) };
  }

  /**
   * A recurring task's plan as the plan of a turn of its own (agent-harness §12): checked and drafted as a planner's is, and its card
   * is the writer's. `options` carries the task's role, mode and call cap.
   */
  async submitPlan(intent: string, plan: { readonly steps: readonly PlanStep[] }, options: SubmitOptions = {}): Promise<TurnReport | null> {
    options = { ...options, contextOverrides: copyContext(options.contextOverrides) };
    return this.turnWith(intent, options, (agent, turn) =>
      agent.submitPlan(intent, plan, {
        ...turn,
        ...(options.forcePlan === true ? { forcePlan: true } : {}),
        ...(options.readsWithoutCard === true ? { readsWithoutCard: true } : {}),
        ...(options.hiddenFromPlanner === true ? { hiddenFromPlanner: true } : {}),
      }),
    );
  }

  /**
   * Runs a macro (extensibility.md §10): the writer's values go into its steps, and the plan that comes out is a turn of its own, named by
   * the macro. It is checked again here (`expandMacro` runs `checkMacro`), so a macro that no longer fits the tools is refused in words
   * and nothing starts. A macro that only reads runs at once; one that writes shows its card with every step, even a single reversible one, and
   * the card is decided like any other: the mode, the rules and the gate see these steps as they see a planner's.
   */
  runMacro(macroId: string, values: Record<string, unknown>, contextOverrides?: ContextOverrides): { readonly started: true } | { readonly started: false; readonly problem: string } {
    const macro = this.session.macros().find((candidate) => candidate.id === macroId);
    if (macro === undefined) return { started: false, problem: t`That macro is not in the project any more.` };
    if (this.busy) return { started: false, problem: t`A turn is running. Wait for it to end, or stop it, then run the macro.` };
    const plan = expandMacro(macro, values);
    if (!plan.ok) return { started: false, problem: plan.error.message };
    const checked = checkMacro(macro);
    if (!checked.ok) return { started: false, problem: checked.error.message };
    void this.submitPlan(macroIntent(macro), plan.value, {
      contextOverrides,
      command: macroCommandName(macro.slug),
      forcePlan: checked.value.risk !== 'read',
      readsWithoutCard: true,
      hiddenFromPlanner: true,
    });
    return { started: true };
  }

  /**
   * The run limits a turn is held to, from Settings › Agent (agent-harness §7.1): the limits the writer set on tokens, cost and steps,
   * and the time a turn may work (ten minutes unless the writer chose another). A limit left empty is not a run limit.
   */
  private runLimits(): RunLimits {
    const budget = this.agentSettings().budget;
    return {
      ...(budget.maxTokens === undefined ? {} : { maxTokens: budget.maxTokens }),
      ...(budget.maxCostUsd === undefined ? {} : { maxCostUsd: budget.maxCostUsd }),
      ...(budget.maxSteps === undefined ? {} : { maxSteps: budget.maxSteps }),
      maxActiveMs: budget.maxActiveMinutes === undefined ? DEFAULT_ACTIVE_MS : budget.maxActiveMinutes * 60_000,
    };
  }

  /** The permission mode in force. During a recurring-task turn this is the task's own effective mode (`runMode`); otherwise the writer's pick for this panel, or the setting's default. A locked `auto` reads as Ask. */
  mode(): PermissionMode {
    if (this.runMode !== null) return this.runMode;
    const settings = this.agentSettings();
    const mode = this.modeOverride?.mode ?? settings.defaultMode;
    return mode === 'auto' && settings.lockAuto ? 'ask' : mode;
  }

  /** The mode the app setting names, a locked `auto` read as Ask: the most a run that is not the writer's own pick may be given. */
  settingMode(): PermissionMode {
    const settings = this.agentSettings();
    return settings.defaultMode === 'auto' && settings.lockAuto ? 'ask' : settings.defaultMode;
  }

  /** Picks the mode for this panel. It applies from the next card, also in a turn that is running. Auto is refused while Settings has it off. */
  setMode(mode: PermissionMode): void {
    if (mode === 'auto' && this.agentSettings().lockAuto) {
      this.message = t`Auto is turned off in Settings › Agent.`;
      this.bump();
      return;
    }
    this.modeOverride = { mode };
    const modeKey = mode === 'plan-only' ? 'planOnly' : mode === 'accept-edits' ? 'acceptEdits' : mode;
    this.announcement = t`Mode: ${select(modeKey, {
        planOnly: 'Plan only',
        ask: 'Ask',
        acceptEdits: 'Accept edits',
        auto: 'Auto',
        other: 'Ask',
      })}. It applies from the next card.`;
    this.bump();
  }

  /**
   * "Switch to Ask and run this plan": the writes Plan only refused in a turn, sent as the plan of a turn of their own, in Ask. The plan is
   * checked and drafted as a planner's is, and its card is the writer's.
   */
  async runHeldPlan(turnId: string): Promise<TurnReport | null> {
    const turn = this.turns.find((entry) => entry.turnId === turnId);
    const held = turn?.report?.heldSteps;
    if (this.runningTurnId === turnId && turn?.report !== null) await this.turnSettled;
    if (turn === undefined || held === undefined || held.length === 0 || this.busy || this.heldRun.has(turnId)) return null;
    if (turn.report?.heldRequiresRestart === true) {
      this.message = t`This plan used skill instructions or outside text. Switch to Ask and start the original command or request again so its restrictions and warnings are kept.`;
      this.bump();
      return null;
    }
    this.heldRun.add(turnId);
    this.bump();
    // A macro's held plan stays the writer's: the retry is logged under the macro's command, so it is kept from the planner live and, if it is
    // interrupted, when it is resumed from the run log.
    const macro = isMacroCommand(turn.command ?? undefined) ? turn.command : null;
    const askMode = { mode: 'ask' as const };
    let previousMode = this.modeOverride;
    const report = await this.turnWith(turn.intent, macro === null ? {} : { command: macro }, (agent, options) => {
      previousMode = this.modeOverride;
      this.modeOverride = askMode;
      this.bump();
      return agent.submitPlan(turn.intent, { steps: held }, macro === null ? options : { ...options, hiddenFromPlanner: true });
    });
    if (report === null) {
      this.heldRun.delete(turnId);
      if (this.modeOverride === askMode) this.modeOverride = previousMode;
      this.bump();
    }
    return report;
  }

  /** Saves the writer's typing. False when it could not be written: the flush reports a failed write or a conflict rather than rejecting. */
  private async typingSaved(): Promise<boolean> {
    try {
      const reports = await this.session.autosave.flush();
      return !reports.some((report) => report.outcome === 'failed' || report.outcome === 'conflict');
    } catch {
      return false;
    }
  }

  /**
   * Saves the writer's typing before a card the mode approved applies, and lists the images again before a compile, as an approval does.
   * When either fails the card is not applied unattended: the reason is said here and returned, and the loop puts the card to the writer.
   */
  private async beforeAutoApply(card: PlanCardView): Promise<string | void> {
    let held: string | undefined;
    if (!(await this.typingSaved())) {
      held = t`Your typing could not be saved, so this card was not applied automatically. Approve it once your words are saved.`;
    } else if (card.steps.some((step) => step.tool.startsWith('export.compile'))) {
      try {
        await this.session.exportsReady();
      } catch {
        held = t`The project’s images could not be listed again, so this export was not applied automatically. Approve it to try again.`;
      }
    }
    if (held === undefined) {
      // A card the mode approved lands as an approved one does: its drafts are remembered by scene, so review marks can show it.
      this.armDrafts();
      this.clearGhosts();
      return;
    }
    this.message = held;
    this.bump();
    return held;
  }

  /** The drafts about to land are remembered by scene, so the editor of each can tell this store change from an undo or a restore. */
  private armDrafts(): void {
    for (const view of this.ghosts) {
      if (view.docId === null) continue;
      this.armed.set(view.docId, [...(this.armed.get(view.docId) ?? []), view.callId]);
      this.appliedIn.set(view.callId, this.runningTurnId);
    }
  }

  /** How many turns this controller has started. A queued message counts once it starts, never while it waits. */
  turnCount(): number {
    return this.turnsStarted;
  }

  /** The first selected node that still exists, or undefined: a deleted node may linger in view state. */
  private activeNode() {
    for (const id of this.session.view.selection) {
      const node = nodeById(this.session.state, id);
      if (node !== undefined) return node;
    }
    return undefined;
  }

  /**
   * "Fix with agent" on a finding (coherence.md §6.3): a turn whose plan is the finding's passage, rewritten. The plan is built
   * here, from the text as it stands, and the turn's card is decided like any other. Nothing is written until the writer approves.
   */
  async fixFinding(findingId: string): Promise<TurnReport | null> {
    const fix = fixPlanFor(this.session.state, this.session.coherenceFile(), findingId);
    if (typeof fix === 'string') {
      this.message = fix;
      this.bump();
      return null;
    }
    return this.turnWith(fix.intent, {}, (agent, turn) => agent.submitPlan(fix.intent, fix.plan, turn));
  }

  private begin(intent: string, command: string | null): AbortController {
    const owner = new AbortController();
    this.move({ type: 'begin', turn: { owner, agent: null, turnId: null, meter: null, mode: null, calls: null, intent, command, provider: null } });
    return owner;
  }

  /** Runs one turn on the active provider (or the demo's), with `start` as the turn's entry point. One turn runs at a time. */
  private async turnWith(
    intent: string,
    options: SubmitOptions,
    start: (agent: AgentSession, turn: TurnOptions, loop: HarnessModule) => Promise<TurnReport>,
    goalIteration = false,
  ): Promise<TurnReport | null> {
    if (this.actionBusy || this.sessionSave.failure !== null) return null;
    if (!goalIteration && (this.goalRunning !== null || this.goalAction !== null)) return null;
    let settle = (): void => {};
    this.turnSettled = new Promise<void>((resolve) => { settle = resolve; });
    this.message = null;
    this.announcement = '';
    this.turnsStarted += 1;
    const abort = this.begin(intent, options.command ?? null);
    this.bump();
    let report: TurnReport | null = null;
    let pinnedRole: TaskRole | null = null;
    try {
      if (this.selection.kind !== 'ready' && !(await this.loadSessions())) return null;
      await this.sessionWrites;
      if (this.sessionSave.failure !== null) return null;
      // The demo intents run on the built-in demo profile, whichever profile is active (context-assembly §6).
      // Every other turn runs under the 'chat' role unless the caller names one (provider-gateway §6). The role's profile, model and
      // thinking resolve once here and pin the session: a turn cannot change provider mid-flight, and the pinned id is what
      // the loop's capability reads (modelCaps/modelLimits) must see.
      const role = options.role ?? 'chat';
      // The session pins the destination its *planning* runs on (provider-gateway §6): a writer who routed the planning step
      // separately gets that destination here, and the turn's other steps resolve through the role's route without it.
      const resolved = options.demo === true ? undefined : this.providers.resolveForRole?.(role, 'plan');
      const profile: ProfileView | undefined =
        options.demo === true ? await this.providers.demoProfile() : (resolved?.profile ?? this.providers.active());
      if (profile === undefined) {
        this.message = noProviderText();
        return null;
      }
      // The dialogue tools compile Ink synchronously, so the compiler is loaded before the turn plans (ink-compiler.ts).
      await requestInkCompilerFor(this.session.state);
      this.move({ type: 'turn', owner: abort, patch: { provider: profile.name } });
      // One agent session per controller keeps `started` RecentTurn list across turns (context-assembly §2, L6).
      // The turn carries its own pins, so a provider switch between turns keeps the session; the per-turn state
      // (call cache, plan cache, undo group, loaded tools) is cleared by `harness.endTurn` after every
      // settlement, so a cancelled/refused/failed turn cannot leave its state behind in the shared session.
      const model = resolved?.model;
      const thinking = resolved?.thinking;
      this.session.setPictureVision(() => this.providers.gateway.modelCaps(profile.id, model).vision === true);
      // The harness and the agent loop are a separate download, made when the first turn starts (lazy-harness.ts).
      const loop = await this.harnessLoop();
      // A demo turn resolves no role, so its pins are the demo profile's alone.
      this.limitPins.set(role, pinsOf(resolved) ?? { profileId: profile.id });
      pinnedRole = role;
      // A session is kept for each role, so a turn under another role never carries the chat conversation or stamps its requests as chat.
      const agent = this.sessionFor(role, loop);
      const turn = this.turn;
      if (turn?.owner !== abort) return null;
      this.move({ type: 'ready', turn: { ...turn, agent, mode: options.mode ?? null, calls: options.maxModelCalls ?? null,
        meter: loop.createBudgetMeter(this.runLimits(), options.restoredSpend === undefined ? {} : { restored: options.restoredSpend }) } });
      this.bump();
      report = await start(
        agent,
        {
          signal: abort.signal,
          ...(options.contextOverrides === undefined ? {} : { contextOverrides: options.contextOverrides }),
          profileId: profile.id,
          ...(model === undefined ? {} : { model }),
          ...(thinking === undefined ? {} : { thinking }),
          ...(options.command === undefined ? {} : { command: options.command }),
        },
        loop,
      );
      return report;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.message = t`The turn stopped unexpectedly: ${{ error: reason }}`;
      return null;
    } finally {
      await this.sessionWrites;
      // The turn has settled, so the next one may start. Only the turn that set the per-turn fields clears them.
      const resolve = this.resolveDecision;
      this.retireApproval(this.approving?.token ?? null);
      this.dropOffer();
      this.clearGhosts();
      this.meter?.dispose();
      this.move({ type: 'finish', owner: abort });
      if (this.endTrace !== null) this.writeTrace({ ...this.endTrace, at: this.clock() });
      this.endTrace = null;
      resolve?.({ action: 'cancel' });
      // Between turns a role's prompts read what it would resolve to now, so a preview follows a change in Settings › Providers.
      if (pinnedRole !== null) this.limitPins.delete(pinnedRole);
      // The findings a turn's coherence tools wrote are saved with the turn, since no bus command reports them (coherence.md §3).
      this.session.coherenceChanged();
      // Usage and the request log are kept after every turn, so a closed tab loses at most the turn in flight.
      void this.providers.persist();
      this.afterTurn(report);
      void this.loadInterrupted();
      this.bump();
      settle();
    }
  }

  /**
   * What follows a settled turn (decisions.md: queued messages run one turn at a time). A note the turn ended without delivering
   * goes to the front of the queue as a message of its own. The queue then pauses after a turn that stopped on a question, or that
   * never ran, so it never piles writes on an unresolved failure; otherwise the next entry starts on a microtask, once `busy` is clear.
   */
  private emptyConversation(): AgentSessionRow {
    const at = this.clock();
    return { projectId: this.session.projectId, sessionId: newId('cmd').slice('cmd_'.length), formatVersion: 1, title: '', createdAt: at, updatedAt: at, active: true, turns: [] };
  }

  async loadSessions(): Promise<boolean> {
    if (this.selection.kind === 'ready') return true;
    if (this.sessionLoading !== null) return this.sessionLoading;
    if (this.selection.kind === 'loading') return false;
    const request = ++this.selectionRequest;
    this.selection = sessionSelectionMachine.step(this.selection, { type: 'load', request });
    this.bump();
    this.sessionLoading = (async () => {
      try {
        await this.readConversations();
        const row = this.conversations.find((item) => item.active) ?? this.conversations[0] ?? this.emptyConversation();
        await this.showConversation(row);
        this.selection = sessionSelectionMachine.step(this.selection, { type: 'loaded', request });
        return true;
      } catch (error) {
        const message = t`Sessions could not be loaded: ${{ reason: error instanceof Error ? error.message : String(error) }}. Your saved conversations have not been changed. Try again.`;
        this.selection = sessionSelectionMachine.step(this.selection, { type: 'failed', request, message });
        return false;
      } finally {
        this.sessionLoading = null;
        this.bump();
        if (this.selection.kind === 'ready' && this.queue.length > 0 && !this.queuePaused && !this.detached) queueMicrotask(() => void this.runNext());
      }
    })();
    return this.sessionLoading;
  }

  private async readConversations(): Promise<void> {
    const store = this.session.runtimeStore();
    const [rows, runs] = await Promise.all([readAgentSessions(store, this.session.projectId), readRuns(store, this.session.projectId)]);
    const known = new Set(rows.flatMap((row) => row.turns.map((ref) => ref.runId)));
    const legacy = new Map<string, AgentSessionRow>();
    for (const run of runs) {
      this.sessionRunRows.set(run.runId, run);
      if (run.status !== 'finished' && run.status !== 'failed') continue;
      if (known.has(run.runId)) continue;
      const projected = projectSessionTurn(run, await this.runLog.events(run.runId), (id) => this.providers.gateway.ledger.turnRowsOf(id));
      if (projected === null) continue;
      this.presentations.set(run.runId, projected);
      this.sessionRunRows.set(run.runId, { ...run, presentation: projected });
      this.runForTurn.set(projected.turn.turnId, run.runId);
      const match = /^(.*?)(?:\.(drafting|background))?\.turn-(\d+)$/.exec(projected.turn.turnId);
      const role: TaskRole = match?.[2] === 'drafting' ? 'drafting' : match?.[2] === 'background' ? 'background' : 'chat';
      this.roleForTurn.set(projected.turn.turnId, role);
      const sessionId = match?.[1] ?? run.runId;
      const row: AgentSessionRow = legacy.get(sessionId) ?? { projectId: this.session.projectId, sessionId, formatVersion: 1, title: run.intent.slice(0, 120), createdAt: run.createdAt, updatedAt: run.updatedAt, active: false, turns: [] };
      const nextTurn = { ...row.nextTurn };
      const next = Number(match?.[3]) + 1;
      if (Number.isSafeInteger(next) && next > 0) nextTurn[role] = Math.max(nextTurn[role] ?? 1, next);
      legacy.set(sessionId, { ...row, nextTurn, updatedAt: Math.max(row.updatedAt, run.updatedAt), turns: [...row.turns, { runId: run.runId, role }] });
    }
    for (const row of legacy.values()) {
      const existing = rows.find((item) => item.sessionId === row.sessionId);
      const nextTurn = { ...existing?.nextTurn };
      for (const role of ['chat', 'drafting', 'background'] as const) {
        const next = row.nextTurn?.[role];
        if (next !== undefined) nextTurn[role] = Math.max(nextTurn[role] ?? 1, next);
      }
      await saveAgentSession(store, { ...(existing ?? row), nextTurn, turns: [...(existing?.turns ?? []), ...row.turns] });
    }
    if (rows.length > 0 || legacy.size > 0) {
      await pruneAgentSessions(store, this.session.projectId, this.clock(), this.sessionLimits());
      this.conversations = await readAgentSessions(store, this.session.projectId);
    } else this.conversations = [];
    const retained = new Set(this.conversations.map((row) => row.sessionId));
    for (const id of this.conversationAgents.keys()) if (!retained.has(id)) this.conversationAgents.delete(id);
    const referenced = new Set(this.conversations.flatMap((row) => row.turns.map((ref) => ref.runId)));
    for (const [id, presentation] of this.presentations) if (!referenced.has(id)) {
      this.presentations.delete(id);
      this.runForTurn.delete(presentation.turn.turnId);
      this.roleForTurn.delete(presentation.turn.turnId);
      this.liveTurnIds.delete(presentation.turn.turnId);
    }
    for (const id of this.sessionRunRows.keys()) if (!referenced.has(id)) this.sessionRunRows.delete(id);
  }

  private async readSessionRecords(row: AgentSessionRow): Promise<TurnRecord[]> {
    for (const ref of row.turns) {
      if (this.presentations.has(ref.runId)) continue;
      const run = this.sessionRunRows.get(ref.runId);
      const presentation = run === undefined ? null : projectSessionTurn(run, await this.runLog.events(ref.runId), (id) => this.providers.gateway.ledger.turnRowsOf(id));
      if (presentation === null) throw new Error(t`A turn in this session could not be read. Keep its run log and try again from Activity.`);
      this.presentations.set(ref.runId, presentation);
      if (run !== undefined) this.sessionRunRows.set(ref.runId, { ...run, presentation });
      this.runForTurn.set(presentation.turn.turnId, ref.runId);
      this.roleForTurn.set(presentation.turn.turnId, ref.role);
    }
    return row.turns.map((ref) => this.presentations.get(ref.runId)!.turn);
  }

  private async showConversation(row: AgentSessionRow): Promise<void> {
    const turns = await this.readSessionRecords(row);
    const loop = row.turns.length === 0 ? null : await this.harnessLoop();
    this.conversation = row;
    this.sessionId = row.sessionId;
    this.summaryNotice = null;
    this.turns = turns;
    this.sessions = this.conversationAgents.get(row.sessionId) ?? new Map();
    this.usageCache = null;
    this.heldRun.clear();
    for (const turn of this.turns) this.heldRun.add(turn.turnId);
    if (loop !== null) {
      for (const role of new Set(row.turns.map((ref) => ref.role))) this.sessionFor(role, loop);
    }
  }

  private async persistSessionTurn(runId: string, turn: TurnRecord, hidden: boolean): Promise<void> {
    const current = this.conversation;
    if (current === null) return;
    const presentation = sessionPresentation(turn, hidden);
    const refs = current.turns.some((ref) => ref.runId === runId) ? current.turns : [...current.turns, { runId, role: this.roleForTurn.get(turn.turnId) ?? 'chat' }];
    const role = this.roleForTurn.get(turn.turnId) ?? 'chat';
    const row: AgentSessionRow = { ...current, title: current.title || turn.intent.slice(0, 120), updatedAt: this.clock(), active: true, turns: refs,
      nextTurn: { ...current.nextTurn, [role]: this.nextSessionTurn(role) } };
    this.presentations.set(runId, presentation);
    this.conversation = row;
    await this.session.persistence.settle();
    await settleAgentSessionTurn(this.session.runtimeStore(), row, runId, presentation);
    const saved = await readRun(this.session.runtimeStore(), runId);
    if (saved !== undefined) this.sessionRunRows.set(runId, saved);
    this.presentations.set(runId, presentation);
    this.conversation = row;
    await pruneAgentSessions(this.session.runtimeStore(), this.session.projectId, this.clock(), this.sessionLimits());
    this.conversations = await readAgentSessions(this.session.runtimeStore(), this.session.projectId);
  }

  private async sessionAction(work: () => Promise<AgentSessionRow>): Promise<void> {
    if (this.selection.kind !== 'ready' && !(await this.loadSessions())) return;
    if (this.busy || this.queue.length > 0 || this.sessionSave.failure !== null) return;
    const request = ++this.selectionRequest;
    this.selection = sessionSelectionMachine.step(this.selection, { type: 'load', request });
    this.bump();
    try {
      await this.sessionWrites;
      if (this.sessionSave.failure !== null) {
        this.selection = sessionSelectionMachine.step(this.selection, { type: 'loaded', request });
        this.bump();
        return;
      }
      await this.session.saved();
      const row = await work();
      await this.readConversations();
      await this.showConversation(row);
      this.selection = sessionSelectionMachine.step(this.selection, { type: 'loaded', request });
      this.announcement = t`Session opened. The manuscript has not changed.`;
    } catch (error) {
      const message = t`The session action could not finish: ${{ reason: error instanceof Error ? error.message : String(error) }}. Try again.`;
      this.selection = sessionSelectionMachine.step(this.selection, { type: 'failed', request, message });
    }
    this.bump();
  }

  async openSession(sessionId: string): Promise<void> {
    await this.sessionAction(async () => {
      const row = this.conversations.find((item) => item.sessionId === sessionId);
      if (row === undefined) throw new Error(t`That session is no longer available.`);
      const active = { ...row, active: true };
      await saveAgentSession(this.session.runtimeStore(), active);
      return active;
    });
  }

  async newSession(): Promise<void> {
    await this.sessionAction(async () => {
      const row = this.emptyConversation();
      await saveAgentSession(this.session.runtimeStore(), row);
      return row;
    });
  }

  async forkSession(turnId: string): Promise<void> {
    await this.sessionAction(async () => {
      const current = this.conversation;
      const at = current?.turns.findIndex((ref) => this.presentations.get(ref.runId)?.turn.turnId === turnId) ?? -1;
      if (current === null || at < 0) throw new Error(t`Only a saved, settled turn can be forked.`);
      let number = 1;
      let title: string;
      do {
        title = t`${{ title: current.title || t`New session` }} · fork ${{ number: formatCount(number++) }}`;
      } while (this.conversations.some((item) => item.title === title));
      const turns = current.turns.slice(0, at + 1).map((ref) => ({ ...ref, rewound: false }));
      const summaries: Partial<Record<TaskRole, SessionSummary>> = {};
      const loop = await this.harnessLoop();
      for (const role of ['chat', 'drafting', 'background'] as const) {
        const summary = current.summaries?.[role];
        const history = recentSessionTurns(this.turns, turns.filter((ref) => ref.role === role), this.presentations);
        if (summary !== undefined && loop.summaryPrefix(summary, history) !== undefined) summaries[role] = summary;
      }
      const row: AgentSessionRow = { ...this.emptyConversation(), title, turns, ...(Object.keys(summaries).length === 0 ? {} : { summaries }), forkedFrom: { sessionId: current.sessionId, turnSeq: at + 1 } };
      await saveAgentSession(this.session.runtimeStore(), row);
      return row;
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.sessionAction(async () => {
      await removeAgentSession(this.session.runtimeStore(), this.session.projectId, sessionId);
      this.conversationAgents.delete(sessionId);
      const rows = await readAgentSessions(this.session.runtimeStore(), this.session.projectId);
      const row = sessionId === this.sessionId ? rows.find((item) => item.active) ?? rows[0] ?? this.emptyConversation() : this.conversation ?? this.emptyConversation();
      const active = { ...row, active: true };
      await saveAgentSession(this.session.runtimeStore(), active);
      return active;
    });
    await this.loadInterrupted();
    await this.loadGoals();
  }

  async compactSession(role: TaskRole = 'chat', focus?: string): Promise<TurnReport | null> {
    if (this.queue.length > 0) return null;
    const focused = focus?.trim();
    const intent = focused ? t`Compact earlier conversation turns. Focus: ${{ focus: focused }}` : t`Compact earlier conversation turns.`;
    return this.turnWith(intent, { role }, async (agent, turn) => (await agent.compact(focused, turn)).report);
  }

  async editSessionSummary(role: TaskRole, text: string, expected: SessionSummary): Promise<boolean> {
    if (this.selection.kind !== 'ready' || this.actionBusy || this.queue.length > 0 || this.sessionSave.kind === 'writing' || this.sessionSave.failure !== null) return false;
    const agent = this.sessions.get(role);
    if (agent === undefined) return false;
    this.message = null;
    try {
      if (JSON.stringify(this.conversation?.summaries?.[role]) !== JSON.stringify(expected)) throw new Error(t`The summary changed while you were editing it. Read the current summary before replacing it.`);
      agent.editSummary(text);
      await this.sessionWrites;
      return this.sessionSave.failure === null;
    } catch (error) {
      this.message = t`The summary could not be changed: ${{ reason: error instanceof Error ? error.message : String(error) }}`;
      this.bump();
      return false;
    }
  }

  async exportSession(sessionId: string): Promise<void> {
    try {
      await this.sessionWrites;
      const row = this.conversations.find((item) => item.sessionId === sessionId);
      if (row === undefined) throw new Error(t`That session is no longer available.`);
      const turns = await this.readSessionRecords(row);
      downloadBytes(new TextEncoder().encode(sessionMarkdown(row, turns)), `session-${row.sessionId}.md`, 'text/markdown;charset=utf-8');
    } catch (error) {
      this.message = t`The session could not be exported: ${{ reason: error instanceof Error ? error.message : String(error) }}. Your saved session has not changed.`;
      this.bump();
    }
  }

  async retrySessionSave(): Promise<void> {
    if (this.busy || this.sessionSave.kind === 'writing') return;
    this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'enqueue' });
    this.bump();
    this.sessionWrites = this.sessionWrites.then(async () => {
      try {
        for (const turn of this.turns) {
          const runId = this.runForTurn.get(turn.turnId);
          if (runId !== undefined && turn.report !== null) await this.persistSessionTurn(runId, turn, this.presentations.get(runId)?.hidden ?? this.hiddenTurnIds.has(turn.turnId));
        }
        if (this.conversation !== null) await saveAgentSession(this.session.runtimeStore(), this.conversation);
        this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: null });
        this.message = null;
      } catch (error) {
        const failure = t`The conversation could not be saved: ${{ reason: error instanceof Error ? error.message : String(error) }}. Keep this tab open and try again.`;
        this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure });
      }
      this.bump();
    });
    await this.sessionWrites;
  }

  private persistConversationState(): void {
    const current = this.conversation;
    if (current === null) return;
    const turns = current.turns.map((ref): AgentSessionTurnRef => {
      const turnId = this.presentations.get(ref.runId)?.turn.turnId;
      const marker = turnId === undefined ? undefined : this.sessionOf(turnId)?.turnMarker(turnId);
      return marker === undefined ? ref : { runId: ref.runId, role: ref.role, ...turnMarkerFields(marker) };
    });
    this.conversation = { ...current, turns };
    const row = this.conversation;
    this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'enqueue' });
    this.sessionWrites = this.sessionWrites.then(async () => {
      await saveAgentSession(this.session.runtimeStore(), row);
      this.conversations = await readAgentSessions(this.session.runtimeStore(), this.session.projectId);
      this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: null });
      this.bump();
    }).catch((error: unknown) => {
      this.message = t`The conversation change could not be saved: ${{ reason: error instanceof Error ? error.message : String(error) }}. Keep this tab open and try again.`;
      this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: this.message });
      this.bump();
    });
  }

  private afterTurn(report: TurnReport | null): void {
    const stopped = report?.stop !== undefined;
    if (this.pendingNotes.length > 0) {
      const undelivered = this.pendingNotes.map(
        (note): QueuedMessage => ({ id: this.nextQueueId(), intent: note.text, options: {}, fromUndeliveredNote: true }),
      );
      this.move({ type: 'queue', messages: [...undelivered, ...this.queue] });
      this.move({ type: 'notes', pending: [] });
    }
    // A turn that stopped on a question, or never ran, holds the queue; a turn that went through (the answer to that question, say) lets it go.
    this.move({ type: 'queue', paused: (this.sessionSave.failure !== null || report === null || (report.status === 'failed' && report.askBack !== undefined)) && this.queue.length > 0 });
    if (stopped) {
      this.announcement =
        this.queue.length > 0 && !this.queuePaused
          ? t`Stopped by you. The next queued message runs now.`
          : t`Stopped by you.`;
    }
    else if (this.queuePaused) this.announcement = queuePausedText();
    if (this.queue.length > 0 && !this.queuePaused && !this.detached) queueMicrotask(() => void this.runNext());
  }

  private nextQueueId(): string {
    this.queueSeq += 1;
    return `queued-${this.queueSeq}`;
  }

  /* ------------------------------------------------------------------ *
   * Interrupted runs
   * ------------------------------------------------------------------ */

  /* ------------------------------------------------------------------ *
   * Durable goals (agent-harness §7.2)
   * ------------------------------------------------------------------ */

  private get goalUnavailable(): string | null {
    return typeof (globalThis as { navigator?: { locks?: { request?: unknown } } }).navigator?.locks?.request === 'function'
      ? null
      : t`Goal runs need Web Locks to prevent two tabs from running the same goal.`;
  }

  offerGoal(draft: Omit<GoalDraft, 'id'>): void {
    this.goalDraft = structuredClone({ ...draft, id: ++this.goalDraftSeq });
    this.bump();
  }

  clearGoalDraft(id: number): void {
    if (this.goalDraft?.id !== id) return;
    this.goalDraft = null;
    this.bump();
  }

  /**
   * Reads this project's goal records. An idle call marks any goal a closed tab or a crash left `running` as `interrupted`, which
   * is what makes recovery explicit: the record waits for the writer, and nothing starts a turn on its own. A store that cannot be
   * written leaves the rows as they are; the offer below still reads them.
   */
  async loadGoals(): Promise<void> {
    const seq = ++this.goalLoadSeq;
    const store = this.session.runtimeStore();
    let markFailed = false;
    if (this.goalUnavailable === null && this.goalRunning === null && this.goalAction === null) {
      try {
        await markGoalsInterrupted(store, this.session.projectId, this.clock());
      } catch {
        markFailed = true;
        // A read-only or stale store: the records are still read below, and no goal is resumed from one this build could not mark.
      }
    }
    let rows: readonly GoalRunRow[];
    try {
      rows = await readGoalRuns(store, this.session.projectId);
    } catch {
      if (seq !== this.goalLoadSeq) return;
      if (this.goals.length === 0) return;
      this.goals = [];
      this.bump();
      return;
    }
    let owners: ReadonlySet<string> | null = null;
    try {
      owners = new Set((await readAgentSessions(store, this.session.projectId)).map((row) => row.sessionId));
    } catch {
      owners = null;
    }
    const goals: GoalRecoveryView[] = [];
    for (const row of rows) {
      let view = goalRecoveryView(row);
      if (view.status === 'running' && markFailed) view = { ...view, note: t`The goal’s interruption could not be saved. Reopen the project to try again, or discard the goal record.` };
      if (view.resumable && owners === null) view = { ...view, resumable: false, note: t`The goal’s conversation could not be checked. Reopen the project to try again, or discard the goal record.` };
      else if (view.resumable && !owners?.has(row.sessionId)) view = { ...view, resumable: false, note: t`That goal’s conversation is no longer saved. Discard the goal record.` };
      if (view.resumable) for (const runId of row.iterationRunIds) {
        try {
          const summary = await this.goalIterationSummary(runId, row.checkpoint as GoalCheckpoint);
          if (summary.reservedCalls > 0) view = { ...view, note: t`A model call’s usage was not recorded. Any token, cost or active-time limits are treated as spent.` };
        } catch (error) {
          view = { ...view, resumable: false, note: error instanceof Error ? error.message : String(error) };
          break;
        }
      }
      goals.push(view);
    }
    if (seq !== this.goalLoadSeq) return;
    this.goals = goals.sort((a, b) => b.updatedAt - a.updatedAt);
    this.bump();
  }

  private async goalIterationSummary(runId: string, checkpoint: GoalCheckpoint) {
    const run = await readRun(this.session.runtimeStore(), runId);
    const summary = await this.summarizeLogged(runId);
    if (run?.projectId !== this.session.projectId || run.schema !== RUN_LOG_VERSION || run.cannotResume === true || summary === undefined || !summary.resumable) {
      throw new Error(summary?.note ?? 'The goal iteration log cannot be safely resumed.');
    }
    const parsed = parseRunEvents(await this.runLog.events(runId));
    if (!parsed.ok) throw new Error(parsed.detail);
    const ended = parsed.events.findLast((event) => event.t === 'turn.end');
    if (ended !== undefined && !checkpoint.iterations.some((iteration) => iteration.turnId === ended.turnId)) {
      throw new Error('A completed iteration has no saved goal checkpoint. Discard the goal record rather than repeating its work.');
    }
    if (parsed.events.some((event) => event.t === 'step.applied' && event.tool.startsWith('mcp__') && !checkpoint.iterations.some((iteration) => iteration.turnId === event.turnId))) {
      throw new Error(t`The goal iteration already completed an MCP action. Discard the goal record rather than repeating it.`);
    }
    return summary;
  }

  /**
   * Runs a goal from its first iteration, recording the checkpoint ahead of each one. It refuses while another turn or goal runs: a
   * goal run owns the panel until it settles, because it is the thing that decides what the next turn is for.
   */
  async startGoal(goal: Goal, options: { readonly approvedLargeScope?: boolean } = {}): Promise<void> {
    if (this.goalUnavailable !== null) {
      this.message = this.goalUnavailable;
      this.bump();
      return;
    }
    if (this.busy) {
      this.message = t`The agent is working on another turn. Start the goal when it has finished.`;
      this.bump();
      return;
    }
    this.goalAction = 'start';
    this.goalActionId = goal.id;
    const abort = new AbortController();
    this.goalAbort = abort;
    this.message = null;
    this.bump();
    try {
      if (!(await this.loadSessions()) || this.conversation === null) return;
      if (abort.signal.aborted) return;
      await saveAgentSession(this.session.runtimeStore(), this.conversation);
      if (abort.signal.aborted) return;
      await createGoalRun(this.session.runtimeStore(), {
        goalId: goal.id, projectId: this.session.projectId, sessionId: this.sessionId,
        checkpoint: { goal, approvedLargeScope: options.approvedLargeScope === true, iterations: [], results: [], nextIteration: 1, spend: { modelCalls: 0, promptTokens: 0, completionTokens: 0, estimatedTokens: 0, steps: 0, activeMs: 0 } }, at: this.clock(),
      });
      await this.loadGoals();
      await this.runGoal(goal, { signal: abort.signal, approvedLargeScope: options.approvedLargeScope === true });
    } catch (error) {
      this.message = t`The goal could not be saved, so it was not started: ${{ reason: error instanceof Error ? error.message : String(error) }}`;
      this.bump();
    } finally {
      await this.releaseGoalAction();
    }
  }

  /** The writer's explicit resume of an interrupted goal: the same goal, spending what it already spent. */
  async resumeGoal(goalId: string): Promise<void> {
    if (this.goalUnavailable !== null) {
      this.message = this.goalUnavailable;
      this.bump();
      return;
    }
    if (this.goalAction !== null) return;
    if (this.busy) {
      this.message = t`The agent is working on another turn. Resume the goal when it has finished.`;
      this.bump();
      return;
    }
    this.goalAction = 'resume';
    this.goalActionId = goalId;
    const abort = new AbortController();
    this.goalAbort = abort;
    this.message = null;
    this.bump();
    try {
      const recovery = await openGoalRecovery(this.session.runtimeStore(), goalId);
      if (abort.signal.aborted) return;
      if (recovery.kind !== 'offer' || recovery.row.status !== 'interrupted') {
        this.message = t`That goal can no longer be resumed.`;
        return;
      }
      const checkpoint = structuredClone(recovery.row.checkpoint as GoalCheckpoint);
      await this.sessionWrites;
      if (abort.signal.aborted) return;
      if (this.sessionSave.failure !== null) {
        this.message = this.sessionSave.failure;
        return;
      }
      const conversation = (await readAgentSessions(this.session.runtimeStore(), this.session.projectId)).find((row) => row.sessionId === recovery.row.sessionId);
      if (abort.signal.aborted) return;
      if (conversation === undefined) {
        this.message = t`That goal can no longer be resumed.`;
        return;
      }
      if (this.sessionId !== recovery.row.sessionId) {
        await saveAgentSession(this.session.runtimeStore(), { ...conversation, active: true });
        if (abort.signal.aborted) return;
        await this.readConversations();
        if (abort.signal.aborted) return;
        await this.showConversation(conversation);
        if (abort.signal.aborted) return;
      }
      const spend = { ...checkpoint.spend };
      let uncertainUsage = false;
      for (const runId of recovery.row.iterationRunIds) {
        const summary = await this.goalIterationSummary(runId, checkpoint);
        if (abort.signal.aborted) return;
        const logged = summary.restoredSpend;
        uncertainUsage ||= summary.reservedCalls > 0;
        for (const key of ['modelCalls', 'promptTokens', 'completionTokens', 'estimatedTokens', 'steps', 'activeMs'] as const) spend[key] = Math.max(spend[key], logged[key]);
        if (logged.costUsd !== undefined) spend.costUsd = Math.max(spend.costUsd ?? 0, logged.costUsd);
      }
      if (uncertainUsage) {
        const limits = checkpoint.goal.limits;
        if (limits.maxTokens !== undefined) {
          spend.promptTokens = Math.max(spend.promptTokens, limits.maxTokens - spend.completionTokens);
        }
        if (limits.maxCostUsd !== undefined) spend.costUsd = Math.max(spend.costUsd ?? 0, limits.maxCostUsd);
        if (limits.maxActiveMs !== undefined) spend.activeMs = Math.max(spend.activeMs, limits.maxActiveMs);
      }
      await resumeGoalRun(this.session.runtimeStore(), goalId, this.clock());
      const restored = { ...checkpoint, spend };
      await this.runGoal(checkpoint.goal, { checkpoint: restored, uncertainUsage, signal: abort.signal });
    } catch (error) {
      this.message = t`The goal could not be resumed: ${{ reason: error instanceof Error ? error.message : String(error) }}`;
    } finally {
      await this.releaseGoalAction();
    }
  }

  /** Throws a goal's record away. Its turns and what they wrote stay in the project; only the recovery offer goes. */
  async discardGoal(goalId: string): Promise<void> {
    if (this.goalAction !== null) return;
    this.goalAction = 'discard';
    this.bump();
    try {
      await deleteGoalRun(this.session.runtimeStore(), goalId);
    } finally {
      await this.releaseGoalAction();
    }
  }

  private async releaseGoalAction(): Promise<void> {
    if (this.goalAbort?.signal.aborted === true) this.announcement = t`The goal was stopped.`;
    this.goalAbort = null;
    this.goalAction = null;
    this.goalActionId = null;
    await this.loadGoals();
    if (this.queue.length > 0 && !this.queuePaused && !this.detached) queueMicrotask(() => void this.runNext());
  }

  /**
   * The run itself: one shared meter, the checkpoint saved ahead of every iteration, and one settled record at the end. A checkpoint
   * that cannot be saved ends the run before that iteration: the meter is never spent on work whose record was lost.
   */
  private async runGoal(goal: Goal, options: { readonly checkpoint?: GoalCheckpoint; readonly uncertainUsage?: boolean; readonly signal: AbortSignal; readonly approvedLargeScope?: boolean }): Promise<void> {
    const store = this.session.runtimeStore();
    const signal = options.signal;
    let meter: BudgetMeter | null = null;
    try {
      signal.throwIfAborted();
      const loop = await this.harnessLoop();
      signal.throwIfAborted();
      const recovered = options.checkpoint === undefined ? undefined : loop.recoverGoalVerifierCheckpoint(options.checkpoint);
      const checkpoint = recovered?.checkpoint;
      const uncertainUsage = options.uncertainUsage === true || recovered?.uncertainUsage === true;
      if (checkpoint !== undefined && (uncertainUsage || checkpoint !== options.checkpoint)) {
        await appendGoalCheckpoint(store, goal.id, { checkpoint, at: this.clock() });
        signal.throwIfAborted();
      }
      meter = loop.createBudgetMeter(goal.limits, checkpoint === undefined ? {} : { restored: checkpoint.spend });
      if (checkpoint !== undefined && goal.limits.maxModelCalls !== undefined && checkpoint.spend.modelCalls >= goal.limits.maxModelCalls) {
        meter.stop({ dimension: 'model-calls', limit: goal.limits.maxModelCalls, spent: checkpoint.spend.modelCalls });
      }
      if (checkpoint !== undefined && uncertainUsage) {
        const spend = checkpoint.spend;
        if (goal.limits.maxTokens !== undefined) meter.stop({ dimension: 'tokens', limit: goal.limits.maxTokens, spent: spend.promptTokens + spend.completionTokens });
        else if (goal.limits.maxCostUsd !== undefined) meter.stop({ dimension: 'cost', limit: goal.limits.maxCostUsd, spent: spend.costUsd ?? 0 });
        else if (goal.limits.maxActiveMs !== undefined) meter.stop({ dimension: 'active-time', limit: goal.limits.maxActiveMs, spent: spend.activeMs });
      }
      this.goalScope = goal.writeScope ?? { mode: 'full' };
      const agent = this.sessionFor('chat', loop);
      this.goalMeter = meter;
      this.goalRunning = goal.id;
      this.message = null;
      this.bump();
      const owner = this.sessionId;
      const state = this.session.state;
      const runMeter = meter;
      const ownershipFence = (): void => {
        if (this.detached || this.goalRunning !== goal.id || this.sessionId !== owner || this.session.state !== state) throw new Error('The goal no longer owns this project and conversation.');
        if (this.sessionSave.failure !== null) throw new loop.GoalVerifierPersistenceError('iteration');
      };
      const run = await loop.createGoalRunner().start(goal, {
        session: {
          ...agent,
          submit: async (intent, submitOptions) => {
            const report = await this.turnWith(intent, {}, (session, turn) => session.submit(intent, { ...turn, ...submitOptions, signal: turn.signal === undefined ? signal : AbortSignal.any([turn.signal, signal]) }), true);
            if (report === null) throw new Error(this.message ?? 'The goal iteration could not start.');
            return report;
          },
        },
        state,
        meter,
        signal,
        verifier: async (input, save, fence) => {
          const savedIteration = async (phase: 'prepared' | 'reserved'): Promise<number> => {
            const row = await readGoalRun(store, goal.id);
            if (row === undefined || !goalRowReadable(row) || !checkpointReadable(row.checkpoint, goal.id) || row.status !== 'running' || row.sessionId !== owner || row.projectId !== this.session.projectId) throw new loop.GoalVerifierPersistenceError('iteration');
            const saved = row.checkpoint as GoalCheckpoint;
            const pending = saved.pendingVerification;
            const iteration = saved.iterations.find(record => record.n === pending?.iteration);
            const runId = iteration === undefined ? undefined : this.runForTurn.get(iteration.turnId);
            if (pending === undefined || pending.phase !== phase || JSON.stringify(saved.goal) !== JSON.stringify(goal) || JSON.stringify(pending.input) !== JSON.stringify(input) || runId === undefined || !row.iterationRunIds.includes(runId)) throw new loop.GoalVerifierPersistenceError('iteration');
            try {
              const summary = await this.goalIterationSummary(runId, saved);
              if (summary.reservedCalls !== 0) throw new Error('The actor usage was not saved.');
            } catch {
              throw new loop.GoalVerifierPersistenceError('iteration');
            }
            return pending.iteration;
          };
          let iteration: number;
          try {
            iteration = await savedIteration('prepared');
          } catch (error) {
            if (signal.aborted) return { kind: 'cancelled' };
            throw error;
          }
          const port = loop.createGoalVerifierPort({
            gateway: this.providers.gateway,
            context: loop.createContextPort({ state, withheld: tool => this.session.harness.withheld(tool) }),
            meter: runMeter, signal,
            route: () => this.reviewRoute(),
            sessionId: owner, turnId: `${owner}.goal-${goal.id}.verify-${iteration}`,
            languages: () => this.languagePolicy(),
            fence: ownershipFence,
          });
          return port(input, async admission => {
            await save(admission);
            if (admission.phase === 'reserved') await savedIteration('reserved');
          }, fence);
        },
        checks: this.session.goalChecks(),
        ...(options.approvedLargeScope === undefined ? {} : { approvedLargeScope: options.approvedLargeScope }),
        ...(checkpoint === undefined ? {} : { checkpoint }),
        withheld: () => this.session.harness.withheldAnywhere(),
        recordCoherence: (file) => this.session.applyCoherenceFile(file),
        saveCheckpoint: async (checkpoint) => {
          await appendGoalCheckpoint(store, goal.id, { checkpoint, at: this.clock() });
          await this.loadGoals();
        },
        saveIteration: async (checkpoint, record) => {
          const runId = this.runForTurn.get(record.report.turnId);
          if (runId === undefined) throw new Error('The goal iteration has no durable run log.');
          await appendGoalCheckpoint(store, goal.id, { checkpoint, runId, at: this.clock() });
          await this.loadGoals();
        },
      });
      await settleGoalRun(store, goal.id, { status: run.status, reason: run.reason, at: this.clock() });
      this.announcement = run.reason;
    } catch (error) {
      const reason = signal.aborted ? t`The goal was stopped.` : error instanceof Error ? error.message : String(error);
      this.message = signal.aborted ? reason : t`The goal stopped unexpectedly: ${{ error: reason }}`;
      if (signal.aborted) this.announcement = reason;
      await settleGoalRun(store, goal.id, { status: signal.aborted ? 'cancelled' : 'failed', reason, at: this.clock() }).catch(() => undefined);
    } finally {
      this.goalMeter = null;
      this.goalScope = null;
      this.goalRunning = null;
      this.goalAbort = null;
      meter?.dispose();
      await this.loadGoals();
    }
  }

  /**
   * Reads the project's unfinished runs from the run log and checks each against the project as it stands. A run whose log could not be
   * written is not offered: it does not describe the run. A log this build cannot read is offered for discarding only.
   */
  async loadInterrupted(): Promise<void> {
    if (this.busy) return;
    this.runHistoryLoad = { kind: 'loading' };
    this.bump();
    const turns = this.turnsStarted;
    const seq = (this.loadSeq += 1);
    // A turn that has started since, a newer check, or a panel that has gone: what this check found is no longer the list to show.
    const superseded = (): boolean => this.busy || this.turnsStarted !== turns || this.loadSeq !== seq || this.detached;
    let rows: Awaited<ReturnType<RunLogPort['open']>>;
    let goalOwned: ReadonlySet<string>;
    try {
      rows = await this.runLog.open(this.session.projectId, { includeSettled: true });
      goalOwned = new Set((await readGoalRuns(this.session.runtimeStore(), this.session.projectId)).flatMap((goal) => Array.isArray(goal.iterationRunIds) ? goal.iterationRunIds : []));
    } catch (error) {
      if (!superseded()) {
        const reason = error instanceof Error ? error.message : String(error);
        this.runHistoryLoad = { kind: 'failed', message: t`Interrupted agent runs could not be checked: ${reason}` };
        this.bump();
      }
      // Said once, and never over a message the writer has not read yet, such as a turn's own result, nor over a turn that has begun.
      if (!superseded() && !this.runLogUnreadableTold && this.message === null) {
        this.runLogUnreadableTold = true;
        const reason = error instanceof Error ? error.message : String(error);
        this.message = t`Interrupted agent runs could not be checked: ${reason}`;
        this.bump();
      }
      return;
    }
    // The log can be read again: a later failure is worth saying again.
    this.runLogUnreadableTold = false;
    const views: InterruptedRunView[] = [];
    const previous = new Map(this.state.interrupted.map((view) => [view.runId, view]));
    for (const run of rows) {
      if (run.status === 'running' || run.status === 'awaiting-approval') continue;
      // The row already carries the restore point when one exists: the existence question is a field presence check,
      // never a second read of the baseline body (#588). Validation stays at the restore's own boundary.
      const restorable = rowHasRunBaseline(run);
      const fields = { createdAt: run.createdAt, feedback: previous.get(run.runId)?.feedback ?? null, status: run.status, cannotResume: run.cannotResume === true || goalOwned.has(run.runId), ...(run.outcome === undefined ? {} : { outcome: run.outcome }), restorable };
      // A settled run is never resumed, so its detail is display-only: it lists from its row alone, and the card in view
      // asks for the event-stream read itself (#588). An interrupted run keeps the eager read — it is the panel's offer,
      // there is almost never more than one, and its resume answer may not wait.
      if (run.status !== 'interrupted') {
        // A detail already read for this run survives the reload: reloading is what every settled turn does when it ends,
        // and dropping the detail would read the same stream again every time (#588).
        const held = previous.get(run.runId);
        if (held !== undefined && held.detailPending !== true) {
          views.push({ ...fields, runId: run.runId, intent: held.intent, applied: held.applied, total: held.total, spend: held.spend, resumable: false, note: held.note });
          continue;
        }
        views.push({ ...fields, runId: run.runId, intent: run.intent, applied: 0, total: 0, spend: null, resumable: false, note: null, detailPending: true });
        continue;
      }
      let summary: ReturnType<typeof summarizeRun>;
      try {
        summary = await this.summarizeLogged(run.runId);
      } catch {
        // A read that failed, or a document the project could not give: the run stays listed, and only the writer discards it.
        views.push({ ...fields, runId: run.runId, intent: run.intent, applied: 0, total: 0, spend: null, resumable: false, note: t`This run’s log could not be read just now. It has not been changed; reopen the project to try again, or discard it.` });
        continue;
      }
      if (run.schema !== RUN_LOG_VERSION || summary === undefined) {
        views.push({ ...fields, runId: run.runId, intent: run.intent, applied: 0, total: 0, spend: null, resumable: false, note: t`This run’s log is damaged or was written by another version of Caotang, so it cannot be resumed.` });
        continue;
      }
      views.push({
        ...fields,
        runId: run.runId,
        intent: summary.intent,
        applied: summary.applied,
        total: summary.total,
        spend: summary.spend === undefined ? null : { spend: summary.spend, limits: this.runLimits() },
        resumable: run.status === 'interrupted' && !fields.cannotResume && summary.resumable,
        note: goalOwned.has(run.runId) ? t`This turn belongs to a goal. Resume the goal instead.` : run.status === 'interrupted' ? summary.note ?? null : null,
      });
    }
    if (superseded()) return;
    this.runHistoryLoad = { kind: 'ready' };
    const same = JSON.stringify(views) === JSON.stringify(this.state.interrupted);
    this.move({ type: 'interrupted', runs: views });
    if (!same || this.snapshotValue.runHistoryLoad.kind !== 'ready') this.bump();
  }

  private readonly runDetailReads = new Map<string, Promise<void>>();

  /**
   * A settled run's detail, read on demand for the card in view (#588): the event stream once, memoized while in flight,
   * merged into the run's row in the history. A read that fails is said on the card, and the run stays listed — only the
   * writer discards it.
   */
  async loadRunDetail(runId: string): Promise<void> {
    const flying = this.runDetailReads.get(runId);
    if (flying !== undefined) return flying;
    const read = (async (): Promise<void> => {
      const view = this.state.interrupted.find((row) => row.runId === runId);
      if (view === undefined || view.detailPending !== true) return;
      let patch: Partial<InterruptedRunView>;
      try {
        const summary = await this.summarizeLogged(runId);
        patch = summary === undefined
          ? { detailPending: false, note: t`This run’s log is damaged or was written by another version of Caotang.` }
          : {
            detailPending: false,
            intent: summary.intent,
            applied: summary.applied,
            total: summary.total,
            spend: summary.spend === undefined ? null : { spend: summary.spend, limits: this.runLimits() },
          };
      } catch {
        patch = { detailPending: false, note: t`This run’s log could not be read just now. It has not been changed; reopen the project to try again, or discard it.` };
      }
      const runs = this.state.interrupted.map((row) => row.runId === runId ? { ...row, ...patch } as InterruptedRunView : row);
      this.move({ type: 'interrupted', runs });
      this.bump();
    })().finally(() => {
      this.runDetailReads.delete(runId);
    });
    this.runDetailReads.set(runId, read);
    return read;
  }

  /** A run's log read and checked against the project as it stands. Rejects when the log cannot be read. */
  private async summarizeLogged(runId: string): Promise<ReturnType<typeof summarizeRun>> {
    const tree = this.session.state.manifest.tree;
    return summarizeRun(await this.runLog.events(runId), (id) => this.session.state.documents.get(id)?.revision, {
      nameOf: (id) => tree.find((node) => node.id === id)?.title ?? id,
      structure: () => structureDigest(this.session.state.manifest),
    });
  }

  private claimRunAction(runId: string, action: NonNullable<InterruptedRunView['pending']>): boolean {
    if (this.sessionSave.failure !== null && action !== 'export') {
      this.reportRunAction(runId, this.sessionSave.failure, 'error');
      return false;
    }
    if (this.busy || this.detached || !this.state.interrupted.some((run) => run.runId === runId)) {
      this.reportRunAction(runId, this.busy ? t`Another agent action is active. Wait for it to finish, then try again.` : t`That run is no longer in this project.`, 'error');
      return false;
    }
    this.message = null;
    this.move({ type: 'interrupted', runs: this.state.interrupted.map((run) => run.runId === runId ? { ...run, pending: action, feedback: null } : run) });
    this.bump();
    return true;
  }

  private reportRunAction(runId: string, text: string, tone: 'error' | 'status'): void {
    if (tone === 'error') this.message = text;
    else this.announcement = text;
    this.move({ type: 'interrupted', runs: this.state.interrupted.map((run) => run.runId === runId ? { ...run, feedback: { text, tone } } : run) });
    this.bump();
  }

  private releaseRunAction(runId: string): void {
    this.move({ type: 'interrupted', runs: this.state.interrupted.map((run) => run.runId === runId ? { ...run, pending: null } : run) });
    this.bump();
    if (this.queue.length > 0 && !this.queuePaused && !this.detached) queueMicrotask(() => void this.runNext());
  }

  async folderCopyEnabled(): Promise<boolean> {
    const consent = await activeAppDb()?.get<{ readonly folder?: DirectoryHandleLike }>(`run-copy:${this.session.projectId}`);
    const folder = this.session.folderBaseline()?.folder;
    return consent?.folder !== undefined && folder !== undefined && await isSameFolder(consent.folder, folder);
  }

  async setFolderCopy(enabled: boolean): Promise<void> {
    const db = activeAppDb();
    if (db === null) throw new Error(t`App settings are unavailable. The folder copy was not enabled.`);
    const folder = this.session.folderBaseline()?.folder;
    if (enabled && (folder === undefined || await folderWithPermission(folder) === null)) throw new Error(t`Save or open this project in a folder and allow write access first.`);
    const work = this.runCopyWork.then(async () => {
      if (enabled) await db.put(`run-copy:${this.session.projectId}`, { folder });
      else await db.delete(`run-copy:${this.session.projectId}`);
      if (enabled) await this.copyRunLogs();
      this.runCopyFailure = null;
      this.bump();
    });
    this.runCopyWork = work.catch(() => undefined);
    await work;
  }

  private async copyRunLogs(runId?: string): Promise<void> {
    if (!await this.folderCopyEnabled()) return;
    const folder = this.session.folderBaseline()?.folder;
    if (folder === undefined) throw new Error(t`No project folder is attached. Save or open this project in its folder first.`);
    const { writeRunLogMirror } = await import('./run-log-export.js');
    const rows = runId === undefined ? await readRuns(this.session.runtimeStore(), this.session.projectId) : [await readRun(this.session.runtimeStore(), runId)];
    for (const run of rows) {
      if (run === undefined || run.projectId !== this.session.projectId) continue;
      const parsed = parseRunEvents(await this.runLog.events(run.runId));
      if (!parsed.ok) throw new Error(parsed.detail);
      if (this.session.folderBaseline()?.folder !== folder) throw new Error(t`The attached project folder changed. Enable copying for the new folder explicitly.`);
      await writeRunLogMirror(folderArtifactFs(folder), run, parsed.events);
    }
    this.runCopyFailure = null;
  }

  async retryFolderCopy(): Promise<void> {
    const folder = this.session.folderBaseline()?.folder;
    if (folder === undefined || await folderWithPermission(folder) === null) throw new Error(t`Allow write access to the project folder, then retry the folder copy.`);
    const work = this.runCopyWork.then(() => this.copyRunLogs());
    this.runCopyWork = work.catch(() => undefined);
    await work;
    this.bump();
  }

  async exportRun(runId: string, format: 'jsonl' | 'markdown'): Promise<void> {
    if (!this.claimRunAction(runId, 'export')) return;
    try {
      const run = await readRun(this.session.runtimeStore(), runId);
      if (run?.projectId !== this.session.projectId) throw new Error(t`That run is no longer in this project.`);
      const parsed = parseRunEvents(await this.runLog.events(runId));
      if (!parsed.ok) throw new Error(parsed.detail);
      const { exportRunLog } = await import('./run-log-export.js');
      const output = exportRunLog(run, parsed.events);
      downloadBytes(new TextEncoder().encode(output[format]), `${runId}.${format === 'markdown' ? 'md' : 'jsonl'}`, format === 'markdown' ? 'text/markdown' : 'application/x-ndjson');
      this.reportRunAction(runId, t`The run log export is ready.`, 'status');
    } catch (error) {
      this.reportRunAction(runId, t`The run log could not be exported: ${{ reason: error instanceof Error ? error.message : String(error) }}. Try again, or keep the log here.`, 'error');
    } finally { this.releaseRunAction(runId); }
  }

  async prepareRunRestore(runId: string): Promise<{ readonly expected: string; readonly turns: number } | null> {
    if (!this.claimRunAction(runId, 'prepare')) return null;
    try {
      return { expected: await this.session.prepareRunRestore(runId), turns: this.turnsStarted };
    } catch (error) {
      this.reportRunAction(runId, t`The restore point could not be prepared: ${{ reason: error instanceof Error ? error.message : String(error) }}. Nothing was restored. Try again after saving the project.`, 'error');
      return null;
    } finally { this.releaseRunAction(runId); }
  }

  async restoreRun(runId: string, prepared: { readonly expected: string; readonly turns: number }): Promise<void> {
    if (!this.claimRunAction(runId, 'restore')) return;
    try {
      if (prepared.turns !== this.turnsStarted) throw new Error(t`Another turn started. Open the restore confirmation again.`);
      const outcome = await this.session.restoreRun(runId, prepared.expected, (groups) => this.noteRestored(groups));
      this.reportRunAction(runId, outcome.ok ? t`The project was restored to before this run. Conversation and recorded spend were kept.` : outcome.message, outcome.ok ? 'status' : 'error');
    } catch (error) {
      this.reportRunAction(runId, t`The restore could not finish: ${{ reason: error instanceof Error ? error.message : String(error) }}. Check the project’s save status before trying again.`, 'error');
    } finally { this.releaseRunAction(runId); }
    await this.loadInterrupted();
  }

  /**
   * Resumes an interrupted run. The writer's click calls it, and nothing else does. A card the run was showing comes back needing its own
   * Approve; a run that was waiting on the model asks it again, and the call the stop lost counts as spent against the run's limits.
   */
  async resumeRun(runId: string): Promise<TurnReport | null> {
    if (this.busy) {
      this.message = t`The agent is working on another turn. Resume the run when it has finished.`;
      this.bump();
      return null;
    }
    const view = this.interrupted.find((entry) => entry.runId === runId);
    if (view === undefined || !view.resumable) {
      this.message = t`That run can no longer be resumed.`;
      this.bump();
      return null;
    }
    if (!this.claimRunAction(runId, 'resume')) return null;
    // The resumed meter starts from the logged spend. A log that cannot be read gives no spend to start from, so the run is not resumed.
    let restoredSpend: BudgetSpend | undefined;
    let readError: string | undefined;
    let goalOwned = false;
    try {
      goalOwned = (await readGoalRuns(this.session.runtimeStore(), this.session.projectId)).some((goal) => Array.isArray(goal.iterationRunIds) && goal.iterationRunIds.includes(runId));
      if (!goalOwned) restoredSpend = (await this.summarizeLogged(runId))?.restoredSpend;
    } catch (error) {
      readError = error instanceof Error ? error.message : String(error);
    }
    this.releaseRunAction(runId);
    if (this.detached) return null;
    if (goalOwned) {
      this.message = t`This turn belongs to a goal. Resume the goal instead.`;
      this.bump();
      return null;
    }
    if (restoredSpend === undefined) {
      // A read that failed may work next time; a log that was read and cannot be summarized will not.
      this.message =
        readError !== undefined
          ? t`The run log could not be read: ${readError}. The run was not resumed. Try again, or discard the log.`
          : t`This run’s log is damaged or was written by another version of Caotang, so the run was not resumed. You can discard the log.`;
      this.bump();
      return null;
    }
    this.announcement = t`Resuming the run.`;
    return this.turnWith(view.intent, { restoredSpend }, (agent, turn) => agent.resume(runId, turn));
  }

  /** "Discard log": deletes the run's log and nothing else. What the run wrote stays in the project. */
  sessionReferenceCount(runId: string): number {
    return this.conversations.filter((row) => row.turns.some((ref) => ref.runId === runId)).length;
  }

  async discardRun(runId: string, confirmedSessions?: number): Promise<void> {
    if (!this.claimRunAction(runId, 'discard')) return;
    try {
      const count = await agentSessionReferences(this.session.runtimeStore(), this.session.projectId, runId);
      if (count > 0 && count !== confirmedSessions) throw new Error(t`This log belongs to ${{ count }} sessions. Open Discard log again to confirm removing the turn from all of them.`);
      await this.runLog.discard(runId);
      for (const row of this.conversations) if (row.turns.some((ref) => ref.runId === runId)) this.conversationAgents.delete(row.sessionId);
      await this.readConversations();
      const current = this.conversations.find((row) => row.sessionId === this.sessionId);
      if (current !== undefined) await this.showConversation(current);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.reportRunAction(runId, t`The run log could not be discarded: ${reason}`, 'error');
      this.bump();
      return;
    } finally {
      this.releaseRunAction(runId);
    }
    this.announcement = t`Run log discarded. What the agent wrote stays in the project.`;
    await this.loadInterrupted();
    this.bump();
  }

  /* ------------------------------------------------------------------ *
   * Stop, steer and the queue
   * ------------------------------------------------------------------ */

  /**
   * Stops the running turn (agent-harness §2). The turn ends at its next boundary as cancelled by the writer: what it applied stays,
   * and a bus command that has started is not interrupted. A card that waits is cancelled, exactly as its Cancel does.
   */
  stop(): void {
    this.goalAbort?.abort();
    if (this.turnAbort === null || this.stopping) {
      if (this.goalAbort !== null) this.bump();
      return;
    }
    this.announcement = t`Stopping the turn.`;
    const abort = this.turnAbort;
    const resolve = this.resolveDecision;
    this.retireApproval(this.approving?.token ?? null);
    this.dropOffer();
    this.move({ type: 'stop' });
    abort.abort();
    this.clearGhosts();
    resolve?.({ action: 'cancel' });
    this.bump();
  }

  /**
   * Sends the running turn a note, which the model reads at its next request. While a card waits the note is not sent: the panel
   * offers Send with Cancel and Queue as next turn, and neither approves or drops the card behind the writer's back.
   */
  steer(text: string): SteerResult {
    const note = text.trim();
    if (note === '') return 'refused';
    if (this.turn === null) return this.actionBusy ? 'refused' : 'idle';
    if (this.runningAgent === null || this.runningTurnId === null) return this.holdNote(note);
    if (this.pending !== null) return 'card-waiting';
    return this.sendNote(note);
  }

  /**
   * A turn is busy from the moment it is submitted, but its session is not ready until the harness has loaded. A note written in
   * that gap would otherwise read as "no turn running" and be submitted as a message that `busy` refuses, losing it. It is held,
   * shown as a waiting note, and handed to the turn when the turn starts, before its first request.
   */
  private holdNote(note: string): SteerResult {
    const held = { noteId: `early-${this.nextQueueId()}`, text: note };
    this.move({ type: 'notes', early: [...this.earlyNotes, held], pending: [...this.pendingNotes, { ...held, lands: 'next-model-call' }] });
    this.announcement = t`Note sent. The agent reads it at its next step.`;
    this.bump();
    return 'sent';
  }

  /** Cancels the waiting card, and sends the note with the Cancel: the turn goes back to the model with it (agent-harness §2). */
  sendWithCancel(text: string): void {
    const note = text.trim();
    if (note === '' || this.pending === null) return;
    if (this.sendNote(note) === 'sent') this.answer({ action: 'cancel' });
  }

  private sendNote(note: string): SteerResult {
    if (this.runningAgent === null || this.runningTurnId === null) return 'idle';
    const receipt = this.runningAgent.steer(this.runningTurnId, note);
    if (!receipt.ok) {
      this.message = receipt.error.message;
      this.bump();
      return 'refused';
    }
    this.move({ type: 'notes', pending: [...this.pendingNotes, { noteId: receipt.value.noteId, text: note, lands: receipt.value.lands }] });
    this.announcement = t`Note sent. The agent reads it at its next step.`;
    this.bump();
    return 'sent';
  }

  /** Adds a message to the queue. With no turn running (and the queue not paused) it starts at once. */
  enqueue(intent: string, options: SubmitOptions = {}): void {
    options = { ...options, contextOverrides: copyContext(options.contextOverrides) };
    const text = intent.trim();
    if (text === '') return;
    this.move({ type: 'queue', messages: [...this.queue, { id: this.nextQueueId(), intent: text, options }] });
    const waiting = this.queue.length;
    this.announcement = this.busy
      ? t`Queued. ${{ count: waiting }} ${plural(waiting, { one: 'message', other: 'messages' })} waiting.`
      : '';
    this.bump();
    if (!this.busy && !this.queuePaused) queueMicrotask(() => void this.runNext());
  }

  editQueued(id: string, intent: string): void {
    const text = intent.trim();
    if (text === '') return;
    this.move({ type: 'queue', messages: this.queue.map((entry) => (entry.id === id ? { ...entry, intent: text } : entry)) });
    this.bump();
  }

  /** Moves a queued message to a place in the queue (0 is next). A place past either end is the end. */
  moveQueued(id: string, to: number): void {
    const from = this.queue.findIndex((entry) => entry.id === id);
    if (from === -1) return;
    const entry = this.queue[from] as QueuedMessage;
    const rest = this.queue.filter((candidate) => candidate.id !== id);
    const at = Math.max(0, Math.min(rest.length, to));
    this.move({ type: 'queue', messages: [...rest.slice(0, at), entry, ...rest.slice(at)] });
    this.bump();
  }

  removeQueued(id: string): void {
    this.move({ type: 'queue', messages: this.queue.filter((entry) => entry.id !== id) });
    this.bump();
  }

  /** Promotes a queued message to a steering note for the running turn. Not while a card waits: that is the writer's decision to make. */
  steerQueued(id: string): SteerResult {
    const entry = this.queue.find((candidate) => candidate.id === id);
    if (entry === undefined) return 'idle';
    const result = this.steer(entry.intent);
    if (result === 'sent') this.removeQueued(id);
    return result;
  }

  /** Resumes a paused queue. */
  runQueue(): void {
    if (this.sessionSave.failure !== null) return;
    this.move({ type: 'queue', paused: false });
    this.announcement = '';
    this.bump();
    if (!this.busy) queueMicrotask(() => void this.runNext());
  }

  /** Starts the first queued message, when nothing runs and the queue is not paused. */
  private async runNext(): Promise<void> {
    if (this.busy || this.queuePaused || this.detached || this.drainingQueue) return;
    this.drainingQueue = true;
    try {
      const loaded = await this.loadSessions();
      await this.sessionWrites;
      if (!loaded || this.sessionSave.failure !== null) {
        this.move({ type: 'queue', paused: true });
        this.bump();
        return;
      }
      if (this.busy || this.queuePaused || this.detached) return;
      const next = this.queue[0];
      if (next === undefined) return;
      this.move({ type: 'queue', messages: this.queue.slice(1) });
      await this.submit(next.intent, next.options);
    } finally {
      this.drainingQueue = false;
      if (this.queue.length > 0 && !this.busy && !this.queuePaused && !this.detached) queueMicrotask(() => void this.runNext());
    }
  }

  /** The loop's decision request. The card is parked here until the panel or the ghost answers it. */
  private decide(pending: PendingCard): Promise<Decision> {
    return new Promise<Decision>((resolve) => {
      if (!this.busy || this.detached || this.stopping) {
        resolve({ action: 'cancel' });
        return;
      }
      // A card that arrives while an older one still waits settles the older one first, so no decision is left parked.
      this.resolveDecision?.({ action: 'cancel' });
      this.move({ type: 'card', decision: { pending, resolve } });
      this.bump();
    });
  }

  /**
   * The user's answer to the card the loop is waiting on. An approval first saves the writer's typing, so the agent applies
   * to the text on the screen; an approval whose drafts are not yet on screen is refused, and the card stays. A retry or a
   * cancel retires the drafts; an edit keeps them until the card is shown again.
   */
  answer(decision: Decision): void {
    const resolve = this.resolveDecision;
    if (resolve === null) {
      this.message = this.approving
        ? t`This approval is already saving your typing. Wait for it to finish.`
        : t`That card is no longer waiting for a decision, so nothing was sent.`;
      if (this.approving !== null) this.move({ type: 'approval-notice', token: this.approving.token, message: this.message });
      this.bump();
      return;
    }
    if (decision.action === 'approve') {
      const held = this.draftCheck()?.blocked ?? null;
      if (held !== null) {
        this.message = held;
        this.bump();
        return;
      }
    }
    // The card the decision answers, read before it leaves the screen: an approved compile needs its images listed again first.
    const parked = this.pending;
    const card = parked?.card ?? null;
    const abort = this.turnAbort;
    const approval = decision.action === 'approve' ? {} : null;
    this.move({ type: 'answer', ...(approval === null ? {} : { approval }) });
    // An approval keeps the drafts on screen until the typing is saved, so a card that has to wait again still has them.
    if (decision.action !== 'edit' && decision.action !== 'approve') this.clearGhosts();
    this.message = null;
    this.bump();
    if (decision.action === 'approve') {
      // The turn is still running: the loop applies the approved steps under it, and an adjust call may follow. `busy` stays set
      // until the turn settles (turnWith), so the panel shows Working and no second turn starts meanwhile.
      const compiles = card?.steps.some((step) => step.tool.startsWith('export.compile')) ?? false;
      void (async () => {
        const saved = await this.typingSaved();
        if (this.turnAbort !== abort) {
          resolve({ action: 'cancel' });
          return;
        }
        if (!saved) {
          // Nothing is applied on top of typing that did not reach the store: the card waits for the writer again.
          this.message = t`Your typing could not be saved, so the card was not applied. Approve it again once your words are saved.`;
          if (parked !== null && approval !== null && this.approving?.token === approval) {
            this.move({ type: 'repark', token: approval });
          } else {
            resolve({ action: 'cancel' });
          }
          this.bump();
          return;
        }
        if (abort?.signal.aborted) {
          resolve({ action: 'cancel' });
          return;
        }
        this.armDrafts();
        this.clearGhosts();
        // An approved compile lists the project's images again, as the export dialog's compile does (session.exportsReady): the
        // compile reads the listing it last made, and an image added since would be missing from the shot list. When the listing
        // fails the dialog does not compile, and neither does the card: it waits for the writer again, as for unsaved typing.
        if (compiles) {
          try {
            await this.session.exportsReady();
          } catch (error) {
            if (this.turnAbort !== abort) {
              resolve({ action: 'cancel' });
              return;
            }
            const reason = error instanceof Error ? error.message : String(error);
            this.message = abort?.signal.aborted
              ? t`The project’s images could not be listed again (${reason}). The turn was stopped, so nothing was exported.`
              : t`The project’s images could not be listed again (${reason}), so the export was not applied. Approve it again to try once more.`;
            if (parked !== null && approval !== null && this.approving?.token === approval) {
              this.move({ type: 'repark', token: approval });
            } else {
              resolve({ action: 'cancel' });
            }
            this.bump();
            return;
          }
        }
        if (this.turnAbort !== abort || abort?.signal.aborted) {
          resolve({ action: 'cancel' });
          return;
        }
        resolve(decision);
        this.bump();
      })().finally(() => {
        if (this.retireApproval(approval)) this.bump();
      });
      return;
    }
    resolve(decision);
  }

  private retireApproval(token: object | null): boolean {
    const approval = this.approving;
    if (token === null || approval?.token !== token) return false;
    this.move({ type: 'approval-finished', token });
    if (approval.waitMessage === null || this.message !== approval.waitMessage) return false;
    this.message = null;
    return true;
  }

  /**
   * Restores the project to before a turn: its checkpoint, through the session's `restoreBefore`. The result says how many
   * later changes went back with it, or why the restore stopped.
   */
  async restore(turnId: string): Promise<RestoreResult> {
    if (this.sessionSave.failure !== null) return { ok: false, message: this.sessionSave.failure, undone: [] };
    const group = this.checkpointOf(turnId);
    if (group === undefined) return { ok: false, message: t`That turn wrote nothing, so there is nothing to restore.`, undone: [] };
    const outcome = await this.session.restoreBefore(group);
    // The restore takes every later group back too, so every turn whose group went is told to the planner as restored, not only this one.
    this.noteRestored(outcome.undone);
    this.bump();
    return outcome;
  }

  /**
   * Restores the project to before one step of a turn (`stepId` is the step's status-card id). The turns after it are taken back
   * first, as `restore` does, and then the turn's own steps from that one onward; the steps before stay. Every turn that was taken
   * back whole is marked restored for the agent, and this one is marked as restored from this step.
   */
  async restoreStep(turnId: string, stepId: string): Promise<RestoreResult> {
    if (this.sessionSave.failure !== null) return { ok: false, message: this.sessionSave.failure, undone: [] };
    const group = this.checkpointOf(turnId);
    const agent = this.sessionOf(turnId);
    if (group === undefined || agent === undefined) return { ok: false, message: t`That turn wrote nothing, so there is nothing to restore.`, undone: [] };
    const held = this.entriesIn(group);
    const outcome = await this.session.restoreBefore(group, () => agent.restoreStep(turnId, stepId));
    const number = (this.turns.find((turn) => turn.turnId === turnId)?.cards.findIndex((card) => card.id === stepId) ?? -1) + 1;
    this.noteRestored(outcome.undone, number > 0 && (outcome.ok || this.stepWentFrom(group, held)) ? { turnId, step: number } : undefined);
    this.bump();
    return outcome;
  }

  /**
   * Whether the turn (or its steps from `stepId` on) can be taken back without the changes made after it: the planner's answer for
   * the dialog, after pending typing is saved. `null` when the turn or the step has nothing to restore.
   */
  async restorePlan(turnId: string, stepId?: string): Promise<RestorePlan | null> {
    const group = this.checkpointOf(turnId);
    if (group === undefined) return null;
    const from = stepId === undefined ? undefined : this.sessionOf(turnId)?.stepStart(turnId, stepId);
    if (stepId !== undefined && from === undefined) return null;
    return this.session.restorePlanFor(group, from);
  }

  /**
   * "Restore only this (keep your later edits)": the turn, or its steps from `stepId` on, are taken back and the changes after it stay.
   * The plan is proved again first (`ProjectSession.restoreExact`), so edits typed since the dialog opened cannot be taken back by
   * mistake. `kept` is how many later changes stayed.
   */
  async restoreOnly(turnId: string, stepId?: string): Promise<RestoreResult & { readonly kept: number }> {
    if (this.sessionSave.failure !== null) return { ok: false, message: this.sessionSave.failure, undone: [], kept: 0 };
    const group = this.checkpointOf(turnId);
    const from = stepId === undefined ? undefined : this.sessionOf(turnId)?.stepStart(turnId, stepId);
    if (group === undefined || (stepId !== undefined && from === undefined)) {
      return { ok: false, message: t`That turn wrote nothing, so there is nothing to restore.`, undone: [], kept: 0 };
    }
    const held = this.entriesIn(group);
    const outcome = await this.session.restoreExact(group, from);
    const number = stepId === undefined ? 0 : (this.turns.find((turn) => turn.turnId === turnId)?.cards.findIndex((card) => card.id === stepId) ?? -1) + 1;
    this.noteRestored(outcome.undone, stepId !== undefined && number > 0 && (outcome.ok || this.stepWentFrom(group, held)) ? { turnId, step: number } : undefined);
    this.bump();
    return outcome;
  }

  /** The steps of a turn a restore to before that step would take something back, by status-card id. Read from the undo stack each time. */
  restorableSteps(turnId: string): ReadonlySet<string> {
    return new Set(this.sessionOf(turnId)?.restorableSteps(turnId) ?? []);
  }

  /**
   * "Restore both": the project first, then the conversation. If the project restore stops part way, or a turn started meanwhile, the conversation is left as it is,
   * the turns that were taken back are still marked restored, and the reason is returned.
   */
  async restoreBoth(
    turnId: string,
  ): Promise<{ readonly ok: true; readonly later: number; readonly intent: string } | { readonly ok: false; readonly message: string; readonly projectRestored: boolean }> {
    const outcome = await this.restore(turnId);
    if (!outcome.ok) return { ok: false, message: outcome.message, projectRestored: false };
    // The restore awaits the autosave flush, so a turn may have started since the menu opened; the rewind is refused while one runs.
    const rewound = this.rewindConversation(turnId);
    if (rewound === null) {
      const message = this.busy
        ? t`The project was restored, but a turn is running, so the conversation was not rewound.`
        : t`The project was restored, but that turn is no longer in this session’s conversation, so nothing was rewound.`;
      return { ok: false, message, projectRestored: true };
    }
    return { ok: true, later: outcome.later, intent: rewound.intent };
  }

  /**
   * Rewinds the conversation to before this turn: the turn and every later one of its session leave what the model is sent (L6) and show
   * collapsed in the panel. The project is not touched. Returns the turn's instruction, for the Intent box; `null` when the turn is not
   * held here or a turn is running.
   */
  rewindConversation(turnId: string): { readonly intent: string; readonly rewound: readonly string[] } | null {
    if (this.busy || this.sessionSave.failure !== null) return null;
    const agent = this.sessionOf(turnId);
    if (agent === undefined) return null;
    const result = agent.rewindConversation(turnId);
    if (result.rewound.length === 0) return null;
    this.persistConversationState();
    this.announcement = t`Conversation rewound. The agent no longer sees that turn or the ones after it.`;
    this.bump();
    return result;
  }

  /** Whether the conversation can be rewound to before this turn: nothing is running and the turn is still sent to the model. */
  canRewind(turnId: string): boolean {
    const turn = this.turns.find((entry) => entry.turnId === turnId);
    return !this.busy && this.sessionSave.failure === null && turn !== undefined && this.sessionOf(turnId)?.turnMarker(turnId)?.kind !== 'rewound' && this.sessionOf(turnId) !== undefined;
  }

  /** The session that ran this turn: a turn belongs to the session of the role it ran under. */
  private sessionOf(turnId: string): AgentSession | undefined {
    return [...this.sessions.values()].find((agent) => agent.turnMarker(turnId) !== undefined);
  }

  /**
   * Tells each session which of its turns the writer took back, so the next prompt says so. `groups` are the undo groups taken back
   * whole; `partial` is the turn whose steps from `step` (1-based) onward were taken back, and it comes first among the turns of its session.
   */
  private noteRestored(groups: readonly string[], partial?: { readonly turnId: string; readonly step: number }): () => void {
    const whole = this.turns.filter((turn) => groups.includes(turn.checkpoint?.undoGroupId ?? turn.report?.undoGroupId ?? ''));
    const taken = partial === undefined ? whole : [...this.turns.filter((turn) => turn.turnId === partial.turnId), ...whole];
    if (taken.length === 0) return () => undefined;
    const undo: (() => void)[] = [];
    const at = this.clock();
    for (const agent of this.sessions.values()) {
      const ids = taken.filter((turn) => this.sessionOf(turn.turnId) === agent).map((turn) => turn.turnId);
      if (ids.length > 0) undo.push(agent.markRestored(ids, at, partial !== undefined && ids[0] === partial.turnId ? partial.step : undefined));
    }
    this.persistConversationState();
    return () => { for (const restore of undo) restore(); this.persistConversationState(); this.bump(); };
  }

  /** Whether a restore to before this turn can be offered: the turn is still held here and wrote something. */
  canRestore(turnId: string): boolean {
    return this.checkpointOf(turnId) !== undefined;
  }

  /** The changes a restore to before this turn would also take back, oldest first, as the activity log words them. */
  laterChanges(turnId: string): readonly string[] {
    const group = this.checkpointOf(turnId);
    return group === undefined ? [] : this.session.laterChangesAfter(group);
  }

  /** How many entries the undo group still holds, or `undefined` once it is off the stack. */
  private entriesIn(group: string): number | undefined {
    return this.session.undo.group(group)?.entries.length;
  }

  /**
   * Whether a step restore that failed still took part of the turn's own steps back: the group holds fewer entries than before, or is
   * gone. A failure in a later group, or one where no compensation ran, leaves the count as it was, and the turn is not marked.
   */
  private stepWentFrom(group: string, held: number | undefined): boolean {
    const now = this.entriesIn(group);
    return held !== undefined && (now === undefined || now < held);
  }

  private checkpointOf(turnId: string): string | undefined {
    const turn = this.turns.find((entry) => entry.turnId === turnId);
    return turn?.checkpoint?.undoGroupId ?? turn?.report?.undoGroupId;
  }

  /* ------------------------------------------------------------------ *
   * Events
   * ------------------------------------------------------------------ */

  /** Gives the turn the notes written while its session was loading, in order, and swaps each provisional id for the turn's own. */
  private handEarlyNotes(turnId: string): void {
    const early = this.earlyNotes;
    this.move({ type: 'notes', early: [] });
    if (early.length === 0 || this.runningAgent === null) return;
    for (const held of early) {
      const receipt = this.runningAgent.steer(turnId, held.text);
      // A refused note stays waiting under its provisional id, so it still becomes a queued message when the turn ends.
      if (!receipt.ok) continue;
      this.move({ type: 'notes', pending: this.pendingNotes.map((note) => (note.noteId === held.noteId ? { ...note, noteId: receipt.value.noteId, lands: receipt.value.lands } : note)) });
    }
  }

  private onEvent(event: AgentEvent): void {
    if ((event.type === 'session.compacted' || event.type === 'session.summary.changed') && this.conversation !== null) {
      const role = event.type === 'session.summary.changed' ? event.role : this.roleForTurn.get(event.turnId) ?? 'chat';
      const summaries = { ...this.conversation.summaries };
      if (event.summary === undefined) delete summaries[role];
      else summaries[role] = event.summary;
      this.conversation = { ...this.conversation, summaries, updatedAt: this.clock() };
      this.summaryNotice = event.type === 'session.compacted' ? null : event.summary === undefined
        ? t`An earlier summary was removed because its covered turns changed. The original turns remain. Compact again to make a new summary.`
        : event.reason === 'edit' ? t`Summary changed locally. No provider call was made.`
          : t`The earlier summary was restored with the conversation markers.`;
      this.persistConversationState();
    }
    if (event.turnId === this.runningTurnId && this.commandNote?.contextRunning === true) {
      if (event.type === 'context-meter') this.commandNote = { ...this.commandNote, title: t`Current request context`, lines: [], requestContext: { preview: event.preview, meter: event.meter } };
      if (event.type === 'report') this.commandNote = null;
    }
    if (event.type === 'turn' && event.phase === 'started' && this.intentForNextTurn !== null) {
      this.liveTurnIds.add(event.turnId);
      this.roleForTurn.set(event.turnId, this.runningAgent === null ? 'chat' : [...this.sessions.entries()].find(([, agent]) => agent === this.runningAgent)?.[0] ?? 'chat');
      if (this.turnAbort !== null) this.move({ type: 'turn', owner: this.turnAbort, patch: { turnId: event.turnId } });
      this.turns = [...this.turns, newTurnRecord(event.turnId, this.intentForNextTurn, this.providerForNextTurn, this.commandForNextTurn)];
      this.handEarlyNotes(event.turnId);
    }
    // A note has reached the model: it is no longer waiting.
    if (event.type === 'steer') this.move({ type: 'notes', pending: this.pendingNotes.filter((note) => note.noteId !== event.note.noteId) });
    // A card is shown again after every edit and redraft, and each showing brings its own drafts, which follow its steps.
    if (event.type === 'plan') this.clearGhosts();
    const tree = this.session.state.manifest.tree;
    const nameOf = (ref: string): string => tree.find((node) => node.id === ref)?.title ?? ref;
    this.turns = this.turns.map((turn) => reduceTurn(turn, event, nameOf));
    if (event.type === 'ghost') this.addGhost(event);
    if (event.type === 'draft.delta') this.streamDraft(event);
    if (event.type === 'report') {
      this.clearGhosts();
      this.armed.clear();
      const turn = this.turns.find((item) => item.turnId === event.turnId);
      const runId = this.runForTurn.get(event.turnId);
      if (turn !== undefined && runId !== undefined) {
        const hidden = this.hiddenTurnIds.has(event.turnId);
        this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'enqueue' });
        this.sessionWrites = this.sessionWrites.then(async () => {
          await this.persistSessionTurn(runId, turn, hidden);
          this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: null });
        }).catch((error: unknown) => {
          this.message = t`The conversation could not be saved: ${{ reason: error instanceof Error ? error.message : String(error) }}. The run log is still available in Activity. Try again before closing this project.`;
          this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: this.message });
          this.bump();
        });
      }
    }
    this.bump();
  }

  /* ------------------------------------------------------------------ *
   * The ghost preview
   * ------------------------------------------------------------------ */

  private addGhost(event: Extract<AgentEvent, { type: 'ghost' }>): void {
    const docId = documentIdFor(this.session.state.manifest.tree, event.docTitle);
    const view: GhostView = {
      callId: event.callId,
      docTitle: event.docTitle,
      docId,
      text: event.text,
      words: event.words,
      cut: event.cut === true,
      ...(event.review !== undefined ? { review: event.review } : {}),
    };
    this.ghosts = [...this.ghosts, view];
    if (docId === null) return;
    // Open the draft's scene, so its ghost region is on screen to receive the text. A view change, never persisted.
    if (this.session.view.activeDocId !== docId) this.session.dispatch('view.setActiveDoc', { docId });
    this.deliverGhost(docId);
  }

  /**
   * A scene draft's text as the model writes it (agent-harness §8): it streams into the scene's ghost region, the first delta
   * empties the region, and the completed draft replaces the stream when its `ghost` event arrives. The scene is opened first,
   * as a completed draft opens it, so the region is on screen to receive the text. The stream is not the panel's text.
   */
  private streamDraft(event: Extract<AgentEvent, { type: 'draft.delta' }>): void {
    const docId = documentIdFor(this.session.state.manifest.tree, event.docTitle);
    if (docId === null) return;
    if (this.session.view.activeDocId !== docId) this.session.dispatch('view.setActiveDoc', { docId });
    const ghost = this.editors.get(docId);
    if (event.start === true) {
      this.streams.set(docId, '');
      ghost?.clear();
    }
    if (event.delta === '') return;
    this.streams.set(docId, `${this.streams.get(docId) ?? ''}${event.delta}`);
    ghost?.append(event.delta);
  }

  /** Writes the streamed text of `docId` into its editor's ghost region, for a stream that started before the editor was mounted. */
  private deliverStream(docId: string): void {
    const ghost = this.editors.get(docId);
    const text = this.streams.get(docId);
    if (ghost === undefined || text === undefined || text === '') return;
    ghost.clear();
    ghost.append(text);
  }

  /** Writes the draft of `docId` into its editor's ghost region, when that editor is mounted. */
  private deliverGhost(docId: string): void {
    const ghost = this.editors.get(docId);
    const view = this.latestGhost(docId);
    if (ghost === undefined || view === undefined) return;
    ghost.clear();
    ghost.append(view.text);
    if (this.visibleDocs.has(docId)) this.previewed.add(view);
  }

  private latestGhost(docId: string): GhostView | undefined {
    return this.ghosts.findLast((view) => view.docId === docId);
  }

  /** The ghost of the document the editor shows has been mounted or re-mounted: hand it the current draft. */
  attachGhost(docId: string, ghost: GhostPreview): void {
    this.editors.set(docId, ghost);
    // A completed draft is shown in full; a draft still streaming shows what it has written so far.
    if (this.latestGhost(docId) === undefined) this.deliverStream(docId);
    else this.deliverGhost(docId);
    this.bump();
  }

  /** The editor for a document has gone. Its ghost is no longer reachable from here. */
  detachGhost(docId: string, ghost: GhostPreview): void {
    if (this.editors.get(docId) === ghost) this.editors.delete(docId);
    this.bump();
  }

  /**
   * The editor of `docId` is on screen, or is hidden (the corkboard is shown, or another scene is). A draft counts as on screen
   * only while its scene's editor is shown, and a draft that has been on screen while its card is shown counts as previewed.
   */
  setEditorVisible(docId: string, visible: boolean): void {
    if (visible) this.visibleDocs.add(docId);
    else this.visibleDocs.delete(docId);
    const view = this.latestGhost(docId);
    if (visible && view !== undefined && this.editors.has(docId)) this.previewed.add(view);
    this.bump();
  }

  /** Retires every draft: the ghost regions that hold one are emptied, and the drafts are forgotten. */
  private clearGhosts(): void {
    for (const view of this.ghosts) {
      if (view.docId !== null) this.editors.get(view.docId)?.clear();
    }
    // A draft that streamed and was never staged (refused, or cut short by a stopped turn) leaves nothing behind.
    for (const docId of this.streams.keys()) this.editors.get(docId)?.clear();
    this.streams.clear();
    this.ghosts = [];
    this.previewed.clear();
    this.reviewedInDialog.clear();
  }

  /** What the pending card's drafts need before approval, or `null` when no card waits. */
  private draftCheck(): DraftCheck | null {
    if (this.pending === null) return null;
    const tree = this.session.state.manifest.tree;
    return draftCheckOf({
      card: this.pending.card,
      ghosts: this.ghosts,
      sceneOf: (ref) => {
        const docId = documentIdFor(tree, ref);
        if (docId === null) return null;
        const node = tree.find((candidate) => candidate.id === docId);
        return { docId, title: node?.title ?? ref, ...(node?.kind === undefined ? {} : { kind: node.kind }) };
      },
      onScreen: (docId) => this.visibleDocs.has(docId) && this.editors.has(docId),
      previewed: (view) => this.previewed.has(view),
      reviewedInDialog: (stepIndex) => this.pending !== null && this.reviewedInDialog.has(`${this.pending.card.revision}:${stepIndex}`),
    });
  }

  /**
   * The review view showed this step's diff at the pending card's current revision (issue #75), so the
   * draft counts as previewed without its scene having been opened. Keys die with the card revision
   * they name, so an edit — which re-previews — simply no longer matches them.
   */
  markReviewedInDialog(stepIndex: number): void {
    if (this.pending === null) return;
    const key = `${this.pending.card.revision}:${stepIndex}`;
    if (this.reviewedInDialog.has(key)) return;
    this.reviewedInDialog.add(key);
    this.bump();
  }

  /* ------------------------------------------------------------------ *
   * Background tasks
   * ------------------------------------------------------------------ */

  /** The loop's offer. It is parked here until the panel answers it, or the turn is stopped. */
  private askOffer(offer: PlanOffer): Promise<OfferAnswer> {
    return new Promise<OfferAnswer>((resolve) => {
      if (!this.busy || this.detached || this.stopping) {
        resolve('cancel');
        return;
      }
      this.dropOffer();
      this.preparedOffer = freezeDeep({
        steps: structuredClone(offer.steps),
        ...(offer.contextOverrides === undefined ? {} : { contextOverrides: copyContext(offer.contextOverrides) }),
      });
      this.move({ type: 'offer', offer: { view: { offer, unavailable: this.tasks.unavailable(), error: null }, resolve } });
      const calls = offer.estimatedCalls;
      this.announcement = t`This plan needs ${{ calls }} ${plural(calls, { one: 'model call', other: 'model calls' })}. Choose how it runs.`;
      this.bump();
    });
  }

  /** Cancels an offer that waits, so no answer is left parked. */
  private dropOffer(): void {
    const held = this.offer;
    this.offerAnswer?.abort.abort();
    this.move({ type: 'offer-answered' });
    held?.resolve('cancel');
  }

  /**
   * The writer's answer to the offer. Run in background queues the plan first, and the turn is told only once it is queued; a plan the
   * queue refuses stays on offer with the reason, and the writer can still run it now or cancel it.
   */
  async answerOffer(choice: OfferAnswer): Promise<void> {
    const held = this.offer;
    if (held === null) return;
    if (choice === 'cancel') {
      this.preparedOfferApproval = null;
      this.preparedOffer = null;
      this.offerAnswer?.abort.abort();
      this.move({ type: 'offer-answered' });
      this.bump();
      held.resolve('cancel');
      return;
    }
    if (this.offerAnswer?.held === held) return;
    if (choice === 'background') {
      if (held.view.unavailable !== null) return;
      const abort = new AbortController();
      this.offerAnswer = { held, abort };
      const queued = await this.queuePlanOffer(held.view.offer, abort.signal);
      if (this.offerAnswer?.held === held) this.offerAnswer = null;
      if (this.offer !== held || abort.signal.aborted) {
        if (!queued.ok && queued.cancelled !== true) {
          this.message = queued.reason;
          this.bump();
        }
        return;
      }
      if (!queued.ok) {
        this.move({ type: 'offer-error', held, error: queued.reason });
        this.bump();
        return;
      }
    }
    this.preparedOfferApproval = null;
    this.preparedOffer = null;
    this.move({ type: 'offer-answered' });
    this.bump();
    held.resolve(choice);
  }

  /**
   * Opens a ready task for review: a turn of its own on the usual card, with the drafts the background staged. Approving applies them
   * as one undo group; cancelling leaves the task ready to open again. A turn that is running is not interrupted for it.
   */
  async reviewTask(id: string): Promise<TurnReport | null> {
    if (this.actionBusy) {
      this.message = t`The agent is working on another turn. Open this task when it has finished.`;
      this.bump();
      return null;
    }
    const found = this.tasks.review(id);
    if (found === undefined) {
      this.message = t`That task is no longer ready to review.`;
      this.bump();
      return null;
    }
    const { task, review } = found;
    const currentTask = this.session.tasksHome()?.current().tasks.find((entry) => entry.id === task.recurringTaskId);
    const options = {
      ...(task.contextOverrides === undefined ? {} : { contextOverrides: task.contextOverrides }),
      ...(task.recurringPermission === undefined ? {} : { mode: effectiveMode(task.recurringPermission, effectiveMode(currentTask?.permission ?? task.recurringPermission), this.settingMode(), this.mode()) }),
      ...(task.recurringTaskId === undefined ? {} : { role: 'background' as const, maxModelCalls: task.cap }),
    };
    const report = await this.turnWith(task.intent, options, (agent, turn) =>
      agent.submitStaged(task.intent, { steps: review.steps }, review.proposals, review.revisions, turn),
    );
    const hasDraftToApply = review.proposals.some((proposal) => proposal !== undefined);
    const readsSucceeded = report !== null && report !== undefined && report.steps.length > 0 && report.steps.every((step) => step.status === 'done');
    if (report?.status === 'applied' || (report?.status === 'replied' && !hasDraftToApply && readsSucceeded)) await this.tasks.markApplied(id);
    return report;
  }

  /** The background tasks as the project stands now: a draft is out of date the moment its scene changes, not at the next event. */
  taskViews(): readonly TaskView[] {
    return this.tasks.snapshot().map((task) => viewOf(task, this.session.state));
  }

  cancelTask(id: string): Promise<void> {
    return this.tasks.cancel(id);
  }

  resumeTask(id: string): Promise<void> {
    return this.tasks.resume(id);
  }

  dismissTask(id: string): Promise<void> {
    return this.tasks.dismiss(id);
  }

  /** Whether a task is being drafted or waits to be: the leave prompt warns about it. */
  tasksWorking(): boolean {
    return this.tasks.working();
  }

  /** Resolves when the queue has nothing left to run. A test waits on it. */
  tasksIdle(): Promise<void> {
    return this.tasks.idle();
  }


  private reviewRoute(): QueuedReviewRoute | undefined {
    const resolved = this.providers.resolveForRole?.('background');
    const profile = resolved?.profile ?? this.providers.active();
    if (profile === undefined) return undefined;
    const model = resolved?.model ?? profile.defaultModel;
    return { profileId: profile.id, model, ...(resolved?.thinking === undefined ? {} : { thinking: resolved.thinking }), label: `${profile.name}, ${model}` };
  }

  private reviewFingerprint(scopeDocIds: readonly string[], categories: readonly string[], maxFindings: number, route: QueuedReviewRoute, contextOverrides?: ContextOverrides): string {
    const harness = this.session.harness;
    const withheld = harness.withheld('coherence.review');
    const view = withheldState(this.session.state, withheld);
    const context = reviewContextOf(view, contextOverrides);
    const tree = this.session.state.manifest.tree;
    const effective = scopeDocIds.map((id) => {
      const node = tree.find((candidate) => candidate.id === id);
      return {
        doc: [id, getRevision(this.session.state, id), node?.title ?? '', node?.status === 'archived'],
        codex: (context.codex?.(id) ?? []).map((block) => [block.key, block.text]),
        story: (context.storySoFar?.(id) ?? []).map((block) => [block.key, block.text]),
      };
    });
    const endpoint = this.providers.get(route.profileId)?.baseUrl ?? null;
    const languages = this.languagePolicy();
    return textDigest(JSON.stringify({
      effective,
      categories: [...categories].sort(),
      maxFindings,
      route: [route.profileId, route.model, route.thinking ?? null, endpoint],
      readPolicy: harness.readPolicy() ?? null,
      withheld: [...withheld].sort(),
      language: [languages.ui, languages.project],
    }));
  }

  private reviewExclusions(plan: ReviewExecutionPlan, withheld: ReadonlySet<string>): readonly string[] {
    const tree = this.session.state.manifest.tree;
    const lines: string[] = [];
    for (const id of withheld) {
      const node = tree.find((candidate) => candidate.id === id);
      if (node !== undefined) lines.push(t`Withheld by a read rule: ${{ title: isolate(node.title) }}`);
    }
    for (const doc of plan.documents) {
      for (const key of doc.codexDropped) lines.push(t`Left out of ${{ title: isolate(doc.title) }} to fit the budget: ${{ key: isolate(key) }}`);
      for (const key of doc.storyDropped) lines.push(t`Left out of ${{ title: isolate(doc.title) }} to fit the budget: ${{ key: isolate(key) }}`);
    }
    return [...new Set(lines)];
  }

  private reviewApprovalFor(plan: ReviewPlan, route: QueuedReviewRoute, contextOverrides?: ContextOverrides): QueuedReviewApproval {
    return freezeDeep({
      plan: structuredClone(reviewExecutionPlanOf(plan)),
      route: structuredClone(route),
      callBound: { extractCalls: plan.estimate.extractCalls, verifyCallsAtMost: plan.estimate.verifyCallsAtMost },
      scopeDocIds: [...plan.scopeDocIds],
      categories: [...plan.categories],
      maxFindings: plan.maxFindings,
      fingerprint: this.reviewFingerprint(plan.scopeDocIds, plan.categories, plan.maxFindings, route, contextOverrides),
      ...(contextOverrides === undefined ? {} : { contextOverrides: copyContext(contextOverrides) }),
    });
  }

  private reviewBoundaryProblem(approval: QueuedReviewApproval): string | null {
    if (this.mode() === 'plan-only') return t`Plan only mode does not run reviews. Switch to Ask, then queue the review again.`;
    const status = this.session.coherenceStatus();
    if (!status.attached) return t`No findings file is open for this project, so the review cannot publish.`;
    if (!status.writable) return t`The findings file is read-only, so the review cannot publish to it.`;
    const route = this.reviewRoute();
    if (route === undefined) return noProviderText();
    if (route.profileId !== approval.route.profileId || route.model !== approval.route.model || (route.thinking ?? null) !== (approval.route.thinking ?? null)) {
      return t`The Background route changed since this review was approved. Approve the queue preview again.`;
    }
    const withheld = this.session.harness.withheld('coherence.review');
    if (approval.scopeDocIds.some((id) => withheld.has(id))) {
      return t`A read rule now keeps a document this review approved. Approve the queue preview again.`;
    }
    const denied = this.session.harness.ruleCheck('coherence.review', { scope: { mode: 'doc', docIds: [...approval.scopeDocIds] }, categories: [...approval.categories], maxFindings: approval.maxFindings }).denied;
    if (denied !== undefined) {
      return t`A rule now refuses this review: ${{ reason: denied.message }} Approve the queue preview again.`;
    }
    if (this.reviewFingerprint(approval.scopeDocIds, approval.categories, approval.maxFindings, approval.route, approval.contextOverrides) !== approval.fingerprint) {
      return t`The review's documents or read rules changed since it was approved. Approve the queue preview again.`;
    }
    return null;
  }

  async prepareQueuedReview(choice: ReviewChoice): Promise<QueuedReviewPrepared> {
    if (this.mode() === 'plan-only') return { ok: false, reason: t`Plan only mode does not run reviews. Switch to Ask, then queue the review.` };
    const status = this.session.coherenceStatus();
    if (!status.attached) return { ok: false, reason: t`No findings file is open for this project.` };
    if (!status.writable) return { ok: false, reason: t`The findings file is read-only, so a review cannot publish to it.` };
    const route = this.reviewRoute();
    if (route === undefined) return { ok: false, reason: noProviderText() };
    await this.harnessLoop();
    const denial = this.session.harness.ruleCheck('coherence.review', { scope: choice.scope, ...(choice.categories === undefined ? {} : { categories: choice.categories }), maxFindings: choice.maxFindings }).denied;
    if (denial !== undefined) return { ok: false, reason: t`A rule refuses this review: ${{ reason: denial.message }}` };
    const withheld = this.session.harness.withheld('coherence.review');
    const excluded = excludedBy(withheld);
    const file = this.session.coherenceFile() ?? emptyCoherenceFile();
    let plan: ReviewPlan;
    try {
      plan = planReview(this.session.state, file, {
        scope: choice.scope,
        ...(choice.categories === undefined ? {} : { categories: choice.categories }),
        maxFindings: choice.maxFindings,
        ...(excluded === undefined ? {} : { isExcluded: excluded }),
      }, reviewContextOf(withheldState(this.session.state, withheld)));
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (plan.scopeDocIds.length === 0) return { ok: false, reason: t`No readable documents are in this review's scope. Widen the scope, or check the read rules.` };
    const approval = this.reviewApprovalFor(plan, route);
    const cost = reviewCostAt(plan, this.providers.gateway, route.profileId, route.model, route.thinking);
    const id = newId('cmd');
    this.preparedReview = { id, approval };
    return {
      ok: true,
      preview: {
        id,
        plan: structuredClone(plan),
        route: structuredClone(approval.route),
        callBound: structuredClone(approval.callBound),
        cost,
        costUnknownReason: cost === undefined ? t`This model has no price, so the estimate is unknown, not zero.` : null,
        scopeTitles: approval.plan.documents.map((doc) => doc.title),
        exclusions: this.reviewExclusions(approval.plan, withheld),
      },
    };
  }

  async queuePreparedReview(preview: QueuedReviewPreview, signal?: AbortSignal): Promise<EnqueueResult> {
    const held = this.preparedReview;
    if (held === null || held.id !== preview.id) return { ok: false, reason: t`That review preview is no longer held. Approve the queue preview again.` };
    this.preparedReview = null;
    if (signal?.aborted === true) return { ok: false, reason: t`Cancelled before it started.`, cancelled: true };
    const problem = this.reviewBoundaryProblem(held.approval);
    if (problem !== null) return { ok: false, reason: problem };
    const { approval } = held;
    const step: PlanStep = {
      tool: 'coherence.review',
      params: { scope: { mode: 'doc', docIds: [...approval.scopeDocIds] }, categories: [...approval.categories], maxFindings: approval.maxFindings },
      expect: t`A coherence review`,
    };
    const scope = approval.plan.documents.map((doc) => isolate(doc.title)).join(', ');
    return this.tasks.enqueue(t`Coherence review: ${{ scope }}`, [step], approval.contextOverrides, approval, signal);
  }

  discardQueuedReview(preview: QueuedReviewPreview): void {
    if (this.preparedReview?.id === preview.id) this.preparedReview = null;
  }

  async queuePlanOffer(offer: PlanOffer, signal?: AbortSignal): Promise<EnqueueResult> {
    const reviews = offer.reviews ?? [];
    if (reviews.length > 1) return { ok: false, reason: t`Queue one coherence review at a time. Split this plan into one review per task.` };
    const canonical = this.preparedOffer;
    const review = reviews[0];
    if (review === undefined) {
      if (canonical === null) return { ok: false, reason: t`That plan offer is no longer held. Ask for the plan again.` };
      this.preparedOffer = null;
      return this.tasks.enqueue(this.intentForNextTurn ?? '', canonical.steps, canonical.contextOverrides, undefined, signal);
    }
    const approval = this.preparedOfferApproval;
    if (canonical === null || approval === null || approval.fingerprint !== review.fingerprint) return { ok: false, reason: t`That plan offer is no longer held. Ask for the plan again.` };
    this.preparedOfferApproval = null;
    this.preparedOffer = null;
    const problem = this.reviewBoundaryProblem(approval);
    if (problem !== null) return { ok: false, reason: problem };
    return this.tasks.enqueue(this.intentForNextTurn ?? '', canonical.steps, canonical.contextOverrides, approval, signal);
  }

  async acknowledgeReviewTask(id: string): Promise<void> {
    await this.tasks.acknowledge(id);
  }

  /**
   * Stages a consented recurring task's plan in the background queue (agent-harness §12): the task's call cap is the queue's cap, and the
   * record names the recurring task so its run can be recorded when staging settles. Nothing applies; the drafts wait in the Inbox.
   */
  async queueRecurringPlan(task: AgentTask, signal?: AbortSignal): Promise<EnqueueResult> {
    if (task.body.kind !== 'plan') return { ok: false, reason: t`Only a plan can stage its results in the Inbox.` };
    const consent = (await TaskConsents.open(this.session.projectId)).get(task.id);
    const current = this.session.tasksHome()?.current().tasks.find((entry) => entry.id === task.id);
    if (current === undefined || !current.enabled || bodyHash(current) !== bodyHash(task) || effectiveWhenDue(current, consent) !== 'run') {
      return { ok: false, reason: t`This task is no longer allowed to start by itself. Review its allowance before running it again.` };
    }
    return this.tasks.enqueue(task.name, task.body.steps, undefined, undefined, signal, { taskId: task.id, cap: task.maxModelCalls ?? 1, hash: bodyHash(task), permission: task.permission });
  }

  private reviewOfferFor(step: PlanStep, plan: ReviewPlan): PlanOfferReview | undefined {
    if (this.mode() === 'plan-only' || plan.scopeDocIds.length === 0) return undefined;
    const status = this.session.coherenceStatus();
    if (!status.attached || !status.writable) return undefined;
    const route = this.reviewRoute();
    if (route === undefined) return undefined;
    const approval = this.reviewApprovalFor(plan, route, step.contextOverrides);
    this.preparedOfferApproval = approval;
    const cost = reviewCostAt(plan, this.providers.gateway, route.profileId, route.model, route.thinking);
    return freezeDeep({
      stepIndex: 0,
      plan: structuredClone(plan),
      callBound: approval.callBound,
      route: structuredClone(route),
      scopeDocIds: approval.scopeDocIds,
      categories: approval.categories,
      maxFindings: approval.maxFindings,
      fingerprint: approval.fingerprint,
      cost,
      costUnknownReason: cost === undefined ? t`This model has no price, so the estimate is unknown, not zero.` : null,
      scopeTitles: plan.documents.map((doc) => doc.title),
      exclusions: this.reviewExclusions(plan, this.session.harness.withheld('coherence.review')),
      ...(step.contextOverrides === undefined ? {} : { contextOverrides: copyContext(step.contextOverrides) }),
    });
  }

  private reviewReportOf(run: CoherenceRun, plan: ReviewExecutionPlan, approval: QueuedReviewApproval, usage: TaskReviewReport['usage']): TaskReviewReport {
    return {
      runId: run.id,
      outcome: run.status === 'partial' ? 'partial' : 'complete',
      findingsCount: run.findingsUpserted.length,
      scopeTitles: plan.documents.map((doc) => doc.title),
      routeLabel: approval.route.label,
      usage,
    };
  }

  private async reviewRunnerFor(task: TaskRecord, sessionId: string): Promise<TaskReviewRunner | string> {
    const approval = task.review;
    if (approval === undefined) return t`This task has no review approval.`;
    const profile = this.providers.get(approval.route.profileId);
    if (profile === undefined) return t`The review's provider is no longer available. Add it again in Settings › Providers.`;
    const [, harness] = await Promise.all([loadHarnessModule(), this.session.harnessReady()]);
    const gateway = this.providers.gateway;
    const turnId = `${task.id}.review`;
    const languages = this.languagePolicy();
    return async (current, host) => {
      const plan = approval.plan;
      const existingRun = current.reviewRunId === undefined ? undefined : this.session.coherenceFile()?.runs.find((run) => run.id === current.reviewRunId);
      if (existingRun !== undefined) {
        await this.session.saved();
        const checkpoint = current.reviewCheckpoint;
        const usage = checkpoint !== undefined && typeof checkpoint.modelCalls === 'number' && checkpoint.usageSource !== undefined
          ? { modelCalls: checkpoint.modelCalls, source: checkpoint.usageSource }
          : { modelCalls: 0, source: 'unknown' as const };
        const report = this.reviewReportOf(existingRun, plan, approval, { modelCalls: usage.modelCalls, promptTokens: existingRun.tokens?.promptTokens ?? 0, completionTokens: existingRun.tokens?.completionTokens ?? 0, source: usage.source });
        return { status: report.outcome, report };
      }
      const total = reviewCallCap(approval.callBound);
      const revalidate = (): void => {
        const problem = this.reviewBoundaryProblem(approval);
        if (problem !== null) throw new Error(problem);
      };
      const withheld = harness.withheld('coherence.review');
      const excluded = excludedBy(withheld);
      const model = backgroundCoherenceModel(gateway, profile, { turnId, sessionId, model: approval.route.model, ...(approval.route.thinking === undefined ? {} : { thinking: approval.route.thinking }), languages }, () => { revalidate(); host.fence(); });
      const resume = current.reviewCheckpoint;
      const baseline = gateway.ledger.turnTotals(turnId);
      const prior = resume === undefined
        ? { calls: 0, source: 'reported' as const, known: true }
        : typeof resume.modelCalls === 'number' && resume.usageSource !== undefined
          ? { calls: resume.modelCalls, source: resume.usageSource, known: true }
          : { calls: 0, source: 'unknown' as const, known: false };
      const accounting = (): { modelCalls: number; source: 'reported' | 'estimated' | 'unknown' } => {
        if (!prior.known) return { modelCalls: 0, source: 'unknown' };
        const totals = gateway.ledger.turnTotals(turnId);
        const modelCalls = prior.calls + Math.max(0, totals.requests - baseline.requests);
        if (modelCalls === 0) return { modelCalls: 0, source: 'unknown' };
        const newEstimated = Math.max(0, totals.estimatedRequests - baseline.estimatedRequests);
        const source = prior.source === 'unknown' ? 'unknown' : prior.source === 'estimated' || newEstimated > 0 ? 'estimated' : 'reported';
        return { modelCalls, source };
      };
      let lastCheckpoint: ReviewCheckpoint | undefined;
      const persistAccounting = async (checkpoint: ReviewCheckpoint): Promise<void> => {
        if (!prior.known) {
          await host.checkpoint(checkpoint);
          return;
        }
        const usage = accounting();
        await host.checkpoint({ ...checkpoint, modelCalls: usage.modelCalls, usageSource: usage.source });
      };
      await host.phase('extracting', (resume?.extractedDocIds.length ?? 0) + (resume?.verifiedBatches ?? 0), total);
      let computed: ReviewComputed;
      try {
        computed = await computeReview(this.session.state, this.session.coherenceFile() ?? emptyCoherenceFile(), plan, {
          model,
          approved: true,
          context: reviewContextOf(withheldState(this.session.state, withheld), approval.contextOverrides),
          signal: host.signal,
          ...(excluded === undefined ? {} : { isExcluded: excluded }),
          ...(resume === undefined ? {} : { resumeFrom: resume }),
          beforeCall: async () => { revalidate(); await host.reserve(); },
          yieldToHost: async () => {
            await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
            if (host.signal.aborted) throw new Error(t`The review was cancelled.`);
          },
          onCheckpoint: async (checkpoint) => {
            lastCheckpoint = checkpoint;
            await persistAccounting(checkpoint);
            const done = checkpoint.extractedDocIds.length + checkpoint.verifiedBatches;
            await host.phase(checkpoint.extractedDocIds.length < plan.scopeDocIds.length ? 'extracting' : 'verifying', done, total);
          },
        });
      } finally {
        await persistAccounting(lastCheckpoint ?? resume ?? emptyReviewCheckpoint()).catch(() => undefined);
      }
      if (host.signal.aborted) return { status: 'cancelled' };
      await host.phase('publishing', total, total);
      revalidate();
      const currentFile = this.session.coherenceFile();
      if (currentFile === undefined) return { status: 'failed', error: t`No findings file is open for this project, so the review cannot publish.` };
      if (host.signal.aborted) return { status: 'cancelled' };
      const result = publishReview(currentFile, computed, { now: new Date(this.clock()), ...(current.reviewRunId === undefined ? {} : { runId: current.reviewRunId }) });
      if (host.signal.aborted) return { status: 'cancelled' };
      this.session.applyCoherenceFile(result.file);
      await this.session.saved();
      const usage = accounting();
      const report = this.reviewReportOf(result.run, plan, approval, { modelCalls: usage.modelCalls, promptTokens: computed.promptTokens, completionTokens: computed.completionTokens, source: usage.source });
      return { status: result.status, report };
    };
  }

  /** The configured routes a writer may explicitly choose for a transcription's second read. */
  transcriptionRoutes(): readonly { profileId: string; model?: string; label: string; vision: boolean }[] {
    return this.providers.list().map((profile) => ({
      profileId: profile.id,
      model: profile.defaultModel,
      label: `${profile.name}, ${profile.defaultModel}`,
      vision: this.providers.gateway.modelCaps(profile.id, profile.defaultModel).vision === true,
    }));
  }

  /** Resolves one route without silently substituting another profile or the primary model. */
  private transcriptionRoute(profileId: string | undefined, model: string | undefined) {
    const id = profileId ?? this.providers.active()?.id;
    if (id === undefined) return undefined;
    const profile = this.providers.get(id);
    if (profile === undefined) return undefined;
    const concrete = model ?? profile.defaultModel;
    return {
      profileId: id,
      model: concrete,
      label: `${profile.name}, ${concrete}`,
      vision: this.providers.gateway.modelCaps(id, concrete).vision === true,
    };
  }

  /** The interface and project languages, read once at the start of each turn (i18n §6.1). */
  private languagePolicy(): LanguagePolicy {
    return { ui: uiLocale(), project: this.session.state.manifest.project.language ?? 'en' };
  }

  /** The sink and the clock the providers lend a session (agent-harness §5.2). A bare stand-in for the providers lends neither. */
  private readonly traceSink = (): TraceSink | undefined => (this.providers as Partial<ProviderService>).trace?.sink();
  private readonly clock = (): number => (this.providers as Partial<ProviderService>).now?.() ?? Date.now();

  /**
   * The assembler's config for a session (context-assembly §3, §5): the writer's budgets from Settings, read at each call, and the
   * limits of the model `pins` names, so a step's preview carries the window and the cost the plan card shows. A config that names
   * its own limits (a test's) keeps them.
   */
  private contextConfigFor(pins: () => LimitPins | undefined): () => ContextConfig {
    return () => {
      const pinned = pins();
      const gateway = (this.providers as Partial<ProviderService>).gateway;
      const model: ContextConfig['model'] = pinned === undefined || gateway === undefined ? undefined : gateway.modelLimits(pinned.profileId, pinned.model, pinned.thinking);
      return { formatTime: localClockTime, ...(model === undefined ? {} : { model }), ...this.contextConfig() };
    };
  }

  /** The agent loop's download and the session's harness, both loaded (lazy-harness.ts). Every turn and task waits here first. */
  private async harnessLoop(): Promise<HarnessModule> {
    const [loop] = await Promise.all([loadHarnessModule(), this.session.harnessReady()]);
    return loop;
  }

  private nextSessionTurn(role: TaskRole): number {
    const name = role === 'chat' ? this.sessionId : `${this.sessionId}.${role}`;
    const prefix = `${name}.turn-`;
    const ids = [...this.runForTurn.keys(), ...this.providers.gateway.ledger.turnRows().map((row) => row.turnId)];
    const seed = this.conversation?.nextTurn?.[role] ?? 1;
    return ids.reduce((next, id) => {
      const number = id.startsWith(prefix) ? Number(id.slice(prefix.length)) : 0;
      return Number.isSafeInteger(number) && number >= 0 ? Math.max(next, number + 1) : next;
    }, Number.isSafeInteger(seed) && seed > 0 ? seed : 1);
  }

  private contextCompute(): ContextComputeAsync | undefined {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return undefined;
    return (input, role, languages, signal) => this.session.harnessWorker().assemble(input, role, languages, signal);
  }

  /** The session of a task role, made on its first use (see `sessions`). The harness has loaded (`harnessLoop`) before this runs. */
  /** The live unattended run, if one is: its handle, how many jobs have ended, and the report when it finishes. */
  private unattendedRun: { readonly handle: UnattendedRunHandle; readonly total: number; done: number; report: MorningReport | null } | null = null;

  private sessionFor(role: TaskRole, loop: HarnessModule): AgentSession {
    const kept = this.sessions.get(role);
    if (kept !== undefined) return kept;
    const harness = this.session.harness.withRules(() => this.goalScope === null ? { rules: [] } : loop.goalRules(undefined, this.goalScope, this.session.state)());
    const agent = loop.createAgentSession({
      harness,
      gateway: this.providers.gateway,
      // A model hook is pinned to the Background role's own destination: its consent names one profile, and the turn's request carries
      // that as its approved route, so it is never routed by a step.
      modelHookRoute: () => pinsOf(this.providers.resolveForRole?.('background')),
      pictureOutbox: this.session.pictureOutbox,
      transcribe: (input) => this.session.transcribePictures(input),
      transcriptionRoute: (profileId, model) => this.transcriptionRoute(profileId, model),
      languages: () => this.languagePolicy(),
      context: loop.createContextPort({ state: this.session.state, config: this.contextConfigFor(() => this.limitPins.get(role) ?? pinsOf(this.providers.resolveForRole?.(role))), withheld: (tool) => harness.withheld(tool) }),
      decide: (pending) => this.decide(pending),
      emit: (event) => this.onEvent(event),
      role,
      sessionId: role === 'chat' ? this.sessionId : `${this.sessionId}.${role}`,
      history: recentSessionTurns(this.turns, this.conversation?.turns.filter((ref) => ref.role === role) ?? [], this.presentations),
      ...(this.conversation?.summaries?.[role] === undefined ? {} : { summary: this.conversation.summaries[role] }),
      nextTurn: this.nextSessionTurn(role),
      usageSessionId: this.sessionId,
      clock: this.clock,
      trace: () => {
        const sink = this.traceSink();
        return sink === undefined ? undefined : { write: (record) => {
          if (record.kind === 'turn.end') this.endTrace = record;
          else if (record.kind === 'turn.start') {
            this.tracedTurnId = record.turnId;
            this.writeTrace({ ...record, at: this.startupTrace[0]?.at ?? record.at });
            for (const pending of this.startupTrace) this.writeTrace({ kind: 'machine', turnId: record.turnId, machine: agentControllerTable.id, ...pending });
            this.startupTrace = [];
            // A replay runs on the project as the turn found it, which nothing else keeps (agent-harness §8.1).
            this.keepSnapshot(record.turnId);
          }
          else this.writeTrace(record);
        } };
      },
      loadEveryTool: this.loadEveryTool,
      beforeStage: (offer) => this.askOffer(offer),
      reviewOffer: (step, plan) => this.reviewOfferFor(step, plan),
      mode: () => this.mode(),
      lockAuto: () => this.agentSettings().lockAuto,
      draftReview: () => ({ review: this.agentSettings().reviewDrafts, autoRevise: this.agentSettings().autoReviseDrafts }),
      budget: () => {
        // The model-call bound is read at each turn; the time limit is the meter's, not a turn budget.
        const { maxActiveMinutes: _minutes, ...budget } = this.agentSettings().budget;
        // A task's cap can only lower the writer's limit, never raise it.
        return this.runCalls === null ? budget : { ...budget, maxModelCalls: Math.min(budget.maxModelCalls ?? Infinity, this.runCalls) };
      },
      // A goal run's iterations spend from one meter across turns; an ordinary turn carries its own (`turnWith`).
      meter: () => this.goalMeter ?? this.meter ?? undefined,
      beforeAutoApply: (card) => this.beforeAutoApply(card),
      runLog: {
        required: () => this.goalRunning !== null,
        port: this.runLog,
        projectId: this.session.projectId,
        // A step's record is written only once the project holds the step, so "applied" in the log means saved.
        flush: () => this.session.saved(),
        beforeWrite: (runId) => this.session.captureRunBaseline(runId),
        onNotice: (message) => {
          this.message = message;
          this.bump();
        },
      },
    });
    this.sessions.set(role, agent);
    this.conversationAgents.set(this.sessionId, this.sessions);
    return agent;
  }

  /** The session a task is staged with: the Background role's profile, the task's id as its name, and no way to decide a card. */
  private async agentForTask(sessionId: string, maxModelCalls: number, task?: TaskRecord): Promise<TaskAgent | string> {
    const consent = task?.recurringTaskId === undefined ? undefined : (await TaskConsents.open(this.session.projectId)).get(task.recurringTaskId);
    const fence = (): void => {
      if (task?.recurringTaskId === undefined) return;
      const current = this.session.tasksHome()?.current().tasks.find((entry) => entry.id === task.recurringTaskId);
      if (current === undefined || !current.enabled || current.body.kind !== 'plan' || bodyHash(current) !== task.recurringHash
        || bodyHash({ ...current, body: { kind: 'plan', steps: task.steps } }) !== task.recurringHash
        || current.permission !== task.recurringPermission || (current.maxModelCalls ?? 1) !== task.cap
        || effectiveWhenDue(current, consent) !== 'run') {
        throw new Error(t`This task is no longer allowed to start by itself. Review its allowance before running it again.`);
      }
    };
    fence();
    const resolved = this.providers.resolveForRole?.('background');
    const profile = resolved?.profile ?? this.providers.active();
    if (profile === undefined) return noProviderText();
    this.session.setPictureVision(() => this.providers.gateway.modelCaps(profile.id, resolved?.model).vision === true);
    const [loop, harness] = await Promise.all([loadHarnessModule(), this.session.harnessReady()]);
    return loop.createAgentSession({
      harness,
      gateway: {
        ...this.providers.gateway,
        complete: (request, signal, beforeSend) => this.providers.gateway.complete(request, signal, () => { fence(); beforeSend?.(); }),
        completeOnce: (request, signal, beforeSend) => this.providers.gateway.completeOnce(request, signal, () => { fence(); beforeSend?.(); }),
      },
      pictureOutbox: this.session.pictureOutbox,
      transcribe: (input) => this.session.transcribePictures(input),
      transcriptionRoute: (profileId, model) => this.transcriptionRoute(profileId, model),
      context: loop.createContextPort({ state: this.session.state, config: this.contextConfigFor(() => pinsOf(resolved) ?? { profileId: profile.id }), withheld: (tool) => harness.withheld(tool), computeAsync: this.contextCompute() }),
      // Staging shows no card. A card that did arrive would be cancelled, so nothing here waits on a writer who is not looking.
      decide: async () => ({ action: 'cancel' }),
      languages: () => this.languagePolicy(),
      role: 'background',
      sessionId,
      usageSessionId: this.sessionId,
      maxModelCalls: Math.min(maxModelCalls, this.agentSettings().budget.maxModelCalls ?? 8),
      clock: this.clock,
      trace: this.traceSink,
      loadEveryTool: this.loadEveryTool,
      profileId: profile.id,
      ...(resolved?.model === undefined ? {} : { model: resolved.model }),
      ...(resolved?.thinking === undefined ? {} : { thinking: resolved.thinking }),
    });
  }

  /**
   * One unattended job's planner session (agent-harness §14): the same wiring a staged task gets, except the decider
   * is the run's staging decider and the events go to the run, so what it stages is collected for the morning's review.
   * No card ever waits on the writer: the decider answers every one.
   */
  private async agentForUnattended(
    sessionId: string,
    maxModelCalls: number,
    decide: (pending: PendingCard) => Promise<Decision>,
    emit: (event: AgentEvent) => void,
    meter: BudgetMeter,
  ): Promise<AgentSession | string> {
    const resolved = this.providers.resolveForRole?.('background');
    const profile = resolved?.profile ?? this.providers.active();
    if (profile === undefined) return noProviderText();
    this.session.setPictureVision(() => this.providers.gateway.modelCaps(profile.id, resolved?.model).vision === true);
    const [loop, harness] = await Promise.all([loadHarnessModule(), this.session.harnessReady()]);
    return loop.createAgentSession({
      harness,
      gateway: this.providers.gateway,
      pictureOutbox: this.session.pictureOutbox,
      transcribe: (input) => this.session.transcribePictures(input),
      transcriptionRoute: (profileId, model) => this.transcriptionRoute(profileId, model),
      context: loop.createContextPort({ state: this.session.state, config: this.contextConfigFor(() => pinsOf(resolved) ?? { profileId: profile.id }), withheld: (tool) => harness.withheld(tool), computeAsync: this.contextCompute() }),
      decide,
      emit,
      meter: () => meter,
      languages: () => this.languagePolicy(),
      role: 'background',
      sessionId,
      usageSessionId: this.sessionId,
      maxModelCalls,
      clock: this.clock,
      trace: this.traceSink,
      loadEveryTool: this.loadEveryTool,
      profileId: profile.id,
      ...(resolved?.model === undefined ? {} : { model: resolved.model }),
      ...(resolved?.thinking === undefined ? {} : { thinking: resolved.thinking }),
    });
  }

  /**
   * Starts an unattended run (agent-harness §14): the jobs run one at a time, each as a task of kind `unattended` in the
   * writer's Inbox, everything they stage lands there keyed so a resume never duplicates, and the morning report is the
   * run's answer. The reason a run may not start, in words, or the handle when it may.
   */
  async startUnattended(
    jobs: readonly UnattendedJob[],
    policy: UnattendedPolicy,
  ): Promise<{ readonly ok: true; readonly handle: UnattendedRunHandle } | { readonly ok: false; readonly reason: string }> {
    const problem = unattendedPolicyProblem(policy);
    if (problem !== undefined) return { ok: false, reason: problem };
    const meter = createBudgetMeter(policy.limits);
    const wakeLock = typeof navigator === 'undefined' ? undefined : createWakeLockRequest(navigator as Pick<Navigator, 'wakeLock'>);
    const runJob = async (job: UnattendedJob, decide: (pending: PendingCard) => Promise<Decision>, signal?: AbortSignal): Promise<UnattendedJobOutcome> => {
      if (job.kind !== 'intent') return { ok: false, reason: t`A goal cannot run unattended in this build yet.` };
      const queued = await this.tasks.enqueueUnattended(job.intent, Math.max(1, Math.floor((policy.limits.maxTokens ?? 100_000) / 10_000)));
      if (!queued.ok) return { ok: false, reason: queued.reason };
      const task = queued.task;
      const sessionId = `${this.sessionId}.unattended.${task.id}`;
      const stagedKeys = new Set<string>();
      const persistStaged: Promise<void>[] = [];
      let stagedPersistError: string | null = null;
      let stepBase = 0;
      const emit = (event: AgentEvent): void => {
        if (event.type !== 'staged') return;
        // Each staged step becomes one reviewable item, keyed by its turn and step so a resume never duplicates it.
        // Its step index is into the task's growing step list, not the event's: two cards of one turn must not collide.
        const items = event.steps.map((entry, index) => ({
          key: `${event.turnId}/${stepBase + index}`,
          step: stepBase + index,
          state: 'staged' as const,
          proposal: entry.proposal,
        }));
        stepBase += event.steps.length;
        for (const item of items) stagedKeys.add(item.key);
        // The job is not done until its staged items are durable: a reload before then must not lose what the report claims was staged.
        // The steps go with them, so the review of the ready task rebuilds the plan the live card would have shown.
        const steps = event.steps.map((entry) => entry.step);
        persistStaged.push(Promise.all([
          this.tasks.addStagedItems(task.id, items),
          this.tasks.addUnattendedSteps(task.id, steps),
        ]).then(() => undefined).catch((error: unknown) => {
          stagedPersistError = error instanceof Error ? error.message : t`the staged items could not be saved`;
        }));
      };
      let agent: Awaited<ReturnType<typeof this.agentForUnattended>>;
      try {
        agent = await this.agentForUnattended(sessionId, Math.max(1, this.agentSettings().budget.maxModelCalls ?? 8), decide, emit, meter);
      } catch (error) {
        // A rejected initialization must not strand the persisted task in queued: it is terminal before the reason returns.
        await this.tasks.advanceUnattended(task.id, 'fail');
        return { ok: false, reason: error instanceof Error ? error.message : t`the job failed` };
      }
      if (typeof agent === 'string') {
        await this.tasks.advanceUnattended(task.id, 'fail');
        return { ok: false, reason: agent };
      }
      await this.tasks.advanceUnattended(task.id, 'pump');
      await this.tasks.advanceUnattended(task.id, 'agent-ready');
      try {
        const report = await agent.submit(job.intent, signal === undefined ? {} : { signal });
        await Promise.all(persistStaged);
        if (stagedPersistError !== null) {
          await this.tasks.advanceUnattended(task.id, 'fail');
          return { ok: false, reason: stagedPersistError };
        }
        if (stagedKeys.size > 0) await this.tasks.advanceUnattended(task.id, 'ready');
        const staged = report.staged?.length ?? stagedKeys.size;
        const applied = report.steps.filter((step) => step.status === 'done').length;
        if (report.status === 'failed' || report.status === 'cancelled') {
          if (report.status === 'cancelled') {
            await this.tasks.advanceUnattended(task.id, 'cancel');
            await this.tasks.advanceUnattended(task.id, 'settle');
          } else {
            await this.tasks.advanceUnattended(task.id, 'fail');
          }
          return { ok: false, reason: report.summary };
        }
        if (stagedKeys.size === 0) await this.tasks.advanceUnattended(task.id, 'complete');
        return { ok: true, report, staged, applied };
      } catch (error) {
        await Promise.all(persistStaged);
        await this.tasks.advanceUnattended(task.id, 'fail');
        return { ok: false, reason: error instanceof Error ? error.message : t`the job failed`, providerFailure: true };
      } finally {
        if (this.unattendedRun !== null) {
          this.unattendedRun.done += 1;
          this.bump();
        }
      }
    };
    const handle = startUnattendedRun(jobs, policy, { meter, runJob, ...(wakeLock === undefined ? {} : { wakeLock }) });
    const tracked = { handle, total: jobs.length, done: 0, report: null as MorningReport | null };
    this.unattendedRun = tracked;
    this.bump();
    void handle.report.then((report) => {
      tracked.report = report;
      this.bump();
      if (document.hidden) this.notifyUnattendedDone(report);
    });
    return { ok: true, handle };
  }

  /** What the panel shows of the live or just-finished unattended run; null before the first run of this visit. */
  unattendedState(): { readonly running: boolean; readonly done: number; readonly total: number; readonly report: MorningReport | null } | null {
    if (this.unattendedRun === null) return null;
    return { running: this.unattendedRun.report === null, done: this.unattendedRun.done, total: this.unattendedRun.total, report: this.unattendedRun.report };
  }

  /** The writer stops the live unattended run: the active job's turn is cut and the queue behind it never starts. */
  stopUnattended(): void {
    this.unattendedRun?.handle.stop();
  }

  /** The run ended out of sight: a notification, only when the writer already allows them. Never a prompt out of the blue. */
  private notifyUnattendedDone(report: MorningReport): void {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const done = report.jobs.filter((job) => job.status === 'done').length;
    const title = t`Overnight run finished`;
    const body = t`${{ done: formatCount(done) }} of ${{ total: formatCount(report.jobs.length) }} jobs finished. What they wrote waits in the Review Inbox.`;
    new Notification(title, { body });
  }

  /** The queue changed: the panel redraws, and a task that reached a state the writer should hear about is announced. */
  private onTasksChanged(): void {
    for (const task of this.tasks.snapshot()) {
      if (this.taskStatus.get(task.id) === task.status) continue;
      const known = this.taskStatus.has(task.id);
      this.taskStatus.set(task.id, task.status);
      // The statuses a project opens with are not news; a change after that is.
      if (known || task.status === 'ready') this.announcement = announcementFor(task) || this.announcement;
    }
    this.bump();
  }

  /* ------------------------------------------------------------------ *
   * Review (editor-engine §15)
   * ------------------------------------------------------------------ */

  /**
   * The editor of `docId` asks whether the store change it just saw is the landing of a draft the writer approved. It is, once: the
   * record is spent by the question, so an undo or a restore that follows is not mistaken for another apply. A scene drafted by
   * more than one step answers with those steps in order. The controller remembers only the step per document: `revision` is
   * echoed back as the caller passed it, never matched.
   */
  consumeApply(docId: string, revision: number): AgentApply | null {
    const waiting = this.armed.get(docId);
    const toolCallId = waiting?.shift();
    if (toolCallId === undefined) return null;
    if (waiting?.length === 0) this.armed.delete(docId);
    return { docId, revision, toolCallId };
  }

  /** The turn that made the step `toolCallId`, or `null` when the controller does not know it. */
  turnOf(toolCallId: string): string | null {
    return this.appliedIn.get(toolCallId) ?? null;
  }

  /** An open editor in review mode says what it holds marked, so a turn's card can show and resolve it. `null` when it goes. */
  setReview(docId: string, hold: ReviewHold | null): void {
    if (hold === null) this.reviewing.delete(docId);
    else this.reviewing.set(docId, hold);
    this.bump();
  }

  /**
   * Keeps (`accept`: nothing the store holds changes) or puts back (`reject`: the stored scenes change, as the writer's own edit) every
   * suggestion the turn left. Returns how many were resolved.
   */
  resolveReview(turnId: string, mode: 'accept' | 'reject'): number {
    let resolved = 0;
    for (const hold of this.reviewing.values()) resolved += hold.resolve(turnId, mode);
    return resolved;
  }

  /* ------------------------------------------------------------------ *
   * Lifecycle
   * ------------------------------------------------------------------ */

  /** Ends the controller. A decision still waiting is cancelled, so the turn ends and nothing is left parked. */
  detach(): void {
    this.letGoOfUsage();
    this.letGoOfUsage = () => undefined;
    this.letGoOfRetention();
    this.letGoOfRetention = () => undefined;
    const resolve = this.resolveDecision;
    this.retireApproval(this.approving?.token ?? null);
    this.dropOffer();
    this.preparedReview = null;
    this.preparedOfferApproval = null;
    this.preparedOffer = null;
    this.move({ type: 'detach' });
    this.clearGhosts();
    resolve?.({ action: 'cancel' });
    // The queue stops with the panel: a task in flight is interrupted and can be resumed when the project is open again.
    this.queueWork = this.queueWork.then(() => this.tasks.close());
    this.bump();
  }

  /**
   * The panel that shows this controller is (again) on screen. React runs effects twice in development, so a controller is
   * detached and attached again before the first screen is drawn; a detach is therefore not the end of the controller.
   */
  attach(): void {
    this.letGoOfUsage();
    this.letGoOfUsage = this.providers.gateway.ledger.subscribe(() => this.bump());
    this.move({ type: 'attach' });
    this.letGoOfRetention();
    this.letGoOfRetention = this.session.addRetentionRoot(
      valueRetentionRoot(t`the agent’s drafts`, () => {
        // A round trip through JSON: a value that cannot be written out cannot be read for the pictures it names, and a root that
        // cannot be read refuses the sweep rather than counting as empty.
        const held = { pending: this.pending, ghosts: this.ghosts, streams: [...this.streams], notes: this.pendingNotes, tasks: this.tasks.snapshot() };
        return JSON.parse(JSON.stringify(held)) as unknown;
      }),
    );
    void this.loadSessions().then(() => this.loadInterrupted()).then(() => this.loadGoals());
    this.queueWork = this.queueWork.then(() => this.tasks.open());
    // Registered here, where the panel that shows the controller attaches it, so a controller React discarded (StrictMode builds
    // one twice) is never the one a findings panel reaches.
    registerAgent(this.session, this);
  }
}
