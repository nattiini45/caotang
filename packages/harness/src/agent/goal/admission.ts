/**
 * Goal admission (agent-harness §7.2): everything known before the first model call. A goal that cannot start is
 * refused here with the sentence the writer reads; an admitted goal carries its deduplicated checks, its verifier and
 * the one coherence scan it records at the end.
 */

import { DETERMINISTIC_CHECK_IDS, type DeterministicCheckId, type ScopeSpec } from '@caotang/coherence';
import { checkpointReadable } from '@caotang/store';

import { canonicalJson } from '../../util.js';
import type { BudgetMeter, RunLimits } from '../budget.js';
import { checkLabel, checkSpecProblem, documentsInScope, largeScopes, type CheckSpec } from '../checks.js';
import { goalVerifierSpecProblem, type GoalVerifierCheck } from '../goal-verification.js';
import {
  DEFAULT_DOCS_PER_ITERATION,
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_STALL_AFTER,
  HARD_MAX_ITERATIONS,
  plural,
  type Goal,
  type GoalOptions,
} from './model.js';

const limitsSet = (limits: RunLimits): boolean => Object.values(limits).some((value) => typeof value === 'number');

/** Why a goal cannot start, or undefined. Everything here is known before the first model call. */
export function goalProblem(goal: Goal, meter: BudgetMeter): string | undefined {
  if (goal.intent.trim() === '') return 'the goal has no intent';
  if (goal.checks.length === 0) return 'the goal has no checks, so nothing could say when it is done';
  for (const spec of goal.checks) {
    const problem = spec?.kind === 'verifier' ? goalVerifierSpecProblem(spec) : checkSpecProblem(spec);
    if (problem !== undefined) return `a check cannot run: ${problem}`;
  }
  const verifiers = goal.checks.filter((spec): spec is GoalVerifierCheck => spec.kind === 'verifier');
  if (verifiers.length > 1) return 'a goal supports one independent verifier; combine its criteria in one rubric';
  if (goal.checks.every(spec => spec.kind === 'verifier' && spec.gate !== true)) return 'Choose another check or require the independent review to pass.';
  if (!limitsSet(goal.limits)) return 'a goal needs at least one limit (model calls, tokens, cost, steps, time or a deadline): a run with none could go on without end';
  if (canonicalJson(goal.limits) !== canonicalJson(meter.limits)) return 'the meter the session was made with does not carry this goal’s limits, so they would not be enforced';
  const max = goal.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  if (!Number.isInteger(max) || max < 1 || max > HARD_MAX_ITERATIONS) return `the goal may run at least one iteration and at most ${HARD_MAX_ITERATIONS}`;
  const stall = goal.stallAfter ?? DEFAULT_STALL_AFTER;
  if (!Number.isInteger(stall) || stall < 1) return 'stallAfter must be a whole number of iterations, at least one';
  const per = goal.perIteration ?? DEFAULT_DOCS_PER_ITERATION;
  if (!Number.isInteger(per) || per < 1) return 'perIteration must be a whole number of documents, at least one';
  if (goal.writeScope?.mode === 'doc' && goal.writeScope.docIds.length === 0) return 'the write scope names no document, so the run could write nothing';
  return undefined;
}

/**
 * The one coherence run a goal records. Its scope is the checks' scope when they share one, else the whole manuscript, and its checks are
 * theirs together; the Findings tab shows it as the last scan.
 */
function scanPlan(
  checks: readonly CheckSpec[],
  enabled: readonly DeterministicCheckId[] | undefined,
): { readonly scope: ScopeSpec; readonly checks: readonly DeterministicCheckId[] } | undefined {
  const coherence = checks.flatMap((spec) => (spec.kind === 'coherence.clean' ? [spec] : []));
  const first = coherence[0];
  if (first === undefined) return undefined;
  const scope: ScopeSpec = new Set(coherence.map((spec) => canonicalJson(spec.scope))).size === 1 ? first.scope : { mode: 'full' };
  const named = new Set(coherence.flatMap((spec) => spec.checks ?? DETERMINISTIC_CHECK_IDS));
  const picked = DETERMINISTIC_CHECK_IDS.filter((id) => named.has(id) && (enabled === undefined || enabled.includes(id)));
  return picked.length === 0 ? undefined : { scope, checks: picked };
}

