/** delegation — delegated agents: running a delegate, its child work and chapter plans. Linked onto the loop context by `loop.ts`. */

import { err, ok, type CommandError, type Result } from '@caotang/bus';
import { type ContextOverrides } from '@caotang/context';
import { type ChatRequest, type Gateway } from '@caotang/gateway';
import { type ProjectState } from '@caotang/store';
import { limitExceeded, refusal } from '../../errors.js';
import { type PlanStep } from '../../plan.js';
import { DOCUMENT, descendantsOf, resolveNode } from '../../resolve.js';
import type { ToolOutcome } from '../../types.js';
import { canonicalJson, isRecord } from '../../util.js';
import type { DelegateParams } from '../../tools/delegate.js';
import { fitsCap } from '../../tokens.js';
import { formatUsd, type DelegationView, type StatusCard } from '../cards.js';
import { createBudgetMeter, type BudgetMeter } from '../budget.js';
import { type TraceEntry } from '../events.js';
import { TurnStopped } from '../drafting.js';
import { type WireProgress } from '@caotang/mcp-client';
import { transmittedOutputCap } from '../output-cap.js';
import { DELEGATE_NOTICE, framedResult, resultLine, SUBAGENT_SPECS, type ParentTurnHandle, type SubagentResult } from '../subagent.js';
import { chaptersOf } from '../chapters.js';
import { fanOut } from '../fanout.js';
import type { Turn } from './types.js';
import { STOPPED_STEP, tooCostly } from './wording.js';
import { signalOf, checkStop } from './stop.js';
import { toolStep } from './tools.js';
import type { LoopContext } from './context.js';
export interface DelegationApi {
  showDelegation(turn: Turn, id: string, delegation: DelegationView, progress?: WireProgress): void;
  runDelegate(turn: Turn, step: PlanStep, id: string, chapterApproval?: string): Promise<ToolOutcome>;
  rememberDelegate(turn: Turn, result: SubagentResult): void;
  delegationOutcome(data: Readonly<Record<string, unknown>>, summary: string): ToolOutcome;
  runDelegateChild(turn: Turn, step: PlanStep, params: DelegateParams, scope: readonly string[], agentPath: string, onTrace: (row: TraceEntry) => void, chapter?: { readonly state: ProjectState; readonly expectedRoute: NonNullable<ChatRequest['expectedRoute']>; readonly guard: () => void; readonly meter?: BudgetMeter }): Promise<SubagentResult>;
  chapterScope(scope: readonly string[] | undefined, overrides: ContextOverrides | undefined): ReturnType<typeof chaptersOf>;
  chapterRoute(turn: Turn): ReturnType<Gateway['resolveRequestRoute']>;
  chapterPlan(turn: Turn, step: PlanStep, params: DelegateParams, alreadyReserved?: number): Result<{ readonly chapters: readonly { readonly id: string; readonly scope: readonly string[]; readonly state: ProjectState }[]; readonly calls: number; readonly expectedRoute: { readonly profileId: string; readonly model: string; readonly stamp: string }; readonly priceOverride: string; readonly notice: string; readonly fingerprint: string }, CommandError>;
  runChapterDelegate(turn: Turn, step: PlanStep, id: string, params: DelegateParams, approval: string | undefined): Promise<ToolOutcome>;
}

