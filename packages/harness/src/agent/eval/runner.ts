/**
 * The eval runner — agent-harness §9: `runScenario` builds everything from a scenario and nothing else (a fresh
 * project, a fresh harness with the agent ports, a fresh session), records every request the gateway is asked to send,
 * lets the scenario's writer act at fixed moments, and writes the same `caotang.trace/1` records from a clock that
 * moves a millisecond per record when a trace sink is given. Nothing is asserted here.
 *
 * `eval/expect.ts` checks the returned `ScenarioRun`; `eval.ts` re-exports `runScenario`. The harness's result
 * checks are wired here through `withResultChecks`, so a scenario fails where a tool broke its row's contract.
 */

import type { CoherenceModel, ModelReply, ModelRequest } from '@caotang/coherence';
import { createManualClock, textOf, type ChatRequest, type Gateway } from '@caotang/gateway';
import { createProjectCommandRegistry, type ProjectState } from '@caotang/store';

import { projectBytes } from '../bytes.js';
import { createHarness } from '../../runtime.js';
import { withResultChecks } from '../../testing.js';
import { producedOutputs, runChecks, type Check, type CheckVerdict } from '../checks.js';
import { createAgentSession, type AgentSession } from '../loop.js';
import { createAgentPorts } from '../ports.js';
import { createContextPort } from '../context.js';
import { docResolverFor } from '../../commands/resolver.js';
import { resolveSlash } from '../../commands/slash.js';
import { traceGateway, type TraceSink } from '../trace.js';
import type { AgentEvent, Decision, PendingCard, TurnReport } from '../events.js';
import type { GatewayHooks, Scenario, ScenarioRun } from './scenario.js';

/** The review's model, through the scenario's gateway: the adapter the app builds from its active profile (coherence.md §5.3). */
function reviewModelOf(gateway: Gateway): CoherenceModel {
  return {
    model: 'scenario',
    async complete(request: ModelRequest): Promise<ModelReply> {
      const message = await gateway.completeOnce(
        {
          ...(request.turnId === undefined ? {} : { turnId: request.turnId }),
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.user },
          ],
          responseFormat: { jsonSchemaHint: request.jsonSchemaHint },
          temperature: 0,
        },
        request.signal,
      );
      return { content: textOf(message.content) };
    },
  };
}

/** A gateway that records every request it is asked to send, and otherwise behaves as the gateway it wraps. */
function recording(base: Gateway, into: ChatRequest[]): Gateway {
  return {
    ...base,
    complete: (request, signal, beforeSend, route) => {
      into.push(request);
      return base.complete(request, signal, beforeSend, route);
    },
  };
}

/** The run-context checks over a finished turn. `initial` is a second build of the scenario's project, which no turn has touched. */
function verdictsOf(list: readonly Check[], initial: ProjectState, state: ProjectState, report: TurnReport, requests: readonly ChatRequest[]): readonly CheckVerdict[] {
  return runChecks(list, { before: initial, after: state, report, requests, outputs: producedOutputs(initial, state, report) });
}

