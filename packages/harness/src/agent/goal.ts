/**
 * Goal runs (agent-harness §7.2): the agent works turn after turn until the checks the writer chose pass, and stops when it stalls,
 * breaks something that passed, leaves its write scope, or reaches a limit.
 *
 * The runner chooses the next intent and evaluates the checks; it applies nothing itself. Each iteration is an ordinary
 * `session.submit` turn, so it has its own cards, its own checkpoint and its own entry in the run log, and it is held to the mode, the
 * rules and the run limits the session carries. A goal adds no approval shortcut: every card the mode does not approve still asks.
 *
 * A host can keep the checkpoint ahead of each iteration. The host owns its durable storage and explicit recovery.
 */

export { restoreGoal, type RestoredTurn } from './goal-restore.js';
export { goalRules, scopeBreaches, writableNodes, writeScopeRules, type WriteScope } from './goal-scope.js';
// The goal run's shapes, defaults and task-list intent.
export { DEFAULT_DOCS_PER_ITERATION, DEFAULT_MAX_ITERATIONS, DEFAULT_STALL_AFTER, HARD_MAX_ITERATIONS, REGRESSION_OPTIONS } from './goal/model.js';
export type { Goal, GoalCheckpoint, GoalCheckSpec, GoalOptions, GoalRun, GoalRunner, GoalStatus, IterationRecord, Regression, RegressionChoice } from './goal/model.js';
export { iterationIntent } from './goal/intent.js';
export { goalProblem } from './goal/admission.js';
export { createGoalRunner } from './goal/runner.js';
