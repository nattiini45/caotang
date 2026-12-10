/** The agent controller's public shapes: what a turn is submitted with, what the panel's snapshot holds, and its cards' views. */
import type { ProfileView, TaskRole, UsageTotals } from '@caotang/gateway';
import type {
  AgentAttachment,
  BudgetSpend,
  ContextOverrides,
  PendingCard,
  PermissionMode,
  PlanOffer,
  RunLimits,
  RunRecord,
  SubmitOptions as SessionSubmitOptions,
  ToolName,
} from '@caotang/harness';
import type { DeterministicCheckId, ScopeSpec } from '@caotang/coherence';
import type { AgentSessionRow, SessionSummary } from '@caotang/store';

import type { GoalWatchView } from './goal-watch.js';
import type { DraftCheck, GhostView, TurnView } from './agent-model.js';
import type { TaskStore } from './task-store.js';
import type { TaskView } from './task-model.js';
import type { CommandNote } from './slash-model.js';
import type { UsageGroup } from './usage-model.js';
import type { SessionSelection } from './agent-session-state.js';
import type { SaveChannelState } from './save-channel.js';
import type { AgentState } from './agent-state.js';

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
  readonly phase: AgentState['kind'];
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
