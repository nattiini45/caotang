/**
 * The goal run's shapes, defaults and shared helpers (agent-harness §7.2): the goal the writer sets, the run it
 * produced, the checkpoint a host keeps between turns, the options the runner reads, and the small numeric and text
 * helpers the other goal modules share.
 */

import type { CoherenceFile } from '@caotang/coherence';
import type { ProjectState } from '@caotang/store';

import type { AskBack } from '../../plan.js';
import type { BudgetMeter, BudgetSpend, BudgetStop, RunLimits } from '../budget.js';
import type { CheckOptions, CheckResult, CheckSpec } from '../checks.js';
import type { TurnReport } from '../events.js';
import type { WriteScope } from '../goal-scope.js';
import type { GoalVerificationResult, GoalVerifierCheck, GoalVerifierPort, PendingGoalVerification } from '../goal-verification.js';
import type { AgentSession, SubmitOptions } from '../loop.js';

export const DEFAULT_MAX_ITERATIONS = 10;
export const HARD_MAX_ITERATIONS = 50;
export const DEFAULT_STALL_AFTER = 2;
/** The failing documents one iteration's request names: what one turn can do within its model-call bound. */
export const DEFAULT_DOCS_PER_ITERATION = 5;

export interface Goal {
  readonly id: string;
  /** The writer's words. Every iteration's request begins with them. */
  readonly intent: string;
  /** What "done" means: deterministic checks and explicitly gated verification must pass. */
  readonly checks: readonly GoalCheckSpec[];
  /** The limits of the whole run. At least one is required: a goal with no limit is refused before its first turn. */
  readonly limits: RunLimits;
  /** Default 10, at most 50. */
  readonly maxIterations?: number;
  /** Iterations without a strictly lower total distance before the run stops. Default 2. */
  readonly stallAfter?: number;
  /** Default: the whole project. */
  readonly writeScope?: WriteScope;
  /** The failing documents one iteration's request names. Default 5. */
  readonly perIteration?: number;
}

export type GoalStatus =
  | 'passed'
  | 'stalled'
  | 'regressed'
  | 'budget'
  | 'max-iterations'
  | 'out-of-scope'
  | 'cancelled'
  | 'failed'
  /** Refused before the first turn: nothing ran. */
  | 'refused';

export interface IterationRecord {
  readonly n: number;
  readonly turnId: string;
  readonly intent: string;
  readonly before: readonly CheckResult[];
  readonly after: readonly CheckResult[];
  readonly report: TurnReport;
  /** The sum of the checks' distance before and after the iteration. */
  readonly distance: { readonly before: number; readonly after: number };
  /** The writes the iteration applied outside the write scope, named as the report names them. */
  readonly outOfScope: readonly string[];
}

export interface GoalRun {
  readonly goal: Goal;
  readonly status: GoalStatus;
  /** One sentence for the writer: why the run ended. */
  readonly reason: string;
  readonly iterations: readonly IterationRecord[];
  /** The checks as the project stands when the run ended. */
  readonly results: readonly CheckResult[];
  /** Present when the run ended on a regression: restore, continue or stop. */
  readonly askBack?: AskBack;
  /** Present when the run ended on a run limit. */
  readonly budgetStop?: BudgetStop;
  /** The one coherence run the goal recorded when it ended, when one of its checks is a coherence check. */
  readonly scanRunId?: string;
  readonly notes: readonly string[];
  readonly verification?: GoalVerificationResult;
}

export interface GoalCheckpoint {
  readonly goal: Goal;
  readonly approvedLargeScope?: boolean;
  readonly iterations: readonly IterationRecord[];
  readonly results: readonly CheckResult[];
  readonly nextIteration: number;
  readonly spend: BudgetSpend;
  readonly progress?: { readonly best: number; readonly sinceBest: number; readonly passed: readonly string[] };
  readonly outcome?: Pick<GoalRun, 'status' | 'reason' | 'askBack' | 'budgetStop'>;
  readonly verification?: GoalVerificationResult;
  readonly pendingVerification?: PendingGoalVerification;
}

/** A check that passed earlier and fails now. */
export interface Regression {
  readonly iteration: number;
  readonly turnId: string;
  readonly broken: readonly CheckResult[];
}

export type RegressionChoice = 'restore' | 'continue' | 'stop';

export const REGRESSION_OPTIONS = ['restore to before this iteration', 'continue anyway', 'stop here and keep what was applied'] as const;

export interface GoalOptions {
  readonly verifier?: GoalVerifierPort;
  readonly session: AgentSession;
  readonly state: ProjectState;
  /**
   * The meter the session was made with (`AgentSessionOptions.meter`), carrying the goal's limits: every iteration spends from it, so a
   * limit is the run's and not each turn's. The runner reads it between turns; the session enforces it inside them.
   */
  readonly meter: BudgetMeter;
  /** The stamp of the discarded evaluations and of the one coherence run. Default: now. */
  readonly now?: () => Date;
  /** The writer's Stop for the whole run: it is passed to every turn. */
  readonly signal?: AbortSignal;
  /** The checks the writer has on and the dialogue facts, as the scan port reads them. */
  readonly checks?: Omit<CheckOptions, 'now' | 'withheld'>;
  /**
   * The nodes a read rule keeps from the agent (agent-harness §4), read afresh at each evaluation: `() => harness.withheldAnywhere()`.
   * The goal path is a second route to the prompt, so it takes the same view as the rest of the harness: a withheld node is not
   * measured by a check, not scanned, not counted toward the scope guard and never named in an iteration's request. Required, so a
   * caller with no rules says so (`() => new Set()`) and one with rules cannot forget.
   */
  readonly withheld: () => ReadonlySet<string>;
  /** The profile, model and thinking level every iteration runs on. */
  readonly turn?: Pick<SubmitOptions, 'profileId' | 'model' | 'thinking'>;
  /** The writer agreed to a coherence scope over the document guard when the goal was set. The guard is satisfied once, here. */
  readonly approvedLargeScope?: boolean;
  /** Asked once when an iteration broke a check that passed. Absent, the run stops and says what it offers. */
  readonly onRegression?: (regression: Regression) => Promise<RegressionChoice> | RegressionChoice;
  /** Told after each iteration. The run waits for it; a throw or a rejection becomes a note and does not lose the run. */
  readonly onIteration?: (record: IterationRecord) => void | Promise<void>;
  readonly saveCheckpoint?: (checkpoint: GoalCheckpoint) => Promise<void>;
  readonly checkpoint?: GoalCheckpoint;
  readonly saveIteration?: (checkpoint: GoalCheckpoint, record: IterationRecord) => Promise<void>;
  /** Where the one coherence run goes. Default: the project's held coherence file. */
  readonly recordCoherence?: (file: CoherenceFile) => void;
  /**
   * Whether the closing coherence scan may be recorded into the project (`state.coherence` or `recordCoherence`). Default true.
   * An unattended run sets it false: it applies nothing before the morning review, and a scan that cannot be recorded is not run.
   */
  readonly recordScan?: boolean;
}

export interface GoalRunner {
  start(goal: Goal, options: GoalOptions): Promise<GoalRun>;
}

/** What "done" means for a run: a deterministic check, or the independent verifier's gate. */
export type GoalCheckSpec = CheckSpec | GoalVerifierCheck;

export const sum = (results: readonly CheckResult[]): number => results.reduce((total, result) => total + result.distance, 0);

export const allPass = (results: readonly CheckResult[]): boolean => results.every((result) => result.pass);

export const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

export const messageOr = (error: unknown, fallback: string): string => (error instanceof Error ? error.message : fallback);
