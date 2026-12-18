/**
 * Checking a run against its scenario — agent-harness §9: `checkRun` returns every failure the expectation finds (one
 * bad field does not hide another), `taskListFailures` holds every run to the task list's invariants and an optional
 * expected list, `reachedFailures` holds a deferred row to the way its scenario says it was reached, and `evaluate`
 * runs a scenario and checks it.
 *
 * The matchers it calls live in `eval/match.ts`; the run it reads comes from `eval/runner.ts`; `eval.ts` re-exports
 * these names.
 */

import { isMacroName, metadataFor, type ToolName } from '../../metadata.js';
import type { AgentEvent, TurnReport } from '../events.js';
import { emptyTaskList, reduceTaskList } from '../progress.js';
import { matchCards, matchRequests, matchTrace } from './match.js';
import { runScenario } from './runner.js';
import type { Evaluation, ReachedBy, Scenario, ScenarioRun, TaskExpect } from './scenario.js';

/**
 * The task list of a run, checked: never two items in progress, one in progress while the model is asked or a step runs, and
 * nothing left unfinished once the turn has reported. With `expected`, the final list must be those items, in that order.
 */
export function taskListFailures(events: readonly AgentEvent[], report: TurnReport, expected?: readonly TaskExpect[]): string[] {
  const failures: string[] = [];
  let list = emptyTaskList(report.turnId);
  for (const [index, event] of events.entries()) {
    list = reduceTaskList(list, event);
    const active = list.items.filter((item) => item.state === 'in_progress').length;
    const where = `after event ${index + 1} (${event.type}${event.type === 'turn' ? ` ${event.phase}` : ''})`;
    if (active > 1) failures.push(`tasks: ${active} items in progress ${where}`);
    const asking = list.phase === 'planning' || list.phase === 'retrying';
    if (asking && event.type === 'turn' && active !== 1) failures.push(`tasks: ${active} items in progress ${where}, and the model is being asked`);
    if (event.type === 'turn' && list.phase === 'running' && list.items.some((item) => item.state === 'waiting')) failures.push(`tasks: an item still waits for a decision ${where}`);
  }
  const open = list.items.filter((item) => item.state === 'in_progress' || item.state === 'pending' || item.state === 'waiting');
  if (open.length > 0) failures.push(`tasks: ${open.map((item) => `${item.content} is ${item.state}`).join('; ')} after the report`);
  if (expected === undefined) return failures;
  const actual = list.items;
  if (actual.length !== expected.length) failures.push(`tasks: expected ${expected.length} items, got ${actual.length} (${actual.map((item) => `${item.content}: ${item.state}`).join('; ')})`);
  for (const [index, want] of expected.entries()) {
    const item = actual[index];
    if (item === undefined) continue;
    if (item.content !== want.content || item.state !== want.state) {
      failures.push(`tasks: item ${index + 1} should be ${want.content} (${want.state}), got ${item.content} (${item.state})`);
    } else if (want.reason !== undefined && !(item.reason ?? '').includes(want.reason)) {
      failures.push(`tasks: item ${index + 1} should fail with ${JSON.stringify(want.reason)}, got ${JSON.stringify(item.reason ?? '')}`);
    }
  }
  return failures;
}

/** The restore, checked: it ran, and the project after it is the project before the turn, byte for byte. */
function restoreFailures(run: ScenarioRun): string[] {
  if (run.restored === undefined) return ['restore: the scenario asked for a restore, and none ran'];
  if (!run.restored.ok) return [`restore: ${run.restored.message}`];
  return run.restored.after === run.before ? [] : ['restore: the project after the restore is not the project before the turn'];
}

/** The deferred rows the turn called, each held to the way the scenario says it was reached (Expectation.reached). */
function reachedFailures(scenario: Scenario, run: ScenarioRun): string[] {
  const failures: string[] = [];
  const reached = scenario.expect.reached ?? {};
  // A macro row is deferred by construction, and the static metadata does not list generated rows, so it is counted by its name.
  const called = [...new Set(run.report.trace.map((entry) => entry.tool))].filter((tool) => metadataFor(tool)?.load === 'deferred' || isMacroName(tool));
  for (const tool of called) {
    const how = reached[tool];
    if (how === undefined) {
      failures.push(`reached: ${tool} is a deferred row, so the scenario must say how the turn reached it`);
      continue;
    }
    const first = run.report.steps.findIndex((step) => step.tool === tool);
    const searched = run.report.steps.some((step, index) => {
      const surfaced = (step.data as { surfaced?: unknown } | undefined)?.surfaced;
      return index < first && step.tool === 'tool.search' && Array.isArray(surfaced) && surfaced.includes(tool);
    });
    // `skill.load` is preloaded by the harness whenever the project has a skill on offer (loop.ts `plannedTurn`).
    const preloaded = (scenario.preload ?? []).includes(tool as ToolName) || (tool === 'skill.load' && scenario.skills !== undefined);
    const actual: ReachedBy = preloaded ? 'preload' : searched ? 'search' : 'preflight';
    if (actual !== how) failures.push(`reached: ${tool} was expected by ${how}, and was reached by ${actual}`);
  }
  for (const tool of Object.keys(reached)) {
    if (!called.includes(tool)) failures.push(`reached: ${tool} is listed but the turn did not call it`);
  }
  return failures;
}

