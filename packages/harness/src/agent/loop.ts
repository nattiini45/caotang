/**
 * The interaction loop — agent-harness.md §2, end to end, for one user intent.
 *
 * ```
 * intent → context (ContextPort) → model (gateway.complete) → reply (parseReply)
 *   ├─ a reply with no steps ............................ the answer, and the turn ends
 *   ├─ steps that are all reads ......................... run now, and their results go back to the model
 *   └─ steps with a write
 *        → draft what the model-backed steps need (drafting.ts), before anything is shown
 *        → preflight every step (harness.previewPlan); a refused step goes back to the model
 *        → one write-auto step runs at once; anything else is a card the user decides
 *             single write-confirm → a one-step confirm card
 *             several steps       → a plan card, editable until it is approved
 *        → approve: execute through the harness, under the approval the card carries
 *        → verify ladder (agent-harness §7): a refused step that changed nothing is adjusted by the
 *          model and shown again, twice at most; anything else is a structured ask-back, and nothing
 *          is undone automatically
 *   → the report: what changed, the undo group, and the tokens the turn spent
 * ```
 *
 * ## What the loop decides, and what it does not
 *
 * The loop owns the turn's sequence, the cards and the model conversation. It does not own a
 * permission. Every write goes through the harness, which checks the approval a card carries
 * (`approvedPlan` or `confirmed`) against the bus gate, so a write the card did not approve is
 * refused there, whatever the loop wanted. The decision comes from `decide`, which the app or an eval
 * supplies, so the loop waits only on an answer it was given a way to ask for.
 *
 * ## Steps that have run
 *
 * A step that applied is recorded in its card's `completed` set, by origin. It is shown as done, a
 * retry resumes after it and never runs it again, and no edit may drop, change or move it. So a
 * ladder retry, a conflict re-show and a cancel after an applied step all leave the applied steps
 * exactly as they were, and the turn's undo group keeps them (command-bus §5).
 *
 * ## The model-call bound
 *
 * Every model request a turn makes passes one call site (`modelCall`), which counts it against
 * `maxModelCalls`. Drafts are checked before they are asked for, so a step the turn cannot afford is
 * refused back to the model with a corrective hint, and a retry the turn cannot afford is a notice on
 * the card. The call site refuses anything past the bound as a backstop.
 *
 * ## A planner reply the provider cut
 *
 * The planner's reply is read with its finish reason, as a draft is. A cut reply that still parses is
 * planned as it is: the parse decides whether there is a problem, and the finish reason only how it is
 * described. A cut reply that does not parse (a half JSON object, or a native call whose arguments
 * stop mid-way) is answered with words that name the cut and ask for a shorter reply, not with a syntax
 * error, and the next planner request may ask for twice the output cap, never above the model's
 * advertised cap, and only when the reply reached the cap it was sent with. A second such reply ends the
 * turn on an ask-back, as one that leaves no model call for the retry does: it names the output limit when
 * a cut reached its request's cap, and otherwise says only that the reply was cut before it ended.
 * A native reply that was cut but whose calls all parsed may be missing steps: its card carries the
 * `replyCut` flag and is approved only with `acceptTruncated`.
 *
 * ## The wire
 *
 * The planner's calls go over one of two protocols, chosen per turn by what the gateway's `modelCaps`
 * reports for the profile and model: native tool calls when it reports `tools`, the JSON-in-text
 * envelope otherwise (protocol.ts). Both produce the same plan — a native reply's calls are its steps
 * and its text is the card's rationale — and a step's risk, its card, and the ladder that follows a
 * refusal do not read which wire brought the call.
 *
 * ## Identity
 *
 * A session names its turns, so two sessions that share a gateway (and its usage ledger) or a harness
 * (and its undo groups and call cache) never reuse one another's turn ids. Within a turn, every call
 * id is counted from the turn, so a replay of the same intent in the same session gets the same ids,
 * and a replay cache (command-bus §6) never answers one step with another step's result.
 *
 * ## Modules
 *
 * The loop is split by phase under loop/: context.ts holds the shared session state, each other module
 * owns one phase and is linked in the order createAgentSession names, and this file keeps the trace sink
 * and the public entry point.
 */