/** What a goal starts with once nothing before its first turn refuses it. */
interface Admitted {
  /** A goal with a verifier is a copy, so the saved definitions cannot change under the run. */
  readonly goal: Goal;
  readonly checks: readonly CheckSpec[];
  readonly verifier: GoalVerifierCheck | undefined;
  readonly plan: ReturnType<typeof scanPlan>;
  readonly approvedLargeScope: boolean;
}

/** Admits a goal, or says why it cannot start: everything here is known before the first model call, and nothing runs. */
export function admit(goal: Goal, options: GoalOptions): Admitted | { readonly goal: Goal; readonly problem: string } {
  const { state, meter } = options;
  const refuse = (problem: string): { readonly goal: Goal; readonly problem: string } => ({ goal, problem });
  const problem = goalProblem(goal, meter);
  if (problem !== undefined) return refuse(problem);
  if (goal.checks.some(spec => spec.kind === 'verifier')) {
    if (typeof options.saveIteration !== 'function' || typeof options.saveCheckpoint !== 'function') return refuse('Configure durable iteration and checkpoint saves before starting an independent review.');
    try { goal = structuredClone(goal); } catch { return refuse('the verifier goal must contain only plain saved data'); }
  }

  // A check named twice is evaluated once.
  const keys = goal.checks.map((spec) => canonicalJson(spec));
  const definitions = goal.checks.filter((spec, index) => keys.indexOf(canonicalJson(spec)) === index);
  if (options.checkpoint !== undefined && !checkpointReadable(options.checkpoint, goal.id)) return refuse('the saved goal checkpoint cannot be read safely');
  if (options.checkpoint?.pendingVerification?.phase === 'reserved') return refuse('the unresolved verifier reservation needs conservative recovery before the goal can resume');
  const checks = definitions.filter((spec): spec is CheckSpec => spec.kind !== 'verifier');
  const verifier = definitions.find((spec): spec is GoalVerifierCheck => spec.kind === 'verifier');
  if (verifier !== undefined && options.checkpoint !== undefined) {
    if (canonicalJson(options.checkpoint.goal.checks) !== canonicalJson(goal.checks)) return refuse('the saved goal’s check definitions cannot change during verifier recovery');
    const spent = meter.spend();
    if ((['modelCalls', 'promptTokens', 'completionTokens', 'estimatedTokens', 'steps', 'activeMs', 'costUsd'] as const).some(key => (spent[key] ?? 0) < (options.checkpoint?.spend[key] ?? 0))) return refuse('the verifier goal’s meter does not retain its saved spend');
  }
  const approvedLargeScope = options.approvedLargeScope === true ||
    (options.checkpoint?.approvedLargeScope === true && canonicalJson(options.checkpoint.goal.checks) === canonicalJson(goal.checks));

  // The scope guard (coherence.md §6.2) is satisfied here, once. The scan the run ends with reads a scope too, so it counts.
  const plan = scanPlan(checks, options.checks?.enabled);
  const large = largeScopes(plan === undefined ? checks : [...checks, { kind: 'coherence.clean', scope: plan.scope }], state, options.withheld());
  if (large.length > 0 && !approvedLargeScope) {
    return refuse(`a coherence scope of this goal reads ${large[0]?.documents} documents, over the guard that asks first; approve the scope when setting the goal, or narrow it`);
  }
  // A words, status or synopsis check over a scope that holds nothing would pass without measuring anything: the writer probably aimed
  // it wrong. The `changed` scope is legitimately empty when nothing has changed, so it stays vacuous.
  for (const spec of checks) {
    if (spec.kind === 'coherence.clean' || spec.scope.mode === 'changed') continue;
    const read = documentsInScope(state, spec.scope, options.withheld());
    if (read.nodes.length === 0 && read.missing.length === 0) {
      // Say what keeps the scope empty, by count: the documents exist, and a rule or the archive is the cause. Never a title or an id.
      const causes = [
        ...(read.withheld > 0 ? [`${plural(read.withheld, 'document')} of its scope ${read.withheld === 1 ? 'is' : 'are'} withheld from the agent by a rule`] : []),
        ...(read.archived.length > 0 ? [`${plural(read.archived.length, 'document')} of its scope ${read.archived.length === 1 ? 'is' : 'are'} archived, which a goal does not read`] : []),
      ];
      const why =
        causes.length === 0
          ? 'its scope holds nothing a goal can read; name a scope with documents, or add them first'
          : `${causes.join(' and ')}; name a scope with documents the agent may read`;
      return refuse(`check "${checkLabel(spec)}" reads no document: ${why}`);
    }
  }
  return { goal, checks, verifier, plan, approvedLargeScope };
}
