/**
 * What ends a goal run after an iteration (agent-harness §7.2): the stop rules in the order the spec checks them, the
 * checks that cannot be met at all, and the out-of-iterations stop.
 */

import type { BudgetStop } from '../budget.js';
import type { CheckResult } from '../checks.js';
import type { TurnReport } from '../events.js';
import { plural, type GoalRun, type GoalStatus } from './model.js';

/** True when every check still failing is one a setting or its scope, not the manuscript, keeps from passing. */
export const onlyUnmeetable = (results: readonly CheckResult[]): boolean => {
  const failing = results.filter((result) => !result.pass);
  return failing.length > 0 && failing.every((result) => result.unmeetable === true);
};

/** Why the run ends without another turn: what each check that cannot be met says, in its own words. */
export const unmeetableReason = (results: readonly CheckResult[]): string => {
  const said = results.filter((result) => !result.pass).map((result) => result.failures[0]?.detail ?? result.label);
  return `a check cannot be met: ${[...new Set(said)].join('; ')}; no turn could change that`;
};

export type StopExtra = Pick<GoalRun, 'askBack' | 'budgetStop'>;
/** How a pending verification ended for the run: it goes on, the writer stopped it, or it reached a run limit. */
export type Verified = 'complete' | 'cancelled' | { readonly budget: BudgetStop };
/** How a run ends: its status, the sentence for the writer, and the ask-back or limit it carries. */
export type Stop = readonly [status: GoalStatus, reason: string, extra?: StopExtra];

export const outOfIterations = (maxIterations: number, remaining: string): Stop =>
  ['max-iterations', `the run made its ${plural(maxIterations, 'iteration')} without every check passing (${remaining})`];

/** What the stops after an iteration read. The functions run only when every earlier stop let the run go on. */
interface AfterIteration {
  readonly n: number;
  readonly report: TurnReport;
  readonly breaches: readonly string[];
  /** The total distance after the turn, and the iterations since the best total. */
  readonly total: number;
  readonly sinceBest: number;
  readonly stallAfter: number;
  readonly maxIterations: number;
  /** The goal requires its independent verifier to pass. */
  readonly gated: boolean;
  readonly results: () => readonly CheckResult[];
  readonly limit: () => BudgetStop | undefined;
  readonly remaining: () => string;
  /** Every check passes, the required verifier included. */
  readonly passes: () => boolean;
  /** Runs the independent verifier on an iteration that broke nothing, and says how the run ends if it does. */
  readonly verified: () => Promise<Stop | undefined>;
  /** Asks about the checks the iteration broke; undefined when none broke or the writer continues anyway. */
  readonly regression: () => Promise<Stop | undefined>;
}

/** The stops after an iteration, in the order agent-harness §7.2 checks them; the first that applies ends the run. */
const STOP_RULES: readonly ((after: AfterIteration) => Stop | undefined | Promise<Stop | undefined>)[] = [
  ({ n, breaches }) => (breaches.length > 0 ? ['out-of-scope', `iteration ${n} wrote outside the goal’s write scope (${breaches.join('; ')}); restore it, or widen the scope and run again`] : undefined),
  ({ verified }) => verified(),
  ({ n, passes }) => (passes() ? ['passed', `every check passes after ${plural(n, 'iteration')}`] : undefined),
  // A limit the turn reported, or the meter's time limit passing while it worked: both rank before the writer's Stop and a stall.
  ({ n, report, limit }) => {
    const stop = report.budgetStop ?? limit();
    return stop === undefined ? undefined : ['budget', `iteration ${n} stopped on the run’s ${stop.dimension} limit`, { budgetStop: stop }];
  },
  ({ n, report }) => (report.status === 'cancelled' ? ['cancelled', report.stop === undefined ? `iteration ${n} was cancelled: a card was declined` : 'the writer stopped the run'] : undefined),
  ({ n, report }) => (report.status === 'failed' ? ['failed', `iteration ${n} failed: ${report.summary}`] : undefined),
  // What is left cannot be done by writing: another turn would be paid for and could not help.
  ({ results }) => (onlyUnmeetable(results()) ? ['failed', unmeetableReason(results())] : undefined),
  ({ regression }) => regression(),
  ({ total, sinceBest, stallAfter, gated }) => {
    if (sinceBest < stallAfter) return undefined;
    return ['stalled', total === 0 && gated
      ? `the required verifier still does not pass after ${plural(stallAfter, 'iteration')} without deterministic improvement, so the run stopped`
      : `the checks are no closer after ${plural(stallAfter, 'iteration')} (${total} left), so the run stopped`];
  },
  ({ n, maxIterations, remaining }) => (n >= maxIterations ? outOfIterations(maxIterations, remaining()) : undefined),
];

export async function firstStop(after: AfterIteration): Promise<Stop | undefined> {
  for (const rule of STOP_RULES) {
    const stop = await rule(after);
    if (stop !== undefined) return stop;
  }
  return undefined;
}
