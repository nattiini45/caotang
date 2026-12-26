/** types — the loop public types and the turn internal shapes, shared by every phase module. Used by `loop.ts` and every phase module. */

import { type CommandError, type Result, type UndoOutcome } from '@caotang/bus';
import { type AssembledPrompt, type ContextMeter, type ContextOverrides, type AgentAttachment, type PromptPreview, type RecentTurn, type SessionSummary } from '@caotang/context';
import { type AttemptTarget, type ChatMessage, type ThinkingLevel, type ToolCall as WireToolCall, type ToolDef } from '@caotang/gateway';
import { type AskBack, type Plan, type PlanStep } from '../../plan.js';
import type { SourcedRule } from '../../rules.js';
import type { ToolName } from '../../metadata.js';
import { type HookRun } from '../../hooks.js';
import { type TurnMarker } from '../turn-marker.js';
import { type LlmCategory, type ReviewPlan } from '@caotang/coherence';
import type { PictureTranscriptionPlan } from '../../tools/transcription.js';
import { type PermissionMode, type TurnBudget } from '../mode.js';
import { type EditableSteps, type StatusCard, type StepCost } from '../cards.js';
import { type BudgetMeter, type BudgetSpend, type BudgetStop } from '../budget.js';
import { type CardRecord, type CompactionActivity, type StepRecord, type TraceEntry, type TurnPhase, type TurnReport, type TurnStatus, type TurnStop } from '../events.js';
import { type ModelCall } from '../drafting.js';
import { type TaintRef } from '@caotang/mcp-client';
import { type CacheWatch } from '../cache-watch.js';
import { type ModelHook } from '../../model-hooks.js';
import { type LanguagePolicy } from '../context.js';
import { type ReviewCallBound, type StepRevisions } from '../background.js';
import { type OutsidePrompt, type RunWriter } from '../run-log.js';

export interface TranscriptionRouteInfo {
  readonly profileId: string;
  readonly model: string;
  readonly label: string;
  readonly vision: boolean;
}

export interface TranscriptionGenerationInput {
  readonly plan: PictureTranscriptionPlan;
  readonly model: ModelCall;
  /** Present exactly when the plan names a second read; separately pinned to its explicit route. */
  readonly secondModel?: ModelCall;
}


/** The plan a writer is asked about before it is staged. */
export interface PlanOffer {
  readonly turnId: string;
  readonly steps: readonly PlanStep[];
  readonly contextOverrides?: ContextOverrides;
  /** The model calls staging the plan makes (`estimatedModelCalls`). A background run is capped at this many. */
  readonly estimatedCalls: number;
  /** The most model calls a turn may make here: staging now stops at this many. */
  readonly turnCap: number;
  readonly reviews?: readonly PlanOfferReview[];
}

export interface PlanOfferReview {
  readonly stepIndex: number;
  readonly plan: ReviewPlan;
  readonly callBound: ReviewCallBound;
  readonly route: { readonly profileId: string; readonly model: string; readonly thinking?: ThinkingLevel; readonly label: string };
  readonly scopeDocIds: readonly string[];
  readonly categories: readonly LlmCategory[];
  readonly maxFindings: number;
  readonly fingerprint: string;
  readonly cost: StepCost | undefined;
  readonly costUnknownReason: string | null;
  readonly scopeTitles: readonly string[];
  readonly exclusions: readonly string[];
  readonly contextOverrides?: ContextOverrides;
}

/** The writer's answer to a `PlanOffer`. `background` is only given once the app has queued the plan. */
export type OfferAnswer = 'now' | 'background' | 'cancel';

/** What staging steps without a card produced (`AgentSession.stageOnly`). Every array is aligned to the steps given. */
export interface StageOnlyResult {
  /** The draft of each model-backed step, and `undefined` for a step with none or one that was refused. */
  readonly proposals: readonly unknown[];
  /** The documents each step read, with their revisions as they were before the step's model calls. */
  readonly revisions: readonly StepRevisions[];
  readonly refusals: readonly { readonly index: number; readonly tool: string; readonly message: string }[];
  /** The writer's stop (the signal) ended staging before it finished: the steps from the first one without an outcome did not run. */
  readonly stopped: boolean;
  /** The model calls made, and their tokens as the gateway's ledger counted them. */
  readonly modelCalls: number;
  readonly tokens: { readonly promptTokens: number; readonly completionTokens: number; readonly requests: number };
}

