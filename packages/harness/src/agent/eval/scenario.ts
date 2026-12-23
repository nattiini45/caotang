/**
 * The eval scenario format — agent-harness §9: what a scenario fixes (its intent, project, gateway scripts, decisions
 * and writer actions) and what it expects (response shape, cards, trace, tasks, requests, state and budgets), plus
 * what a run returns (`ScenarioRun`, `Evaluation`). Matchers `strict` and `unordered` are part of the scenario, so
 * a reader sees what was allowed to vary.
 *
 * `eval/runner.ts` builds the fresh project, harness and session from these shapes; `eval/match.ts` and
 * `eval/expect.ts` read a run against the expectation; `eval.ts` re-exports these names.
 */

import type { ChatRequest, Clock, Gateway, GatewayTraceEvent } from '@caotang/gateway';
import type { ProjectState } from '@caotang/store';

import type { AgentSessionOptions } from '../loop.js';
import type { SkillsOption } from '../../tools/skills.js';
import type { MacrosOption } from '../../macro.js';
import type { AskBackCode } from '../../plan.js';
import type { Check, CheckVerdict } from '../checks.js';
import type { ContextPortOptions } from '../context.js';
import type { AgentEvent, Decision, PendingCard, TurnPhase, TurnReport, TurnStatus } from '../events.js';
import type { TaskState } from '../progress.js';
import type { ToolName } from '../../metadata.js';

export type ScenarioCategory =
  | 'single-op'
  | 'multi-step'
  | 'plan-edit'
  | 'verify-recovery'
  | 'permission'
  | 'undo'
  | 'streaming'
  | 'anchor'
  | 'codex'
  | 'demo'
  | 'stop-steer';

export type Matcher = 'strict' | 'unordered';

/**
 * How a scenario's turn reached a deferred row (agent-harness §3): the planner searched for it, the scenario preloaded it, or
 * it named the row directly and the preflight checked it as it checks any step.
 */
export type ReachedBy = 'search' | 'preload' | 'preflight';

export interface CardExpect {
  readonly kind: 'plan' | 'confirm' | 'auto';
  readonly tools: readonly string[];
  readonly decision: 'approved' | 'cancelled' | 'auto';
}

export interface CallExpect {
  readonly tool: string;
  readonly outcome: 'ok' | 'refused' | 'not-run';
  /** A subset of the params the call named. Keys not listed are not checked. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** The delegated agent that made the call (agent-harness §2). `null` is the turn's own call; absent, the path is not checked. */
  readonly agentPath?: string | null;
}

/**
 * One model request the scenario expects: its system message's opening, the text its messages carry, and
 * the text its system message carries. `includes` and `excludes` read every message of the request.
 */
export interface RequestExpect {
  readonly system?: string;
  readonly includes?: readonly string[];
  readonly excludes?: readonly string[];
  readonly systemIncludes?: readonly string[];
  readonly systemExcludes?: readonly string[];
}

/** One item of the turn's final task list (agent-harness §8): its line, its state and, for a failed item, words its reason carries. */
export interface TaskExpect {
  readonly content: string;
  readonly state: TaskState;
  readonly reason?: string;
}

/** When the writer acts during a turn (agent-harness §2, "Stop and steer"). Every moment is an event the turn emits, so a run is the same bytes twice. */
export type WriterMoment =
  /** As the nth model request of the turn is sent. */
  | { readonly modelCall: number }
  /** As the text of the nth model request starts to stream in. */
  | { readonly streaming: number }
  /** As the nth card is shown. */
  | { readonly card: number }
  /** As the nth bus command begins to apply. */
  | { readonly apply: number };

/** The writer stops the turn, or sends it a note, at a moment of the turn. */
export type WriterAction = { readonly at: WriterMoment; readonly do: 'stop' } | { readonly at: WriterMoment; readonly do: 'steer'; readonly text: string };

export interface Expectation {
  readonly status: TurnStatus;
  /** The slash command the report names (`TurnReport.command`); `null` means it names none. Absent, the report is not read for one. */
  readonly command?: string | null;
  /** The turn was stopped by the writer, in this phase. Absent, the report is not read for a stop. */
  readonly stop?: { readonly during: TurnPhase };
  /** The notes the report carries, in order, with the model call each reached (absent: undelivered). */
  readonly steering?: readonly { readonly text: string; readonly deliveredAtCall?: number }[];
  /** The requests the gateway's ledger recorded for the turn: a stopped request still counts. */
  readonly ledgerRequests?: number;
  readonly askBack?: AskBackCode;
  /** The ask-back's candidates, by count (agent-harness §2: anchor drift names up to three). */
  readonly candidates?: number;
  /** The ask-back's revision drift: apply-time revision minus the captured one. */
  readonly revisionDrift?: number;
  readonly summaryIncludes?: readonly string[];
  readonly cards?: { readonly matcher: Matcher; readonly items: readonly CardExpect[] };
  readonly trace?: { readonly matcher: Matcher; readonly calls: readonly CallExpect[] };
  /** The task list the turn's events fold to, in strict order, planner row included. Every run is also held to the list's invariants. */
  readonly tasks?: readonly TaskExpect[];
  /** Each request expected must be matched, in order, by a request the gateway received. */
  readonly requests?: readonly RequestExpect[];
  /** Each string must appear in some reason the context assembly recorded. */
  readonly dropped?: readonly string[];
  /**
   * For each deferred extension row the turn called, how it was reached. A scenario that calls one must say so, and the run is
   * held to it: a `search` needs an earlier `tool.search` that loaded the row, a `preload` needs the scenario to preload it, and a
   * `preflight` needs neither.
   */
  readonly reached?: Readonly<Record<string, ReachedBy>>;
  /** The turn's prompt and completion tokens together, at most this many. */
  readonly maxTokens?: number;
  readonly maxModelCalls?: number;
  /**
   * The turn's undo group is reversed after the turn, and the project must be byte-equal to what it was
   * before the turn (command-bus §10's undo-replay invariant). `state` then reads the restored project.
   */
  readonly restores?: boolean;
  /** Returns the failures found in the final project. An empty list passes. */
  readonly state?: (state: ProjectState, report: TurnReport) => readonly string[];
}