import { type CommandError, type Result } from '@caotang/bus';
import { type RecentTurn, type SessionSummary } from '@caotang/context';
import { type Gateway, type TaskRole, type ThinkingLevel } from '@caotang/gateway';
import type { ReviewPlan } from '@caotang/coherence';
import type { ContextPort, LanguagePolicy } from './context.js';
import { type AgentEvent, type Decision, type PendingCard } from './events.js';
import type { BudgetMeter } from './budget.js';
import type { PlanCardView } from './cards.js';
import { type PermissionMode, type SessionBudget, type TurnBudget } from './mode.js';
import type { PlanStep } from '../plan.js';
import type { Harness } from '../runtime.js';
import type { RunLogOptions } from './run-log.js';
import type { PictureOutbox } from '../tools/pictures.js';
import type { PictureTranscriptionGeneration } from '../tools/transcription.js';
import type { TraceInput, TraceSink } from './trace.js';
import type { AgentSession, CompactionPolicy, OfferAnswer, PlanOffer, PlanOfferReview, TranscriptionGenerationInput, TranscriptionRouteInfo } from './loop/types.js';
import { createAwaited } from './loop/awaited.js';
import { createBudget } from './loop/budget.js';
import { createCardRun } from './loop/card-run.js';
import { createCards } from './loop/cards.js';
import { createCompaction } from './loop/compaction.js';
import { createConverse } from './loop/converse.js';
import { createLoopContext, type LoopContext } from './loop/context.js';
import { createDelegation } from './loop/delegation.js';
import { createEvents } from './loop/events.js';
import { createModelCall } from './loop/model-call.js';
import { createPersistence } from './loop/persistence.js';
import { createPlanRun } from './loop/plan-run.js';
import { createPreviews } from './loop/previews.js';
import { createReads } from './loop/reads.js';
import { createRouting } from './loop/routing.js';
import { createRun } from './loop/run.js';
import { createSessionApi } from './loop/session.js';
import { createStaging } from './loop/staging.js';
import { createStatusCards } from './loop/status-cards.js';
import { createTools } from './loop/tools.js';
import { createTurn } from './loop/turn.js';
import { createWire } from './loop/wire.js';
import { createWrites } from './loop/writes.js';

export type {
  TranscriptionRouteInfo,
  TranscriptionGenerationInput,
  PlanOffer,
  PlanOfferReview,
  OfferAnswer,
  PlanOnlyResult,
  StageOnlyResult,
  TurnOptions,
  SubmitOptions,
  ContextPreview,
  RequestContextPreview,
  SteerReceipt,
  CompactionPolicy,
  CompactionReport,
  AgentSession,
} from './loop/types.js';