/** Checks a run against its expectation. Returns every failure, so one bad field does not hide another. */
export function checkRun(scenario: Scenario, run: ScenarioRun): string[] {
  const { expect } = scenario;
  const { report } = run;
  const failures: string[] = [];
  if (report.status !== expect.status) failures.push(`status: expected ${expect.status}, got ${report.status} (${report.summary})`);
  if (expect.askBack !== undefined && report.askBack?.code !== expect.askBack) {
    failures.push(`ask-back: expected ${expect.askBack}, got ${report.askBack?.code ?? 'none'}`);
  }
  if (expect.candidates !== undefined) {
    const found = report.askBack?.candidates?.length ?? 0;
    if (found !== expect.candidates) failures.push(`ask-back: expected ${expect.candidates} candidates, got ${found}`);
  }
  if (expect.command !== undefined && (report.command ?? null) !== expect.command) {
    failures.push(`command: expected ${JSON.stringify(expect.command)}, got ${JSON.stringify(report.command ?? null)}`);
  }
  if (expect.revisionDrift !== undefined && report.askBack?.revisionDrift !== expect.revisionDrift) {
    failures.push(`ask-back: expected revision drift ${expect.revisionDrift}, got ${report.askBack?.revisionDrift ?? 'none'}`);
  }
  if (expect.restores === true) failures.push(...restoreFailures(run));
  if (expect.stop !== undefined && (report.stop?.by !== 'user' || report.stop.during !== expect.stop.during)) {
    failures.push(`stop: expected the writer to stop the turn during ${expect.stop.during}, got ${JSON.stringify(report.stop ?? null)}`);
  }
  if (expect.steering !== undefined) {
    const sent = (report.steering ?? []).map((note) => ({ text: note.text, ...(note.deliveredAtCall === undefined ? {} : { deliveredAtCall: note.deliveredAtCall }) }));
    if (JSON.stringify(sent) !== JSON.stringify(expect.steering)) failures.push(`steering: expected ${JSON.stringify(expect.steering)}, got ${JSON.stringify(sent)}`);
  }
  if (expect.ledgerRequests !== undefined && report.tokens.requests !== expect.ledgerRequests) {
    failures.push(`ledger: expected ${expect.ledgerRequests} recorded requests, got ${report.tokens.requests}`);
  }
  for (const part of expect.summaryIncludes ?? []) {
    if (!report.summary.includes(part)) failures.push(`summary: expected it to include ${JSON.stringify(part)}, got ${JSON.stringify(report.summary)}`);
  }
  if (expect.cards !== undefined) failures.push(...matchCards(expect.cards.items, report.cards, expect.cards.matcher));
  if (expect.trace !== undefined) failures.push(...matchTrace(expect.trace.calls, report.trace, expect.trace.matcher));
  failures.push(...taskListFailures(run.events, report, expect.tasks));
  if (expect.requests !== undefined) failures.push(...matchRequests(expect.requests, run.requests));
  for (const reason of expect.dropped ?? []) {
    if (!report.dropped.some((entry) => entry.includes(reason))) failures.push(`dropped: no reason includes ${JSON.stringify(reason)}`);
  }
  if (expect.maxTokens !== undefined) {
    const spent = report.tokens.promptTokens + report.tokens.completionTokens;
    if (spent > expect.maxTokens) failures.push(`tokens: ${spent} spent, the ceiling is ${expect.maxTokens}`);
  }
  if (expect.maxModelCalls !== undefined && report.modelCalls > expect.maxModelCalls) {
    failures.push(`model calls: ${report.modelCalls} made, the ceiling is ${expect.maxModelCalls}`);
  }
  failures.push(...reachedFailures(scenario, run));
  if (expect.state !== undefined) failures.push(...expect.state(run.state, report));
  for (const result of run.verdicts ?? []) if (!result.pass) failures.push(`check ${result.id}: ${result.detail}`);
  return failures;
}

/** Runs a scenario and checks it. The one call a test needs. */
export async function evaluate(scenario: Scenario): Promise<Evaluation> {
  const run = await runScenario(scenario);
  return { run, failures: checkRun(scenario, run) };
}