/** What planning an instruction without staging produced (`AgentSession.planOnly`). */
export interface PlanOnlyResult {
  /** The plan the planner returned, when it returned one. */
  readonly plan?: Plan;
  /** Why no plan was returned, in words: a plain answer, a reply that could not be parsed, or the call bound. */
  readonly askBack?: AskBack;
  /** The steps or reply the planner's last reply was refused for, in the order it refused them: a malformed call, a step the plan schema refused, or a reply that was not JSON. */
  readonly refusals: readonly { readonly index: number; readonly tool: string; readonly message: string }[];
  /** The writer's stop ended planning before a plan was returned. */
  readonly stopped: boolean;
  /** The model calls made, and their tokens as the gateway's ledger counted them. */
  readonly modelCalls: number;
  readonly tokens: { readonly promptTokens: number; readonly completionTokens: number; readonly requests: number };
}

/** What the caller holds for one turn (agent-harness §2, "Stop and steer"). */
export interface TurnOptions {
  readonly contextOverrides?: ContextOverrides;
  /**
   * Aborts the turn: the in-flight model call, any awaited step, and every later step. Steps already applied stay in the undo group,
   * and a bus command that has started is never interrupted. The turn ends as `cancelled` with `stop.by === 'user'`.
   */
  readonly signal?: AbortSignal;
  /**
   * The profile, model and thinking level this turn's model calls run on, over the session's own. A session outlives a provider
   * change, so a writer who switches between turns keeps the conversation (context-assembly §2, L6): the pins are the turn's,
   * never the session's. Absent, the session's pin applies.
   */
  readonly profileId?: string;
  readonly model?: string;
  readonly thinking?: ThinkingLevel;
  /** Pinned languages for this turn, over the session's own. Absent: the session's `languages` is read once, at the turn's start. */
  readonly languages?: LanguagePolicy;
  /**
   * The slash command that started the turn (`/draft`), by name. It is what the report, the activity panel and an eval tell a command's
   * turn by, and it is logged with the turn. A name that is not a command name (`isCommandName`) is ignored.
   */
  readonly command?: string;
  /**
   * Shows a card even when a single reversible step would run at once (`/plan`, a macro). It only adds a card: the mode, the rules and the
   * gate decide it as they decide any card, so it never lets a mode approve what the mode would not.
   */
  readonly forcePlan?: boolean;
  /**
   * For `submitPlan`: a plan whose steps are all reads runs at once with no card, as a planner's read-only steps do (a macro of reads,
   * extensibility §10). Absent, `submitPlan` shows the card it always showed. A rule that asks about a read still asks, and a read a
   * deny covers is refused as it runs, with the plan's other reads still run. The SDK's plans set it: a headless host has no one to
   * approve a card, and a read needs no approval.
   */
  readonly readsWithoutCard?: boolean;
  /**
   * Keeps the turn out of the planner's conversation memory (L6): its intent and its outcome are never sent to a model. A macro run sets it,
   * because a macro's name and steps are project data a collaborator may have written, and only the writer runs it (extensibility §10).
   * The turn is still in the activity list, the run log and the trace, and the writer can still rewind or restore it.
   */
  readonly hiddenFromPlanner?: boolean;
}

/** What a UI action can tell a planner turn before it starts. */
export interface SubmitOptions extends TurnOptions {
  readonly preparedReadBoundary?: (hasSentRequest: boolean) => boolean;
  /** Deferred native rows the turn is about, loaded before the first request as if the planner had searched for them. */
  readonly preload?: readonly ToolName[];
  readonly writerSkill?: { readonly name: string; readonly pin: string; readonly body: string };
  readonly outsidePrompt?: OutsidePrompt;
  /** Passages, record excerpts and external resources the writer attached to this turn. They render as untrusted data and taint it like any other outside text. */
  readonly attachments?: readonly AgentAttachment[];
}

/** What `AgentSession.contextPreview` reports: the layers of the planner's next request, their tokens and drops. */
export interface ContextPreview {
  readonly layers: readonly { readonly id: string; readonly name: string; readonly tokens: number; readonly included: boolean; readonly budget?: number }[];
  /** The prompt as a whole, in tokens. */
  readonly promptTokens: number;
  /** What the assembly left out, and why (context-assembly §5). */
  readonly dropped: readonly string[];
}

export interface RequestContextPreview {
  readonly preview: PromptPreview;
  readonly meter: ContextMeter;
}