export interface AgentSessionOptions {
  readonly harness: Harness;
  /** The languages to pin at each turn's start (i18n §6.1). Absent: the model is sent no language line, as a headless host sends none. */
  readonly languages?: () => LanguagePolicy | undefined;
  /** The gateway the turn's model calls go through. Its ledger carries the per-turn usage (provider-gateway §6). */
  readonly gateway: Gateway;
  /**
   * Assembles each model call's prompt (context-assembly §2). Absent: the product's port, which assembles
   * `@caotang/context`'s layers over the harness's own project state (context.ts `createContextPort`).
   */
  readonly context?: ContextPort;
  /** Where `pictures.view` holds image parts until the loop sends them after the tool results (pictures.md §8.1). */
  readonly pictureOutbox?: PictureOutbox;
  /** Generates transcription reads after the plan's approval, through the loop's budgeted model calls. */
  readonly transcribe?: (input: TranscriptionGenerationInput) => Promise<Result<PictureTranscriptionGeneration, CommandError>>;
  /** Resolves a route's concrete model, display name and vision capability for the transcription card. */
  readonly transcriptionRoute?: (profileId: string | undefined, model: string | undefined) => TranscriptionRouteInfo | undefined;
  /** Asked for a decision on every card. The loop does not act until it answers. */
  readonly decide: (pending: PendingCard) => Promise<Decision>;
  readonly emit?: (event: AgentEvent) => void;
  /** The profile and model every turn runs on unless its own `TurnOptions` pin another (the app pins per turn; a background task's session pins here). */
  readonly profileId?: string;
  readonly model?: string;
  /**
   * The task role the session's model calls run under (provider-gateway §6): stamped on every request the turn
   * makes, so the ledger accounts it and the gateway resolves the role's profile when `profileId` pins none.
   * The prompt-pack's calls are stamped 'drafting' instead. Absent, no role is sent.
   */
  readonly role?: TaskRole;
  /**
   * The writer's draft-review settings (agent-harness §8), read at each drafted step: `review` runs the critic and the
   * continuity what-if before a scene draft's ghost is shown, `autoRevise` allows one automatic revise round on a serious
   * finding. Both default off — a reviewed scene costs one to three extra model calls.
   */
  readonly draftReview?: () => { readonly review: boolean; readonly autoRevise: boolean };
  readonly modelHookRoute?: () => { readonly profileId: string; readonly model: string; readonly thinking?: ThinkingLevel } | undefined;
  /**
   * The effort level a model request is sent with (`ChatRequest.thinking`) unless the turn pins its own. Absent,
   * the provider's own default applies.
   */
  readonly thinking?: ThinkingLevel;
  /** The most model calls one turn may make, retries and drafts included. Default 8. Read at the start of each turn. */
  readonly maxModelCalls?: number;
  /**
   * The permission mode (agent-harness §4), read at each card, so a switch applies from the next card. Absent, `ask`: every card is
   * the writer's. The mode is the app's setting and a session override, never a project file.
   */
  readonly mode?: PermissionMode | (() => PermissionMode);
  /** `auto` is turned off: a mode that reads as `auto` is `ask`. Read at each card. */
  readonly lockAuto?: boolean | (() => boolean);
  /** The project holds text from outside the writer; while true, accept-edits and auto behave as ask (#54). Default false. */
  readonly taint?: () => boolean;
  /** Nobody is there to ask: a card the mode does not approve is cancelled, not forwarded to `decide`. */
  readonly noHuman?: boolean;
  /**
   * Stage every write (agent-harness §14): no mode policy and no Settings allow rule approves a card without `decide`, and a single
   * write-auto step shows a plan card instead of running at once. The unattended run sets it, because its staging decider must answer
   * every write card. Default false: the modes and allow rules approve as they do for the writer.
   */
  readonly stageEveryWrite?: boolean;
  /**
   * The limits a turn is held to while a mode decides its cards, over `DEFAULT_TURN_BUDGET`, read at the start of each turn. In `ask`
   * and `plan-only` the writer decides each card, and only the model-call bound applies.
   */
  readonly budget?: Partial<TurnBudget> | (() => Partial<TurnBudget>);
  /** The same limits across every turn of the session, read at each check. */
  readonly sessionBudget?: SessionBudget | (() => SessionBudget);
  /** A legacy price override for budget limits. Recorded usage and turn cost always read the gateway ledger's call-time costs. */
  readonly price?: () => { readonly prompt: number; readonly completion: number } | undefined;
  /**
   * Awaited before a card the mode approves is applied, so the app can save the writer's typing as an approval does. A reason it
   * answers means the card is not applied unattended: it is shown to the writer with that reason, as a stale card is, and the writer decides.
   */
  readonly beforeAutoApply?: (card: PlanCardView) => Promise<string | void>;
  /**
   * The run limits (agent-harness §7.1), or a function that reads the meter of the turn about to start. Every model call reserves its
   * worst case from the meter before it is sent, a time limit aborts the turn's signal, and a step limit refuses a plan before it is drafted.
   * Absent, nothing beyond the model-call bound is enforced. A meter shared by several turns is the caller's to dispose.
   */
  readonly meter?: BudgetMeter | (() => BudgetMeter | undefined);
  /** How many times the verify ladder may adjust and re-show a refused step (agent-harness §7). Default 2. */
  readonly maxRetries?: number;
  /**
   * Names this session's turns: a turn is `<session>.turn-<n>`, so two sessions on one gateway or one
   * harness never share a turn id. Defaults to a random name. The app pins one for the life of its panel, and an eval pins
   * one so its runs are the same bytes.
   */
  readonly sessionId?: string;
  readonly history?: readonly RecentTurn[];
  readonly summary?: SessionSummary;
  readonly compaction?: Partial<CompactionPolicy>;
  readonly nextTurn?: number;
  readonly usageSessionId?: string;
  /**
   * The clock the status cards are stamped with: when a call starts running and when it finishes, which the panel's elapsed
   * timer reads (agent-harness §8). Display only, so no check reads it. Default `Date.now`.
   */
  readonly clock?: () => number;
  /**
   * Whether every callable tool is declared on every request, as before deferral (agent-harness §3): Settings › Agent "Load every
   * tool on every request", for a model that searches poorly. Read at each request, so a change applies to the next one.
   */
  readonly loadEveryTool?: () => boolean;
  /**
   * Asked once for a planner's plan that needs many model calls, before any of them is made (agent-harness §2, "Background runs"). The
   * answer is the writer's: stage the plan now, queue it, or drop it. Absent, a plan is always staged now. A plan the app built
   * (`submitPlan`) is never offered, and neither is a plan that cannot run unattended or is small (`BACKGROUND_OFFER_MIN_CALLS`).
   */
  readonly beforeStage?: (offer: PlanOffer) => Promise<OfferAnswer>;
  readonly reviewOffer?: (step: PlanStep, plan: ReviewPlan) => PlanOfferReview | undefined;
  /**
   * Logs each turn ahead of the work, so a turn a reload or a crash cut short can be resumed (agent-harness §5.1). Absent, nothing is logged
   * and no turn behaves differently: a logged turn runs a plan one step at a time, awaiting the log between steps.
   */
  readonly runLog?: RunLogOptions;
  /**
   * Where the turn's records go (agent-harness §5.2): the turn, its context, its tools and their results, its cards and its report.
   * The model calls themselves are the gateway observer's (`traceGateway`), joined to these by turn id and call index, and each
   * request carries its `callIndex` only when a sink is given. Absent, nothing is recorded and no request changes. A function is
   * asked at each record, so the app can stop recording between two turns by answering `undefined`. A sink that throws is
   * ignored: the trace is a view of the turn, never part of it.
   */
  readonly trace?: TraceSink | (() => TraceSink | undefined);
}

