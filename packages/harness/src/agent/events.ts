/**
 * What an agent turn emits and what it returns — agent-harness §2 (the report), §5 (the activity
 * log and the checkpoint row) and §8 (the stream the panel renders).
 *
 * These are plain values. The session emits them in order; a panel renders them, and an eval
 * asserts on them. Nothing here depends on a renderer.
 */

import type { CitationRecord } from '../tools/source-cite-port.js';
import type { CritiqueNote } from './roles.js';
import type { CommandError } from '@caotang/bus';

import type { ContextMeter, LayerReport, PromptPreview, SessionSummary } from '@caotang/context';
import type { TaskRole, TurnUsageRow } from '@caotang/gateway';

import type { HookRun } from '../hooks.js';
import type { AskBack, PlanStep } from '../plan.js';
import type { PlanCardView, PlanEdit, StatusCard } from './cards.js';
import type { BudgetSpend, BudgetStop, RunLimits } from './budget.js';
import type { Finding } from './drafting.js';
import type { BudgetUse, PermissionMode } from './mode.js';
import type { TurnCacheUse } from './cache-watch.js';
import type { ClearedToolResult } from './window.js';

/** One tool call as it ran, in order. An eval's trace matcher reads these (agent-harness §9). */
export interface TraceEntry {
  readonly tool: string;
  readonly callId: string;
  /** `ok` ran and succeeded; `refused` was refused by its gate, its validation or its apply; `not-run` a step a failure stopped before. */
  readonly outcome: 'ok' | 'refused' | 'not-run';
  readonly code?: CommandError['code'];
  readonly params: Readonly<Record<string, unknown>>;
  /** Set for a row a delegated agent made (agent-harness §2): `turn-3/reader#1`. Its `callId` is derived from the turn and this path. */
  readonly agentPath?: string;
}

/** One card decision the turn was asked for, and what the user chose. */
export interface CardRecord {
  readonly kind: 'plan' | 'confirm' | 'auto';
  readonly tools: readonly string[];
  readonly decision: 'approved' | 'cancelled' | 'staged' | 'auto';
  /** How many times the card was edited before the decision. */
  readonly edits: number;
  /** How many times the user asked for a draft again. */
  readonly retries: number;
}

/** What one step of a turn did, for the report. */
export interface StepRecord {
  readonly index: number;
  readonly tool: string;
  readonly expect: string;
  readonly status: 'done' | 'failed' | 'cancelled' | 'staged';
  /** An external call that was sent and then timed out or was cancelled: the server may already have done part of the work. Such a step counts as spent against the step limit. */
  readonly mayHaveActed?: true;
  readonly summary?: string;
  readonly data?: Readonly<Record<string, unknown>>;
  readonly error?: string;
}

export type TurnStatus = 'replied' | 'applied' | 'failed' | 'cancelled';

export type TurnPhase = 'started' | 'planning' | 'awaiting-approval' | 'running' | 'retrying' | 'done' | 'failed' | 'cancelled';

/** The writer stopped the turn (agent-harness §2, "Stop and steer"): the phase it was in when the stop took effect. */
export interface TurnStop {
  readonly by: 'user';
  readonly during: TurnPhase;
}

/** A note the writer sent to a running turn. It reaches the model at the next planner request, one user message per note. */
export interface SteeringNote {
  readonly noteId: string;
  readonly text: string;
  /** The model call it was sent with. Absent when the turn ended before the note could be delivered. */
  readonly deliveredAtCall?: number;
}

/** The compact turn summary (agent-harness §2 step 5): what changed, the undo group, and what it cost. */
export interface CompactionActivity {
  readonly at: number;
  readonly origin: SessionSummary['origin'];
  readonly role: TaskRole;
  readonly status: 'replied' | 'failed' | 'cancelled';
  readonly covers: SessionSummary['covers'];
  readonly usage: readonly TurnUsageRow[];
}