/** Where a steering note will land (agent-harness §2). */
export interface SteerReceipt {
  readonly noteId: string;
  /** The next model call, or nowhere yet because a card is waiting for a decision: the note lands after it. */
  readonly lands: 'next-model-call' | 'after-decision';
}

export interface CompactionPolicy {
  readonly auto: boolean;
  readonly keepTurns: number;
  readonly triggerTurns: number;
  readonly summaryTokens: number;
  readonly keepToolResults: number;
}

export interface CompactionReport {
  readonly summary: SessionSummary;
  readonly tokens: { readonly promptTokens: number; readonly completionTokens: number };
  readonly report: TurnReport;
}

export interface AgentSession {
  summary(): SessionSummary | undefined;
  editSummary(text: string): SessionSummary;
  compact(focus?: string, options?: TurnOptions): Promise<CompactionReport>;
  /** Runs one turn for one intent. Resolves when the turn has ended, after any card was decided. */
  submit(intent: string, options?: SubmitOptions): Promise<TurnReport>;
  /**
   * Runs one turn whose plan the app built, rather than the model: the drafts it needs are staged, and its card is decided like
   * any other. The "Fix with agent" entry of a coherence finding is the caller (coherence.md §6.3). The plan is checked as a
   * planner's is, and a plan that does not parse is refused before anything is staged.
   */
  submitPlan(intent: string, plan: unknown, options?: TurnOptions): Promise<TurnReport>;
  /**
   * Stages `steps` and nothing else: no card, no decision, no bus command, and no turn in the session's record. A background task
   * runs this for each of its items. A step the stop cut short is not an outcome; the rest of the result is what was staged.
   */
  stageOnly(steps: readonly PlanStep[], options?: TurnOptions): Promise<StageOnlyResult>;
  /**
   * Plans an instruction and nothing else: planner request(s) under the session's role and call cap, with no card, no decision, no bus
   * command, no staged draft, and no turn in the session's record or the planner's conversation memory. The reply is read the way a turn
   * reads it, and one that does not parse is sent back to the model while calls remain. Returns the parsed plan, or the refusals and
   * ask-back that ended it without one, and the calls and tokens the gateway's ledger counted for the turn.
   */
  planOnly(intent: string, options?: TurnOptions): Promise<PlanOnlyResult>;
  /**
   * Reviews a plan that was staged earlier (`stageOnly`) as a turn: its card is decided like any other and the ghost previews and the
   * apply are the normal path, but no step is staged again, so no model call is made for a draft already held. `proposals` and
   * `revisions` are aligned to the plan's steps. Stored data is untrusted: a step whose proposal fails its shape guard, was not
   * drafted, or read a document that has changed since is marked stale, and the card cannot be approved until it is drafted again or
   * dropped.
   */
  submitStaged(
    intent: string,
    plan: unknown,
    proposals: readonly unknown[],
    revisions: readonly (StepRevisions | undefined)[],
    options?: TurnOptions,
  ): Promise<TurnReport>;
  /**
   * Adds a writer's note to a running turn. It reaches the model at the next planner request, after the previous reply's tool
   * results, as one user message of its own. Refused with `not-found` for a turn that is not running. A note the turn ends
   * without delivering is reported undelivered (`TurnReport.steering`), for the caller to send as a turn of its own.
   */
  steer(turnId: string, text: string): Result<SteerReceipt, CommandError>;
  /**
   * Resumes a run the log says was cut short (agent-harness §5.1). The writer's click is what calls it: it can re-issue a paid planner call.
   * The log is checked against the project first (`planResume`). A write that did not land, a document that moved on, or an external step that
   * may have run is a failed report that names it and leaves the run as it was. Otherwise a card the run was showing is shown again, with its
   * drafts marked out of date where their documents moved, and still needs its own Approve; a run that was between cards asks the model
   * again from the logged conversation. The rules and the mode are those in force now, not those the run began under.
   */
  resume(runId: string, options?: TurnOptions): Promise<TurnReport>;
  /** Reverses a turn's undo group: "restore to before this turn" (command-bus §5). */
  restore(turnId: string): Result<UndoOutcome, CommandError>;
  /**
   * Puts the project back to before one step of a finished turn: that step's changes and those of every step after it are taken back,
   * newest first, and the steps before it stay (command-bus §5, `undoFrom`). `stepId` is the step's status-card id; the call id the step
   * was dispatched under is the harness's own record, never rebuilt from the id. A step that wrote nothing (a read) starts the restore
   * at the next step that did. No `stepId` is the whole turn, as `restore`. It restores the project only: an external step's effects stay.
   */
  restoreStep(turnId: string, stepId?: string): Result<UndoOutcome, CommandError>;
  /** The step ids of a finished turn whose restore would take something back, in the order the steps ran. Read live: a step taken back is not listed. */
  restorableSteps(turnId: string): readonly string[];
  /** The call id a restore to before `stepId` begins at: the first step from it on that still has changes in the turn's undo group, or `undefined`. */
  stepStart(turnId: string, stepId: string): string | undefined;
  /**
   * Drops this turn and every later one from the conversation the planner sees (L6), and returns the turn's intent so the Intent
   * box can offer it again. It touches no project state and no activity row, and the turns stay in `reports()`. An unknown turn
   * returns no turns. The writer's action: the agent has no tool for it.
   */
  rewindConversation(turnId: string): { readonly intent: string; readonly rewound: readonly string[] };
  /**
   * Records that the writer took these turns' project changes back while keeping the conversation, so L6 says the work is no longer
   * there. `fromStep` (1-based) applies to the first turn only, when the restore began at one of its steps; the others are whole.
   * A turn rewound or unknown is left as it is.
   */
  markRestored(turnIds: readonly string[], at: number, fromStep?: number): () => void;
  turnMarker(turnId: string): TurnMarker | undefined;
  /**
   * What the next planner request would send now: its layers with their tokens, and what was left out. It assembles the request the way a
   * turn does and sends nothing, so no model call is made and the gateway sees no request (`/context`).
   */
  contextPreview(options?: TurnOptions): ContextPreview;
  previewRequest(intent: string, options?: SubmitOptions): RequestContextPreview;
  /** Every turn this session has finished, oldest first. */
  reports(): readonly TurnReport[];
}