/** Runs a scenario once, end to end, and returns what it did. Nothing is asserted here. */
export async function runScenario(scenario: Scenario, options: { readonly trace?: TraceSink } = {}): Promise<ScenarioRun> {
  const state = scenario.project();
  const requests: ChatRequest[] = [];
  // A traced run reads one clock everywhere, and it moves a millisecond per record, so a trace is a function of the scenario.
  const clock = options.trace === undefined ? undefined : createManualClock(0);
  const sink: TraceSink | undefined =
    options.trace === undefined || clock === undefined
      ? undefined
      : {
          write: (record) => {
            options.trace?.write(record);
            clock.advance(1);
          },
        };
  const hooks: GatewayHooks | undefined = sink === undefined || clock === undefined ? undefined : { observe: traceGateway(sink), clock };
  const gateway = recording(await scenario.gateway(state, hooks), requests);
  const writer = scenario.writer ?? [];
  const stop = new AbortController();
  const held: { session?: AgentSession; turnId?: string } = {};
  const counts = { modelCall: 0, streaming: 0, card: 0, apply: 0 };
  let measuring = (scenario.priorIntents?.length ?? 0) === 0;
  const streamed = new Set<string>();
  /** The writer's actions for a moment that has just come: a stop aborts the signal, a note goes to the turn. */
  const happen = (moment: keyof typeof counts): void => {
    if (!measuring) return;
    counts[moment] += 1;
    for (const action of writer) {
      if (!(moment in action.at) || (action.at as Record<string, number>)[moment] !== counts[moment]) continue;
      if (action.do === 'stop') stop.abort();
      else if (held.session !== undefined && held.turnId !== undefined) held.session.steer(held.turnId, action.text);
    }
  };
  // A scenario that acts when a command begins to apply needs the registry wrapped; the others keep the default one.
  const registry = writer.some((action) => 'apply' in action.at)
    ? (() => {
        const base = createProjectCommandRegistry({ clock: { now: Date.now } });
        return Object.fromEntries(
          Object.entries(base).map(([name, entry]) => [
            name,
            entry.apply === undefined
              ? entry
              : {
                  ...entry,
                  apply: (...args: unknown[]) => {
                    happen('apply');
                    return (entry.apply as (...inner: unknown[]) => unknown)(...args);
                  },
                },
          ]),
        ) as typeof base;
      })()
    : undefined;
  // Every result a scenario's tools return is checked against its row's declared schema, so a scenario fails where a tool broke its contract.
  const harness = withResultChecks(createHarness({
    state,
    ports: createAgentPorts(),
    ...(registry === undefined ? {} : { registry }),
    ...(scenario.coherence === true ? { coherence: { model: () => reviewModelOf(gateway) } } : {}),
    ...(scenario.skills === undefined ? {} : { skills: scenario.skills }),
    ...(scenario.macros === undefined ? {} : { macros: scenario.macros }),
  }));
  const before = projectBytes(state);

  const events: AgentEvent[] = [];
  const pending: PendingCard[] = [];
  const queue = [...(scenario.decisions ?? [])];
  const decide = async (card: PendingCard): Promise<Decision> => {
    if (!measuring) return { action: 'cancel' };
    pending.push(card);
    const next = queue.shift();
    if (next === undefined) return { action: 'approve' };
    return typeof next === 'function' ? next(card) : next;
  };

  const session = createAgentSession({
    harness,
    gateway,
    context: createContextPort({ state, ...(scenario.contextOptions ?? {}) }),
    decide,
    emit: (event) => {
      if (!measuring) return;
      events.push(event);
      held.turnId ??= event.turnId;
      if (event.type === 'model.call') happen('modelCall');
      else if (event.type === 'model.delta' && !streamed.has(String(counts.modelCall))) {
        streamed.add(String(counts.modelCall));
        happen('streaming');
      } else if (event.type === 'plan') happen('card');
    },
    // A fixed session name, so two runs of one scenario name the same turns and see the same bytes.
    sessionId: 'eval',
    ...(sink === undefined || clock === undefined ? {} : { trace: sink, clock: () => clock.now() }),
    ...(scenario.maxRetries === undefined ? {} : { maxRetries: scenario.maxRetries }),
    ...(scenario.modelCallBound === undefined ? {} : { maxModelCalls: scenario.modelCallBound }),
    ...(scenario.modeOptions ?? {}),
  });
  held.session = session;
  for (const intent of scenario.priorIntents ?? []) {
    const report = await session.submit(intent);
    if (report.status !== 'replied' || projectBytes(state) !== before) throw new Error(`scenario "${scenario.name}": an earlier conversation request did not finish as a read-only reply`);
  }
  requests.length = 0;
  measuring = true;
  const signal = writer.length === 0 ? {} : { signal: stop.signal };
  const resolved =
    scenario.slash === undefined
      ? undefined
      : resolveSlash(scenario.slash, { resolve: docResolverFor(state, harness.withheldAnywhere()), recipes: (state.manifest.recipes ?? []).map((recipe) => ({ name: recipe.name, format: recipe.format })) });
  if (resolved !== undefined && resolved.kind !== 'plan' && resolved.kind !== 'intent') throw new Error(`scenario "${scenario.name}": ${scenario.slash} is not a request or a plan (${resolved.kind})`);
  const report =
    resolved?.kind === 'plan'
      ? await session.submitPlan(resolved.intent, resolved.plan, { command: resolved.command, ...signal })
      : await session.submit(resolved?.intent ?? scenario.intent, {
          ...(scenario.preload === undefined ? {} : { preload: scenario.preload }),
          ...(resolved?.command === undefined ? {} : { command: resolved.command }),
          ...(resolved?.forcePlan === true ? { forcePlan: true } : {}),
          ...signal,
        });
  // The checks read the project the turn left, so they run before a restore puts the old one back.
  const verdicts = scenario.checks === undefined ? undefined : verdictsOf(scenario.checks, scenario.project(), state, report, requests);
  const kept = verdicts === undefined ? {} : { verdicts };
  if (scenario.expect.restores !== true) return { report, events, requests, pending, state, before, ...kept };
  const outcome = session.restore(report.turnId);
  const restored = {
    ok: outcome.ok,
    message: outcome.ok ? '' : outcome.error.message,
    after: projectBytes(state),
  };
  return { report, events, requests, pending, state, before, restored, ...kept };
}