/**
 * Builds one agent session: the shared context first, then every phase module linked onto it in the order
 * the loop calls them. Each module reads the ones linked before it and calls later phases through the context.
 * The trace sink stays here, so the trace type is named only by the files that own it.
 */
export function createAgentSession(options: AgentSessionOptions): AgentSession {
  const sinkNow = (): TraceSink | undefined => (typeof options.trace === 'function' ? options.trace() : options.trace);
  const trace = (record: TraceInput): void => {
    try {
      sinkNow()?.write(record);
    } catch {
      // the trace is a view of the turn, never part of it
    }
  };
  const ctx = createLoopContext(options, { trace, hasSink: () => sinkNow() !== undefined }) as LoopContext;
  Object.assign(ctx, createTools(ctx));
  Object.assign(ctx, createWire(ctx));
  Object.assign(ctx, createEvents(ctx));
  Object.assign(ctx, createPreviews(ctx));
  Object.assign(ctx, createBudget(ctx));
  Object.assign(ctx, createPersistence(ctx));
  Object.assign(ctx, createRouting(ctx));
  Object.assign(ctx, createStatusCards(ctx));
  Object.assign(ctx, createModelCall(ctx));
  Object.assign(ctx, createStaging(ctx));
  Object.assign(ctx, createDelegation(ctx));
  Object.assign(ctx, createCards(ctx));
  Object.assign(ctx, createReads(ctx));
  Object.assign(ctx, createPlanRun(ctx));
  Object.assign(ctx, createAwaited(ctx));
  Object.assign(ctx, createCardRun(ctx));
  Object.assign(ctx, createWrites(ctx));
  Object.assign(ctx, createCompaction(ctx));
  Object.assign(ctx, createConverse(ctx));
  Object.assign(ctx, createTurn(ctx));
  Object.assign(ctx, createRun(ctx));
  return createSessionApi(ctx);
}