/**
 * A native-mode reply the model made, and the outcomes its calls got as they ran. It is held until the
 * results are flushed into tool messages, so a call's answer always lands before the next request.
 */
export interface WireReply {
  readonly calls: readonly WireToolCall[];
  readonly results: Map<string, WireResult>;
}

/** The result one native call is answered with: its data, or the reason it did not run. */
export interface WireResult {
  readonly ok: boolean;
  readonly body: unknown;
}

/** A steering note as the turn holds it: delivery stamps it. */
export interface NoteRecord {
  readonly noteId: string;
  readonly text: string;
  deliveredAtCall?: number;
}

/** Where a turn's calls go: `TurnOptions`' pins over `AgentSessionOptions`'. */
export interface Pins {
  readonly profileId: string | undefined;
  readonly model: string | undefined;
  readonly thinking: ThinkingLevel | undefined;
}

export type SkillFence = { readonly kind: 'unlogged' } | { readonly kind: 'reading' } | { readonly kind: 'committed'; readonly snapshot: string };

export interface BoundModelHookRoute {
  readonly profileId: string;
  readonly model: string;
  readonly identity: string;
}

export interface Turn {
  readonly modelHooks: readonly ModelHook[];
  readonly modelHookRoute: BoundModelHookRoute | undefined;
  readPolicy: string | undefined;
  readonly requestReadPolicy: string | undefined;
  readonly preparedReadBoundary: ((hasSentRequest: boolean) => boolean) | undefined;
  sentModelRequest: boolean;
  readonly contextOverrides?: ContextOverrides;
  plannerPrompt?: AssembledPrompt;
  readonly automaticRules: Map<PlanStep, SourcedRule>;
  readonly id: string;
  readonly messages: ChatMessage[];
  readonly trace: TraceEntry[];
  readonly cards: CardRecord[];
  readonly steps: StepRecord[];
  readonly statusCards: StatusCard[];
  readonly dropped: string[];
  /** The turns this one follows, oldest first: L6's source (context-assembly §2). Taken when the turn starts. */
  readonly priorTurns: readonly RecentTurn[];
  readonly compactions: CompactionActivity[];
  modelCalls: number;
  /** The writer's stop (`TurnOptions.signal`) and the meter's time limits, as one signal. */
  readonly signal: AbortSignal | undefined;
  /** The run limits this turn is held to (agent-harness §7.1). */
  readonly meter: BudgetMeter | undefined;
  /** Write steps already counted into the meter. */
  metered: number;
  /** The profile, model and thinking level this turn's calls run on: its own pins over the session's. */
  readonly pins: Pins;
  /**
   * The destination that answered each step's last request in this turn (provider-gateway §6), keyed by its role and step. That step's
   * next request starts there, so a fallback that answered is not abandoned one call later; the turn's own area, dropped with it. A
   * pin naming another destination sends the request to that destination alone and leaves this untouched.
   */
  readonly answeredAt: Map<string, AttemptTarget>;
  /** The interface and project languages as they stood when the turn started: a switch during the turn applies to the next one. */
  readonly languages: LanguagePolicy | undefined;
  /** The phase the turn last reported: what a stop says it happened during. */
  phase: TurnPhase;
  /** The notes the writer sent, in order; one without `deliveredAtCall` has not reached the model. */
  readonly notes: NoteRecord[];
  /** A card waits for a decision, so a note sent now lands after it. */
  deciding: boolean;
  /** The turn is a planner conversation, which a cancelled card with a note can carry on. */
  converses: boolean;
  readonly hiddenFromPlanner: boolean;
  /** Counts the calls a turn makes, so every call id within it is unique. */
  seq: number;
  /** The model requests the turn has made, a delegated agent's included: the `callIndex` the trace joins on. */
  calls: number;
  /** The turn's undo group, recorded the moment a run applies anything, so no path loses it. */
  undoGroupId?: string;
  /** The mode the last card (or the start) read: what the turn's report and checkpoint print. */
  mode: PermissionMode;
  /** The limits this turn is held to while a mode decides its cards. */
  readonly budget: TurnBudget;
  /** The write steps plan-only refused, deduplicated by call digest. */
  readonly held: PlanStep[];
  /** How often each call was proposed this turn, by call digest (the repeat guard). */
  readonly proposed: Map<string, number>;
  /** Words per document when the turn first had a mode decide its cards, and where the activity log stood: the words and documents a turn changed are read against these. */
  base?: { readonly words: ReadonlyMap<string, number>; readonly entries: number };
  /** The loaded-tools addendum the model was last told, so a request after a new load is told again (context-assembly §2). */
  addendumSent?: string;
  /**
   * Whether the planner speaks native tool calls this turn: set when the first planner call is built
   * (`plannedTurn`), from the model's capabilities. On the JSON fallback it stays `false`.
   */
  native: boolean;
  /** The native replies whose calls still owe tool messages, oldest first. Empty on the JSON wire. */
  readonly wireReplies: WireReply[];
  /** The delegated agents this turn has started, so each has a path of its own (`turn-3/reader#1`). */
  delegations: number;
  chapterCalls: number;
  restoredChapterSpend?: BudgetSpend;
  /** The planner replies the provider ended with `length` this turn, parsed or not, at the cap or short of it: the report's `cutReplies`. */
  cutReplies: number;
  /** The planner replies whose JSON or tool-call arguments did not parse and were answered back: the report's `malformedReplies`. */
  malformedReplies: number;
  /** What the turn's calls got from the provider's prompt cache, and the planner calls that missed it (cache-watch.ts). */
  readonly cache: CacheWatch;
  /** The tools the planner declared on its last call, in the order the turn first declared them (`stableToolOrder`). */
  declaredTools?: ToolDef[];
  /** The planner replies that were cut and could not be read. A second one ends the turn (the retry is once, not a loop). */
  unreadCuts: number;
  /** The cap an unreadable cut reply of this turn reached, when one reached the cap it was sent with: what the ask-back names. */
  cutCap?: number;
  /** The output cap the next planner request asks for: set after an unreadable cut reply, and spent by that one request. */
  plannerCap?: number;
  /** The planner reply this turn's card stands for was cut, but its native calls all parsed: the card may be missing steps. */
  replyCut: boolean;
  /** What the turn's delegated agents proposed, as `canonicalJson({ tool, params })` keys with the agent that did: a plan step equal to one carries its badge. */
  readonly proposals: { readonly agent: string; readonly key: string }[];
  /**
   * The wire call a plan step answers, by the step object the plan currently carries. An edit replaces
   * the object, so `reconcileWire` re-binds a step's call to the step the writer left in its place.
   */
  readonly wireSteps: Map<PlanStep, WireToolCall>;
  /** The run log's writer for this turn, when the session logs. */
  run?: RunWriter;
  /** How many of `messages` the log already holds. */
  logged: number;
  skills: SkillFence;
  /** The documents a step's draft read, with their revisions, taken before the draft was asked for: what a restored card checks. */
  readonly reads: Map<PlanStep, StepRevisions>;
  /** The turn was rebuilt from a log (`resume`): its undo reaches only what it applies, and its ladder does not ask the model. */
  restored: boolean;
  /** Steps a resumed turn's run had applied before the reload: its undo group does not reach them. */
  carried: number;
  /** The slash command that started the turn. */
  readonly command: string | undefined;
  /** A single reversible step shows a card instead of running at once. */
  readonly forcePlan: boolean;
  /** A plan the app built whose steps are all reads runs at once, with no card. */
  readonly readsWithoutCard: boolean;
  /** Passages, record excerpts and external resources the writer attached to this turn, copied at its start. */
  readonly attachments: readonly AgentAttachment[];
  /** The id of the envelopes this turn's outside text sits in (`untrusted.ts`): fresh for each turn, the same under an eval's session id. */
  readonly nonce: string;
  /**
   * The turn has taken in text from outside the project: an external call's result, or the description of an external tool a search surfaced
   * (agent-harness §4, "Tainted turns"). It lasts to the end of the turn; the writer's next intent starts a turn that is not tainted.
   */
  tainted: boolean;
  /** What the writer's hooks said on this turn's calls, in order (hooks.md §7). */
  readonly hooks: HookRun[];
  /** What tainted the turn, once each, in the order it was read: the servers by name, and how a card names the read. */
  readonly taintedBy: TaintRef[];
}

