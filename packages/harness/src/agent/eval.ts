/**
 * The eval runner and the scenario format — agent-harness.md §9, with the trajectory discipline of
 * its note.
 *
 * A scenario is a fixed input and a fixed expectation. The input is an intent, a project, a gateway
 * whose mock scripts answer deterministically, and the decisions the user makes on cards. The
 * expectation has five parts, each optional but at least one present:
 *
 * - **response shape**: the turn's status, its ask-back code, and words its summary must carry;
 * - **cards**: the decisions the turn asked for, in order, with the tools each card ran;
 * - **trace**: the tool calls, in order, with the outcome of each and the params it named;
 * - **state**: a function over the final project, returning the failures it found;
 * - **budgets**: a token ceiling and a model-call ceiling for the turn, and the context drops it made.
 *
 * Matchers: `strict` requires the same items in the same order. `unordered` requires the same items
 * in any order, each matched once. A single-op turn is strict, and a plan whose steps commute is
 * unordered. The matcher's choice is part of the scenario, so a reader can see what was allowed to vary.
 *
 * The runner builds everything from the scenario and nothing else: a fresh project, a fresh harness
 * with the agent ports, a fresh session. Two runs of one scenario see the same bytes, so an eval is
 * a regression test and not a sample. The caller builds the gateway and the runner only reads it; the one thing it
 * takes from the gateway at run time is the manual clock a traced run uses.
 *
 * A run can also write a trace (`runScenario(scenario, { trace })`, agent-harness §5.2): the same `caotang.trace/1` records
 * the app keeps, from a clock that moves one millisecond per record, so two runs of one scenario write the same bytes.
 *
 * ## Where the rest lives
 *
 * The module's files live in `eval/`: `scenario.ts` holds the scenario and run shapes, `runner.ts` runs a scenario
 * end to end, `match.ts` matches cards, calls and requests, and `expect.ts` checks a run and evaluates it. This file
 * re-exports the module's public names, so every importer keeps the same path.
 */

export { projectBytes } from './bytes.js';
export { runScenario } from './eval/runner.js';
export { matchCards, matchTrace } from './eval/match.js';
export { checkRun, evaluate, taskListFailures } from './eval/expect.js';
export type {
  CallExpect,
  CardExpect,
  Evaluation,
  Expectation,
  GatewayHooks,
  Matcher,
  ReachedBy,
  RequestExpect,
  Scenario,
  ScenarioCategory,
  ScenarioDecision,
  ScenarioRun,
  TaskExpect,
  WriterAction,
  WriterMoment,
} from './eval/scenario.js';