/** What a traced run lends the scenario's gateway: the observer that writes its calls to the trace, and the clock the whole run reads. */
export interface GatewayHooks {
  readonly observe: (event: GatewayTraceEvent) => void;
  readonly clock: Clock;
}

/** A decision the scenario makes on a card, or a function that makes it from the card it is shown. */
export type ScenarioDecision = Decision | ((pending: PendingCard) => Decision);

export interface Scenario {
  readonly name: string;
  readonly category: ScenarioCategory;
  readonly intent: string;
  readonly priorIntents?: readonly string[];
  readonly project: () => ProjectState;
  /**
   * Builds the gateway for this scenario. The mock scripts it answers with are the scenario's model. A traced run hands it the
   * observer and the clock to give `createGateway`; a builder that ignores them still traces the turn, without its model calls.
   */
  readonly gateway: (state: ProjectState, hooks?: GatewayHooks) => Promise<Gateway>;
  readonly contextOptions?: Partial<Omit<ContextPortOptions, 'state'>>;
  /** Used in order, one per card. A card with no decision left is approved. */
  readonly decisions?: readonly ScenarioDecision[];
  readonly maxRetries?: number;
  /** The session's model-call bound (agent-harness §2). Absent, the session's default applies. */
  readonly modelCallBound?: number;
  /** The permission mode, its budgets and the other options that belong to it (agent-harness §4). Absent, `ask`. */
  readonly modeOptions?: Pick<AgentSessionOptions, 'mode' | 'lockAuto' | 'taint' | 'noHuman' | 'budget' | 'sessionBudget' | 'price' | 'beforeAutoApply' | 'draftReview'>;
  /**
   * Wires the coherence review through the scenario's gateway, as the app wires it, so a scenario that asks for a review runs one.
   * Off by default: a wired review adds its schema to every planner call, which other scenarios' token ceilings do not count.
   */
  readonly coherence?: boolean;
  /**
   * A line typed in the composer, run in place of `intent` the way the app runs it: `resolveSlash` reads it, and the plan it builds goes to
   * `submitPlan`, or the request it names to `submit`. A line that resolves to anything else is a scenario error. `intent` then only names
   * the scenario's request for the reader.
   */
  readonly slash?: string;
  /** Deferred rows loaded before the planner's first request, as `submit(intent, { preload })` does. */
  readonly preload?: readonly ToolName[];
  /**
   * The app's lookup of the writer's reviews, as `HarnessOptions.skills` takes it. Given, the harness offers the project's skills as the
   * app does, and a turn that has a skill on offer preloads `skill.load` itself. Absent, the harness has no skills, as the outward server has none.
   */
  readonly skills?: SkillsOption;
  /**
   * The app's lookup of the writer's macro reviews, as `HarnessOptions.macros` takes it. Given, the harness offers the project's
   * reviewed macros as the app does. Absent, no macro is offered, as the outward server offers none.
   */
  readonly macros?: MacrosOption;
  /** What the writer does during the turn, at fixed moments: the turn's signal is aborted, or a note is sent to it. */
  readonly writer?: readonly WriterAction[];
  /** Run-context checks (agent-harness §9), read over the finished turn beside the expectation. A failed check is a failure of the run. */
  readonly checks?: readonly Check[];
  /** The cassette the scenario's gateway replays (cassette.ts), when it replays one: named in a failure so the reader knows what to re-record. */
  readonly cassette?: string;
  readonly expect: Expectation;
}

export interface ScenarioRun {
  readonly report: TurnReport;
  readonly events: readonly AgentEvent[];
  readonly requests: readonly ChatRequest[];
  readonly pending: readonly PendingCard[];
  readonly state: ProjectState;
  /** The project's bytes before the turn, for the undo-replay check. */
  readonly before: string;
  /** What the scenario's run-context checks found, read over the project as the turn left it (before any restore). Present only when the scenario has checks. */
  readonly verdicts?: readonly CheckVerdict[];
  /** Present when the scenario asked for a restore: whether it ran, and the project's bytes after it. */
  readonly restored?: { readonly ok: boolean; readonly message: string; readonly after: string };
}

export interface Evaluation {
  readonly run: ScenarioRun;
  readonly failures: readonly string[];
}