export interface TurnReport {
  readonly turnId: string;
  readonly status: TurnStatus;
  /** The reply's text, when the turn ended with an answer. */
  readonly text?: string;
  readonly summary: string;
  /**
   * The citations `source.cite` recorded this turn (sources-and-evidence.md §5.1), in the order they were cited. The panel
   * renders its chips from these records, never from the answer's prose (§5.2). Absent when the turn cited nothing.
   */
  readonly citations?: readonly CitationRecord[];
  readonly external?: boolean;
  readonly readPolicy?: string;
  readonly compactions?: readonly CompactionActivity[];
  readonly steps: readonly StepRecord[];
  readonly cards: readonly CardRecord[];
  readonly trace: readonly TraceEntry[];
  /** The bus undo group the turn's writes sit in. Reversing it is "restore to before this turn". */
  readonly undoGroupId?: string;
  /** Present when the turn stopped on something the user has to act on (agent-harness §2 step 4). */
  readonly askBack?: AskBack;
  /** Tokens this turn spent, read from the gateway's per-turn ledger rows (provider-gateway §6). */
  readonly tokens: { readonly promptTokens: number; readonly completionTokens: number; readonly requests: number };
  readonly usage?: readonly Readonly<TurnUsageRow>[];
  readonly costUsd?: number;
  /** What the context assembly left out of the prompt, and why (context-assembly §5). */
  readonly dropped: readonly string[];
  /** The model calls the turn made, in order, including retries. */
  readonly modelCalls: number;
  /** The planner replies the provider ended with `length`, parsed or not, at the request's cap or short of it (issue #97). Absent when none was. */
  readonly cutReplies?: number;
  /** Planner replies whose JSON or tool-call arguments did not parse and were answered back. Absent when none was. */
  readonly malformedReplies?: number;
  /**
   * What the turn's calls read from the provider's prompt cache, and each planner call that should have read it and did not, with
   * the likely cause (agent-harness §5, "Prompt cache"). Absent when no call reported a cache breakdown.
   */
  readonly cache?: TurnCacheUse;
  /** Present when the writer stopped the turn. `status` is then `cancelled`, and whatever was applied before the stop stays in the undo group. */
  readonly stop?: TurnStop;
  /** Present when the turn ended on a run limit (agent-harness §7.1): the limit, and for a refused call what it would have needed. `status` is `failed`, never `cancelled`. */
  readonly budgetStop?: BudgetStop;
  /** Present when the turn ended because a model call failed (auth, egress, 5xx/429 after the gateway's own retries, or a throw outside a step): `status` is `failed`, and the provider failed, not the plan. */
  readonly providerFailure?: true;
  /** The run's spend after this turn, when the session has a meter. */
  readonly spend?: BudgetSpend;
  /** The notes the writer sent during the turn, in order. A note without `deliveredAtCall` was not delivered: the turn ended first. */
  readonly steering?: readonly SteeringNote[];
  /** The permission mode the turn ended in (agent-harness §4). A switch in the middle of a turn applies from the next card. */
  readonly mode: PermissionMode;
  /** What the turn used of each budget dimension (agent-harness §4). */
  readonly budgetUse: BudgetUse;
  /** The write steps plan-only refused, in order, for the writer to run later: `submitPlan` takes them as they are. Absent when none was refused. */
  readonly heldSteps?: readonly PlanStep[];
  /** Steps whose cards were staged for the writer's review instead of applied, in an unattended run. Absent when none was. */
  readonly staged?: readonly StepRecord[];
  readonly heldRequiresRestart?: true;
  /** What the writer's hooks said on the turn's calls: a warning, a block or a note, in the order they spoke (hooks.md §7). Absent when none did. */
  readonly hooks?: readonly HookRun[];
  /** The slash command that started the turn (`draft`, without the slash), so the panel and an eval can tell `/draft` from a request typed in words. Absent for any other turn. */
  readonly command?: string;
}

/**
 * A decision the user makes on a card. A plan can be edited, and the edited card is shown again before it runs.
 * `acceptTruncated` is the explicit consent a cut draft needs: the provider stopped it at its output
 * limit, and approval keeps the cut text (context-assembly §5). Without it, a cut draft is not approvable.
 * A plan whose planner reply was cut (`PlanCardView.replyCut`) needs the same consent: it may be missing steps.
 */
export type Decision =
  | { readonly action: 'approve'; readonly acceptTruncated?: boolean }
  | { readonly action: 'cancel' }
  | { readonly action: 'retry' }
  | { readonly action: 'edit'; readonly edits: readonly PlanEdit[] }
  | { readonly action: 'revise'; readonly callId: string; readonly noteIds: readonly string[] }
  /**
   * Unattended runs only: keep the card's proposals for the writer's review, apply nothing, and let the
   * planner continue. Only a decider an unattended run hands the session may answer it; the panel never shows it.
   */
  | { readonly action: 'stage' };

/** A card that is waiting for a decision. The session asks `decide` with it and does not run anything until it answers. */
export interface PendingCard {
  readonly kind: 'plan' | 'confirm';
  readonly turnId: string;
  readonly card: PlanCardView;
}

/** How many model requests a turn may make unless the session says otherwise (agent-harness §2). */
export const DEFAULT_MAX_MODEL_CALLS = 8;

/** The review a ghost carries (agent-harness §8): the critic's notes, the introduced-finding count, whether a revision ran, and the keyed error of a malformed critique. */
export interface DraftReviewView {
  readonly notes: readonly CritiqueNote[];
  readonly introduced: number;
  readonly critiqueError?: string;
  readonly revisions: 0 | 1;
}