/** How the turn ended, before the report is built from it. */
export interface Settled {
  readonly status: TurnStatus;
  readonly queuedInBackground?: true;
  readonly stop?: TurnStop;
  readonly text?: string;
  readonly askBack?: AskBack;
  readonly summary?: string;
  /** The run limit the turn ended on. */
  readonly budgetStop?: BudgetStop;
  /** The model call itself failed (auth, egress, 5xx/429 after the gateway's retries, or a throw outside a step), not the plan. */
  readonly providerFailure?: true;
}

/** What drafting produced for a call's model-backed steps. A refusal is returned to the model, not thrown. */
export interface Staged {
  readonly proposals: readonly unknown[];
  readonly refusals: readonly { readonly index: number; readonly tool: string; readonly message: string }[];
  /** Steps whose drafts are out of date as the card first shows them (a plan staged earlier, `submitStaged`). */
  readonly stale?: readonly boolean[];
  /** The card's first notice. */
  readonly notice?: string;
}

/** What one step's drafting produced: its proposal, or the reason it was refused. */
export type Drafted = { readonly ok: true; readonly proposal: unknown } | { readonly ok: false; readonly message: string };

/** What running a card's steps produced. */
export interface Executed {
  readonly ok: boolean;
  /** The writer declined a one-step confirm card of an external write, in the middle of the run. The steps before it stay applied. */
  readonly cancelled?: boolean;
  readonly undoGroupId?: string;
  readonly askBack?: AskBack;
  /** The step that refused, when one did. */
  readonly failedAt?: number;
  /** Whether the refused step had changed the project before it refused. Only a refusal that had not may be adjusted. */
  readonly effect: boolean;
  /** The indices, in the plan as it was run, of the steps that applied in this run. */
  readonly completed: readonly number[];
}

/** The result of the decision loop for one card. `refused` means the steps could not be checked at all. */
export interface Decided {
  readonly settled: 'approved' | 'cancelled' | 'staged' | 'refused';
  readonly editable: EditableSteps;
  readonly edits: number;
  readonly retries: number;
  /** The mode or Settings rules approved the card as shown, and the writer was not asked. */
  readonly auto?: boolean;
  /**
   * The writer approved a cut card with `acceptTruncated` (agent-harness §8): the apply strips
   * `cut: true` from the proposals so the ports see a complete proposal. Without it, a cut
   * proposal reaches the port and is refused as truncated.
   */
  readonly acceptedCut?: boolean;
  readonly error?: CommandError;
}

/** What a card is shown from. */
export interface CardStart {
  readonly editable: EditableSteps;
  readonly from: number;
  readonly revision: number;
  readonly notice?: string;
  /** The card is the writer's in every mode: a scan over the document guard asks for the writer's own leave. */
  readonly humanOnly?: boolean;
  /** The card is a sub-card of a plan the writer approved (an external write inside it): the plan's own record covers it. */
  readonly nested?: true;
}