export function createDelegation(ctx: LoopContext): DelegationApi {
  const { agentCall, awaited, callsLeft, cardFor, emit, gateway, guardReadBoundary, guardRecoveredSpend, harness, moveCard, options, policyOf, pushRow, sessionLimits, subagents, syncRun, usageOf } = ctx;

  /** Shows delegation notes or progress on the existing call card. */
  const showDelegation = (turn: Turn, id: string, delegation: DelegationView, progress?: WireProgress): void => {
    const index = turn.statusCards.findIndex((card) => card.id === id);
    const card = turn.statusCards[index];
    if (card === undefined) return;
    const next: StatusCard = { ...card, delegation, ...(progress === undefined ? {} : { progress }) };
    turn.statusCards[index] = next;
    emit({ type: 'card', turnId: turn.id, card: next });
  };

  /**
   * An `agent.delegate` call (agent-harness §2, "Delegate"): a read the loop answers itself. The call is checked as any step is, its scope is
   * resolved, and the turn must be able to spare the agent's model calls and keep one for the planner to read the result (refused up front,
   * before any child call, in `tooCostly`'s words). Then the agent runs, alone, in a context of its own, and what comes back is framed as
   * data that carries no approval. A write it proposes is only remembered here, so the plan card can say who proposed a step; nothing is
   * run or added to a plan.
   */
  async function runDelegate(turn: Turn, step: PlanStep, id: string, chapterApproval?: string): Promise<ToolOutcome> {
    const checked = harness.previewPlan({ steps: [toolStep(step)] }, { turnId: turn.id });
    const refused = checked.ok ? checked.value.steps.find((entry) => entry.status === 'refused')?.error : checked.error;
    if (refused !== undefined) return err(refused);
    const params = step.params as unknown as DelegateParams;
    const spec = SUBAGENT_SPECS[params.agent];
    if (params.fanOut === 'per-chapter') return runChapterDelegate(turn, step, id, params, chapterApproval);
    const scope: string[] = [];
    for (const [at, ref] of (params.scope ?? []).entries()) {
      const node = resolveNode(harness.state, ref, DOCUMENT, 'document', `scope[${at}]`);
      if (!node.ok) return err(node.error);
      if (!scope.includes(node.value.id)) scope.push(node.value.id);
    }
    // The planner keeps at least one call to read the result with, so a delegate can never starve it.
    if (callsLeft(turn) < spec.maxModelCalls + 1) {
      return err(
        refusal('limit-exceeded', tooCostly(step.tool, spec.maxModelCalls + 1, callsLeft(turn), ctx.maxModelCalls), {
          target: 'agent.delegate',
          correctiveHint: `the agent needs ${spec.maxModelCalls} calls and you need one more to read its result: delegate a narrower scope, read the documents yourself with doc.read, or tell the writer the turn needs a larger model-call budget`,
        }),
      );
    }
    const agentPath = `${turn.id}/${spec.name}#${++turn.delegations}`;
    let view: DelegationView = { agent: spec.name, agentPath, reserved: spec.maxModelCalls, outcome: 'running', trace: [] };
    cardFor(turn, id, step.tool, step.params, 'running');
    showDelegation(turn, id, view);
    const result = await runDelegateChild(turn, step, params, scope, agentPath, (row) => {
      view = { ...view, trace: [...view.trace, row] };
      showDelegation(turn, id, view);
    });
    rememberDelegate(turn, result);
    view = { ...view, outcome: result.status, result: result.summary, proposed: result.proposedSteps.length };
    showDelegation(turn, id, view);
    if (turn.signal?.aborted === true) {
      moveCard(turn, id, 'failed', { error: STOPPED_STEP });
      throw new TurnStopped();
    }
    if (result.status === 'failed') {
      return err(refusal('internal', `the ${spec.name} agent failed: ${result.summary} Nothing was changed.`, { target: 'agent.delegate', correctiveHint: 'read the documents yourself with doc.read, or tell the writer what failed' }));
    }
    return delegationOutcome(framedResult(result), resultLine(result));
  }

  function rememberDelegate(turn: Turn, result: Awaited<ReturnType<typeof subagents.run>>): void {
    turn.dropped.push(...result.dropped);
    for (const proposed of result.proposedSteps) turn.proposals.push({ agent: result.agent, key: canonicalJson({ tool: proposed.tool, params: proposed.params }) });
  }

  function delegationOutcome(data: Readonly<Record<string, unknown>>, summary: string): ToolOutcome {
    const cap = harness.tools().find((listing) => listing.name === 'agent.delegate')?.response_token_cap ?? 0;
    if (!fitsCap(data, cap)) {
      return err(limitExceeded(`the delegated result is over the ${cap}-token cap, so it was not returned.`, 'delegate a narrower brief or scope, and ask for fewer proposed steps', 'agent.delegate'));
    }
    return ok({ data, summary, affected: [] });
  }

  function runDelegateChild(turn: Turn, step: PlanStep, params: DelegateParams, scope: readonly string[], agentPath: string, onTrace: (row: TraceEntry) => void, chapter?: { readonly state: ProjectState; readonly expectedRoute: NonNullable<ChatRequest['expectedRoute']>; readonly guard: () => void; readonly meter?: BudgetMeter }) {
    const spec = SUBAGENT_SPECS[params.agent];
    const chapterState = chapter?.state;
    const overrides = step.contextOverrides ?? turn.contextOverrides;
    const chapterPins = chapterState === undefined ? undefined : overrides?.include?.filter((ref) =>
      ref.kind === 'doc' ? scope.includes(ref.id) : chapterState.manifest.codex?.some((entry) => entry.id === ref.id && entry.includePolicy !== 'never') === true);
    const contextOverrides = chapterState === undefined ? overrides : chapterPins === undefined || chapterPins.length === 0 ? undefined : { include: chapterPins };
    const handle: ParentTurnHandle = {
      turnId: turn.id,
      agentPath,
      native: turn.native,
      ...(chapterState === undefined ? {} : { chapterState }),
      ...(contextOverrides === undefined ? {} : { contextOverrides }),
      ...(turn.languages === undefined ? {} : { languages: turn.languages }),
      reserve: (calls) => {
        if (chapterState !== undefined) return true;
        if (callsLeft(turn) < calls + 1) return false;
        turn.modelCalls += calls;
        emit({ type: 'model.call', turnId: turn.id, used: turn.modelCalls, limit: ctx.maxModelCalls });
        return true;
      },
      release: (unused) => {
        if (chapterState !== undefined) {
          turn.chapterCalls -= unused;
          return;
        }
        if (unused <= 0) return;
        turn.modelCalls -= unused;
        emit({ type: 'model.call', turnId: turn.id, used: turn.modelCalls, limit: ctx.maxModelCalls });
      },
      model: () => agentCall(turn, agentPath, spec.maxModelCalls, chapter),
      read: async (call) => {
        guardReadBoundary(turn);
        const context = { turnId: turn.id, agentPath, ...signalOf(turn) };
        if (chapterState !== undefined) {
          const input = isRecord(call.params) ? call.params : {};
          const ref = input['doc'];
          const node = typeof ref === 'string' ? resolveNode(chapterState, ref, DOCUMENT, 'document', 'params.doc') : undefined;
          const chapterId = chapterState.manifest.tree.find((item) => item.type === 'folder' && item.parentId === 'manuscript')?.id;
          if ((call.name !== 'doc.read' && call.name !== 'notes.read') || node?.ok !== true || chapterId === undefined
            || !harness.state.manifest.tree.some((item) => item.id === chapterId && item.parentId === 'manuscript')
            || !descendantsOf(harness.state, chapterId).some((item) => item.id === node.value.id)) {
            return err(refusal('permission-denied', 'A chapter helper can read only documents still in its chapter.', { target: call.name }));
          }
          return harness.call({ ...call, params: { ...input, doc: node.value.id } }, context);
        }
        return awaited(call.name) ? harness.callAsync(call, context) : harness.call(call, context);
      },
      trace: (entry) => {
        const row: TraceEntry = { ...entry, agentPath };
        pushRow(turn, row);
        onTrace(row);
      },
    };
    return subagents.run(spec, { agent: spec.name, brief: params.brief, ...(scope.length === 0 ? {} : { scope }) }, handle, turn.signal);
  }

  function chapterScope(scope: readonly string[] | undefined, overrides: ContextOverrides | undefined) {
    const leaveOut = overrides?.exclude ?? [];
    const hidden = new Set([...harness.withheldAnywhere(), ...leaveOut.flatMap((ref) => ref.kind === 'doc' ? [ref.id] : [])]);
    return chaptersOf(harness.state, scope, hidden, new Set(leaveOut.flatMap((ref) => ref.kind === 'codex' ? [ref.id] : [])));
  }

  const chapterRoute = (turn: Turn) => gateway.resolveRequestRoute({
    ...(turn.pins.profileId === undefined ? {} : { profileId: turn.pins.profileId }),
    ...(turn.pins.model === undefined ? {} : { model: turn.pins.model }),
    ...(turn.pins.thinking === undefined ? {} : { thinking: turn.pins.thinking }),
    ...(options.role === undefined ? {} : { role: options.role }),
  });

  function chapterPlan(turn: Turn, step: PlanStep, params: DelegateParams, alreadyReserved = 0) {
    const overrides = step.contextOverrides ?? turn.contextOverrides;
    const chapters = chapterScope(params.scope, overrides);
    if (!chapters.ok) return chapters;
    const calls = chapters.value.length * SUBAGENT_SPECS[params.agent].maxModelCalls;
    const meterLeft = (turn.meter?.limits.maxModelCalls ?? Infinity) - (turn.meter?.spend().modelCalls ?? 0);
    if (calls > 200 - turn.chapterCalls + alreadyReserved || calls + 1 > meterLeft || callsLeft(turn) < 1) {
      return err(limitExceeded('The chapter batch does not fit the remaining call budget, including one planner call.', 'select fewer top-level Manuscript folders', 'agent.delegate'));
    }
    const session = sessionLimits();
    const sessionLeft = (session.maxModelCalls ?? Infinity) - ctx.sessionUse.modelCalls - turn.modelCalls - turn.chapterCalls + alreadyReserved;
    if (calls + 1 > sessionLeft) {
      return err(limitExceeded('The chapter batch does not fit the remaining session model-call budget, including one planner call.', 'select fewer top-level Manuscript folders', 'agent.delegate'));
    }
    const route = chapterRoute(turn);
    if (route === undefined) return err(refusal('invalid-params', 'Choose an authorised provider before requesting chapter helpers.', { target: step.tool }));
    const { expected, limits } = route;
    const output = transmittedOutputCap(limits);
    const price = limits.pricePer1k;
    const window = limits.contextWindow;
    const cacheWrite = Math.max(1, limits.cache?.writeMultiplier ?? 1);
    const ceiling = window === undefined || price === undefined ? undefined : calls * (window * price.prompt * cacheWrite + output * price.completion) / 1000;
    const forecast = ceiling === undefined ? 'A cost ceiling is unavailable for this route.' : `At most ${formatUsd(ceiling)} at this route’s listed price, before any cache discount.`;
    const priceOverride = canonicalJson(options.price?.() ?? null);
    return ok({
      chapters: chapters.value,
      calls,
      expectedRoute: expected,
      priceOverride,
      notice: `Chapter delegation: ${chapters.value.length} chapters, up to ${calls} helper model calls. ${forecast}`,
      fingerprint: canonicalJson([step.params, overrides ?? null, chapters.value.map(({ id, scope }) => [id, scope]), expected.stamp, priceOverride]),
    });
  }

  async function runChapterDelegate(turn: Turn, step: PlanStep, id: string, params: DelegateParams, approval: string | undefined): Promise<ToolOutcome> {
    const planned = chapterPlan(turn, step, params);
    if (!planned.ok) return err(planned.error);
    const { calls, fingerprint, expectedRoute: plannedRoute } = planned.value;
    const credentialRevision = await gateway.credentialRevision(plannedRoute.profileId);
    const approvalFingerprint = canonicalJson([fingerprint, credentialRevision]);
    if (approval === undefined) {
      return err(refusal('permission-denied', 'Chapter delegation needs the writer’s approval before starting any helpers.', {
        target: step.tool, details: { chapterApproval: approvalFingerprint },
      }));
    }
    const scopeChanged = () => err(refusal('permission-denied', 'The approved chapter scope or route changed. No helpers were started.', {
      target: step.tool, correctiveHint: 'send a new chapter delegation call for the writer to approve',
    }));
    if (approval !== approvalFingerprint) return scopeChanged();
    checkStop(turn);
    guardReadBoundary(turn);
    guardRecoveredSpend(turn);
    turn.chapterCalls += calls;
    let ready: ReturnType<typeof chapterPlan>;
    let readyCredentials: string;
    try {
      await syncRun(turn, 0, 'running', calls);
      readyCredentials = await gateway.credentialRevision(plannedRoute.profileId);
      checkStop(turn);
      guardReadBoundary(turn);
      ready = chapterPlan(turn, step, params, calls);
    } catch (error) {
      turn.chapterCalls -= calls;
      throw error;
    }
    if (!ready.ok || canonicalJson([ready.value.fingerprint, readyCredentials]) !== approval) {
      turn.chapterCalls -= calls;
      await syncRun(turn, 0);
      return scopeChanged();
    }
    const { chapters, expectedRoute, priceOverride } = ready.value;
    const spec = SUBAGENT_SPECS[params.agent];
    const batchPath = `${turn.id}/chapters#${turn.delegations + 1}`;
    const work = chapters.map((chapter) => ({ key: chapter.id, input: { chapter, path: `${turn.id}/${spec.name}#${++turn.delegations}` } }));
    const use = usageOf(turn);
    const session = sessionLimits();
    const tokensLeft = Math.min(turn.budget.maxTokens ?? Infinity, (session.maxTokens ?? Infinity) - ctx.sessionUse.tokens) - use.tokens;
    const costLeft = Math.min(turn.budget.maxCostUsd ?? Infinity, (session.maxCostUsd ?? Infinity) - (ctx.sessionUse.costUsd ?? 0)) - (use.costUsd ?? 0);
    const chapterMeter = policyOf(turn).decides && (Number.isFinite(tokensLeft) || Number.isFinite(costLeft)) ? createBudgetMeter({
      ...(Number.isFinite(tokensLeft) ? { maxTokens: Math.max(0, tokensLeft) } : {}),
      ...(Number.isFinite(costLeft) ? { maxCostUsd: Math.max(0, costLeft) } : {}),
    }) : undefined;
    cardFor(turn, id, step.tool, step.params, 'running');
    let view: DelegationView = { agent: spec.name, agentPath: batchPath, reserved: calls, outcome: 'running', trace: [] };
    showDelegation(turn, id, view, { progress: 0, total: chapters.length });
    let started = 0;
    const outcomes = await fanOut(work, async ({ chapter, path }) => {
      started += 1;
      const guard = () => {
        if (chapterRoute(turn)?.expected.stamp !== expectedRoute.stamp || canonicalJson(options.price?.() ?? null) !== priceOverride) {
          throw new Error('The approved provider, model or price changed. Ask the writer to approve the new route.');
        }
        const live = chapterScope([chapter.id], step.contextOverrides ?? turn.contextOverrides);
        const current = live.ok ? live.value[0] : undefined;
        if (current?.id !== chapter.id || canonicalJson(current.scope) !== canonicalJson(chapter.scope)) {
          throw new Error('The approved chapter scope changed. This helper request was not sent; ask the writer to approve the new scope.');
        }
      };
      return runDelegateChild(turn, step, params, chapter.scope, path, (row) => {
        view = { ...view, trace: [...view.trace, row] };
      }, { state: chapter.state, expectedRoute: { ...expectedRoute, credentialRevision }, guard, ...(chapterMeter === undefined ? {} : { meter: chapterMeter }) });
    }, {
      concurrency: 4,
      ...signalOf(turn),
      onSettled: (done, total) => showDelegation(turn, id, view, { progress: done, total }),
    });
    chapterMeter?.dispose();
    turn.chapterCalls -= (work.length - started) * spec.maxModelCalls;
    const results = outcomes.map((outcome) => {
      if (!outcome.ok) return { chapter: outcome.key, status: 'failed' as const, summary: outcome.error };
      const result = outcome.value;
      rememberDelegate(turn, result);
      const { dropped: _dropped, ...data } = result;
      return { chapter: outcome.key, ...data, summary: result.summary.slice(0, Math.floor(8000 / chapters.length)) };
    });
    const completed = results.filter((result) => result.status === 'done').length;
    const summary = `${completed} / ${chapters.length} chapter helpers completed.`;
    view = {
      ...view,
      outcome: turn.signal?.aborted === true ? 'partial' : completed > 0 ? 'done' : 'failed',
      result: [summary, ...results.map((result) => result.summary)].join('\n'),
      proposed: outcomes.reduce((count, outcome) => count + (outcome.ok ? outcome.value.proposedSteps.length : 0), 0),
    };
    showDelegation(turn, id, view);
    if (turn.signal?.aborted === true) {
      moveCard(turn, id, 'failed', { error: STOPPED_STEP });
      throw new TurnStopped();
    }
    const outcome = delegationOutcome({ notice: DELEGATE_NOTICE, summary, results }, summary);
    if (outcome.ok) return outcome;
    return delegationOutcome({
      notice: DELEGATE_NOTICE,
      summary,
      omitted: 'Some chapter details did not fit the response. Delegate fewer chapters to read their proposed changes.',
      results: results.map(({ chapter, status, summary: notes }) => ({ chapter, status, summary: notes.slice(0, Math.floor(4800 / chapters.length)) })),
    }, summary);
  }

  return { showDelegation, runDelegate, rememberDelegate, delegationOutcome, runDelegateChild, chapterScope, chapterRoute, chapterPlan, runChapterDelegate };
}