export type AgentEvent =
  /** A phase change. `started` carries the mode the turn begins in. */
  | { readonly type: 'turn'; readonly turnId: string; readonly phase: TurnPhase; readonly mode?: PermissionMode }
  | { readonly type: 'model.delta'; readonly turnId: string; readonly delta: string }
  /** A model request is about to be sent: how many the turn has made, this one included, and its bound. The task list's footer reads it (§8). */
  | { readonly type: 'model.call'; readonly turnId: string; readonly used: number; readonly limit: number }
  /**
   * Reasoning text as the model streams it (the provider's thinking channel). The panel folds it into a collapsed
   * "Thinking" block (ui-modules §1); the replayable blocks a reply carries on its terminal chunk are context for the
   * next request, not panel text, and are never emitted here.
   */
  | { readonly type: 'model.reasoning'; readonly turnId: string; readonly delta: string }
  /**
   * A scene draft's text as the model writes it (agent-harness §8): the ghost region of the scene streams it, and the completed
   * draft replaces it. `start` marks the first delta of a draft (or a redraft), so the region is emptied before the text arrives.
   */
  | { readonly type: 'draft.delta'; readonly turnId: string; readonly docTitle: string; readonly delta: string; readonly start?: boolean }
  | { readonly type: 'context'; readonly turnId: string; readonly layers: readonly Pick<LayerReport, 'id' | 'tokens'>[]; readonly dropped: readonly string[] }
  | { readonly type: 'context-meter'; readonly turnId: string; readonly meter: ContextMeter; readonly preview: PromptPreview }
  | { readonly type: 'context.cleared'; readonly turnId: string; readonly cleared: readonly ClearedToolResult[] }
  | { readonly type: 'session.compacted'; readonly turnId: string; readonly summary: SessionSummary; readonly tokens: { readonly promptTokens: number; readonly completionTokens: number } }
  | { readonly type: 'session.summary.changed'; readonly turnId: string; readonly role: TaskRole; readonly summary?: SessionSummary; readonly reason: 'coverage' | 'rewind' | 'restore' | 'undo-restore' | 'edit' }
  | { readonly type: 'session.compacting'; readonly turnId: string }
  | { readonly type: 'session.compaction'; readonly turnId: string; readonly activity: CompactionActivity }
  | { readonly type: 'card'; readonly turnId: string; readonly card: StatusCard }
  /** `auto` marks a card the mode's policy approved instead of the writer (agent-harness §4): it is shown collapsed, with an auto-approved badge. */
  | { readonly type: 'plan'; readonly turnId: string; readonly card: PlanCardView; readonly auto?: true }
  /** A card an unattended run staged for the writer's review: its steps and their proposals, exactly as review will apply them. */
  | { readonly type: 'staged'; readonly turnId: string; readonly kind: 'plan' | 'confirm'; readonly steps: readonly { readonly step: PlanStep; readonly proposal: unknown }[] }
  /** The ghost-preview handoff (agent-harness §8): a generated draft, waiting for apply, retry or discard. */
  | { readonly type: 'ghost'; readonly turnId: string; readonly callId: string; readonly docTitle: string; readonly text: string; readonly words: number; readonly cut?: boolean; readonly review?: DraftReviewView }
  /** The review before the ghost (agent-harness §8): what the critic and the continuity role said of a draft, emitted before its ghost row. */
  | { readonly type: 'review'; readonly turnId: string; readonly callId: string; readonly notes: number; readonly introduced: number; readonly revised: 0 | 1; readonly critiqueError?: string }
  | { readonly type: 'findings'; readonly turnId: string; readonly callId: string; readonly findings: readonly Finding[] }
  | { readonly type: 'ladder'; readonly turnId: string; readonly callId: string; readonly attempt: number; readonly askBack: AskBack }
  /** The checkpoint row (command-bus §5): the turn's undo group, and the label that says what one click does. */
  | { readonly type: 'checkpoint'; readonly turnId: string; readonly undoGroupId: string; readonly label: string; readonly note?: string; readonly mode: PermissionMode }
  /** The run's spend, after a model call was allowed and after it settled (agent-harness §7.1). Only a session with a meter emits it. */
  | { readonly type: 'budget'; readonly turnId: string; readonly spend: BudgetSpend; readonly limits: RunLimits }
  /** A hook spoke on one of the turn's calls: it warned, it blocked the step, or it added a note for the model (hooks.md §7). The status card shows it as a row. */
  | { readonly type: 'hook'; readonly turnId: string; readonly run: HookRun }
  /** A steering note reached the model: delivered with the request named in `note.deliveredAtCall`. */
  | { readonly type: 'steer'; readonly turnId: string; readonly note: SteeringNote }
  | { readonly type: 'report'; readonly turnId: string; readonly report: TurnReport };

/** The label every checkpoint row carries (agent-harness §5). */
export const CHECKPOINT_LABEL = 'restore to before this turn';

/**
 * The note a checkpoint row carries when the turn called an external tool (extensibility §6, "Undo semantics for mixed turns"):
 * restoring the turn reverses Caotang's own changes, and cannot reverse what the external server did.
 */
export const EXTERNAL_CHECKPOINT_NOTE = 'External side effects are not reversible. Restoring this turn puts back Caotang’s own changes only.';

/** The same note for a step's own menu, where the restore it offers starts at that step and not at the turn. */
export const STEP_EXTERNAL_CHECKPOINT_NOTE = 'External side effects are not reversible. Restoring from this step puts back Caotang’s own changes only.';

/** The note a checkpoint row carries when the turn was resumed after a reload: the undo of a turn reaches what it applied since. */
export const RESUMED_CHECKPOINT_NOTE =
  'This turn was resumed after a reload. Restoring it puts back only what it applied since; the steps applied before the reload are kept.';
