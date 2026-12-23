/** model-call — the single model-call site: tracing, guard checks, hooks, wire choice and the call bound. Linked onto the loop context by `loop.ts`. */

import { RESERVED_TOKENS } from '@caotang/context';
import { estimateTokens, promptTokensOf, textOf, type AttemptTarget, type ChatChunk, type ChatRequest, type RoleTarget, type RouteHooks, type ToolDef, type Usage } from '@caotang/gateway';
import { type PlanStep } from '../../plan.js';
import type { PictureTranscriptionPlan, TranscriptionSecondRead } from '../../tools/transcription.js';
import { budgetStop } from '../mode.js';
import { type BudgetMeter, type Reservation } from '../budget.js';
import { complete, type ModelCall, type ModelCallOptions } from '../drafting.js';
import { plannerToolDefs } from '../protocol.js';
import { stableToolOrder, watched } from '../cache-watch.js';
import { transmittedOutputCap } from '../output-cap.js';
import { MODEL_HOOK_OUTPUT_TOKENS, MODEL_HOOK_REPLY_MAX, type ModelHookActor, type ModelHookRewrite } from '../../model-hooks.js';
import { fitToWindow } from '../window.js';
import { promptModelOf } from '../storyboard-model.js';
import type { TranscriptionRouteInfo, Pins, Turn } from './types.js';
import { isHookContinuation } from './wording.js';
import { signalOf, BudgetExceeded, modelCallBound } from './stop.js';
import type { LoopContext } from './context.js';
export interface ModelCallApi {
  settling(turn: Turn, reservation: Reservation | undefined, request: ChatRequest, signal?: AbortSignal, hookGuard?: () => void, chapter?: { readonly refund: () => void; readonly guard: () => void; readonly meter?: BudgetMeter; readonly reservation?: Reservation }, start?: RoleTarget): AsyncGenerator<ChatChunk, void, undefined>;
  guardRunLog(turn: Turn): void;
  guardReadBoundary(turn: Turn): void;
  modelCall(turn: Turn, choices?: ModelCallOptions): ModelCall;
  hookReplacements: WeakMap<PlanStep, ModelHookRewrite>;
  rewrittenBy: WeakMap<PlanStep, ReadonlySet<string>>;
  modelHookActor(turn: Turn, step?: PlanStep): ModelHookActor | undefined;
  hasExecutionHook(turn: Turn, tool: string): boolean;
  agentCall(turn: Turn, agentPath: string, limit: number, chapter?: { readonly expectedRoute: NonNullable<ChatRequest['expectedRoute']>; readonly guard: () => void; readonly meter?: BudgetMeter }): ModelCall;
  nativeToolsFor(pins: Pins): ToolDef[] | undefined;
  nativeTools(turn: Turn): ToolDef[] | undefined;
  transcriptionRoute(turn: Turn, route?: TranscriptionSecondRead): TranscriptionRouteInfo;
  secondRouteProblem(turn: Turn, plan: PictureTranscriptionPlan): string | undefined;
  plannerCall(turn: Turn, maxOutputTokens?: number): ModelCall;
  promptModel(turn: Turn): ReturnType<typeof promptModelOf>;
}

export function createModelCall(ctx: LoopContext): ModelCallApi {
  const { answeredKey, compaction, destinationFor, emit, gateway, guardRecoveredSpend, harness, hasSink, hitOf, hookRoute, loadEvery, modelHookOutput, options, pinIsRolePrimary, plannerListings, policyOf, requestContext, reserveCall, startAtOf, stepRouted, stopError, syncRun, taint, usageOf, usageSessionId, worstCaseOf } = ctx;

  /** A stream whose reservation is settled with the usage it ended with, or the estimate when the provider reported none, however it ends. */
  async function* settling(turn: Turn, reservation: Reservation | undefined, request: ChatRequest, signal?: AbortSignal, hookGuard?: () => void, chapter?: { readonly refund: () => void; readonly guard: () => void; readonly meter?: BudgetMeter; readonly reservation?: Reservation }, start?: RoleTarget): AsyncGenerator<ChatChunk, void, undefined> {
    let held = reservation;
    let usage: Usage | undefined;
    let delivered = '';
    let sent = false;
    let refused = false;
    const beforeSend = (): void => {
      try { guardRunLog(turn); guardReadBoundary(turn); guardRecoveredSpend(turn); chapter?.guard(); hookGuard?.(); } catch (error) { refused = !sent; throw error; }
      turn.sentModelRequest = true;
      sent = true;
    };
    /**
     * The route's admission of a fallback target (provider-gateway §6): the attempt that just ended is counted as spend with what it
     * used, and the destination's own worst case takes the call's place before its request opens. Sized this way, a fallback can
     * never spend against only the primary's reservation. A refusal ends the turn here, with no request sent to that profile.
     */
    const admitAttempt = (target: AttemptTarget): void => {
      // A chapter helper's own reservation is not this turn's, and its request is stamped to one profile: the route moves nowhere.
      if (turn.meter === undefined || held === undefined || (chapter?.reservation !== undefined && chapter.reservation === held)) return;
      const next = turn.meter.renew(held, usage, { promptTokens: held.promptTokens, completionTokens: estimateTokens(delivered) }, worstCaseOf(request, target));
      // The attempt before the move is spend now, and the text it delivered belongs to it: the next one starts its own estimate.
      usage = undefined;
      delivered = '';
      if (!next.ok) {
        held = undefined;
        throw stopError(turn, request, next.error, gateway.profiles.get(target.profileId)?.name);
      }
      held = next.value;
      emit({ type: 'budget', turnId: turn.id, spend: turn.meter.spend(), limits: turn.meter.limits });
    };
    /**
     * The turn's memory of where a role's route moved (provider-gateway §6): the destination that answered is where that role's next
     * request starts, until the turn ends. It is written only for a request routed by its role, so a pinned destination never becomes
     * the start of a route the writer did not choose.
     */
    const routeRole = request.role;
    const remembers = routeRole !== undefined && request.profileId === undefined && request.expectedRoute === undefined;
    const route: RouteHooks = {
      ...(start === undefined ? {} : { startAt: start.profileId }),
      admitAttempt,
      ...(remembers && routeRole !== undefined ? { answered: (target: AttemptTarget): void => { turn.answeredAt.set(answeredKey(routeRole, request.step), target); } } : {}),
    };
    try {
      for await (const chunk of gateway.complete(request, signal, beforeSend, route)) {
        if (chunk.usage !== undefined) usage = chunk.usage;
        const delta = `${chunk.delta ?? ''}${chunk.reasoningDelta ?? ''}`;
        delivered += hookGuard === undefined ? delta : delta.slice(0, Math.max(0, MODEL_HOOK_REPLY_MAX - delivered.length));
        yield chunk;
      }
    } finally {
      if ((hookGuard !== undefined || chapter !== undefined) && !sent) refused = true;
      if (refused) {
        if (chapter !== undefined) chapter.refund();
        else {
          turn.modelCalls -= 1;
          emit({ type: 'model.call', turnId: turn.id, used: turn.modelCalls, limit: ctx.maxModelCalls });
        }
      }
      if (held !== undefined && turn.meter !== undefined) {
        if (refused) turn.meter.release(held);
        else turn.meter.settle(held, usage, { promptTokens: held.promptTokens, completionTokens: estimateTokens(delivered) });
        emit({ type: 'budget', turnId: turn.id, spend: turn.meter.spend(), limits: turn.meter.limits });
      }
      if (chapter?.reservation !== undefined) {
        if (refused) chapter.meter?.release(chapter.reservation);
        else chapter.meter?.settle(chapter.reservation, usage, { promptTokens: chapter.reservation.promptTokens, completionTokens: estimateTokens(delivered) });
      }
    }
  }

  const guardRunLog = (turn: Turn): void => {
    if (options.runLog?.required?.() === true && (turn.run === undefined || turn.run.broken)) {
      throw new Error('The required run log could not be saved, so no further goal work was started.');
    }
  };

  const guardReadBoundary = (turn: Turn): void => {
    if (harness.readPolicy() === turn.requestReadPolicy && turn.preparedReadBoundary?.(turn.sentModelRequest) !== false) return;
    turn.readPolicy = undefined;
    throw new BudgetExceeded({
      code: 'needs_input',
      reason: 'The read boundary changed while this turn was running. The prepared request was not sent.',
      options: ['Send the request again under the current read rules', 'Start a new session'],
    });
  };

  const modelCall = (turn: Turn, choices: ModelCallOptions = {}): ModelCall => {
    const role = choices.role ?? options.role;
    const planner = choices.plan ?? false;
    const onDelta = choices.delta;
    const hookGuard = choices.hookGuard;
    const step = choices.step;
    return {
    gateway: {
      complete: (request, signal) => {
        guardRunLog(turn);
        if (turn.modelCalls >= ctx.maxModelCalls) throw modelCallBound(ctx.maxModelCalls);
        // While a mode decides the cards, the other budgets hold a turn to what it was allowed to spend without asking.
        if (policyOf(turn).decides) {
          const hit = hitOf(turn, usageOf(turn), true);
          if (hit !== undefined) throw new BudgetExceeded(budgetStop(hit));
        }
        // A request that names its own destination, or carries the approval stamp of one, is never routed by a step: the destination
        // the caller named is the whole route, and stamping a step would make the gateway look for a different one.
        const stamped = request.profileId !== undefined || request.expectedRoute !== undefined;
        let asked = { ...request, sessionId: usageSessionId, ...(role === undefined ? {} : { role }), ...(step === undefined || stamped ? {} : { step }) };
        // A turn's earlier request under this role may have moved the route (provider-gateway §6): the destination that answered is
        // where this one starts, so its window, cap and price are what the fit, the meter and the reservation are read against.
        const start = startAtOf(turn, asked);
        const limitsOf = (at: ChatRequest) => gateway.modelLimits(
          start?.profileId ?? at.profileId,
          start?.model ?? at.model,
          start?.thinking ?? at.thinking,
          at,
        );
        if (planner) {
          const limits = limitsOf(asked);
          const reserveTokens = transmittedOutputCap(limits, asked.maxOutputTokens) + RESERVED_TOKENS;
          const fitted = fitToWindow(asked.messages, {
            ...(limits.contextWindow === undefined ? {} : { windowTokens: limits.contextWindow }),
            reserveTokens,
            keepToolResults: compaction.keepToolResults,
          });
          if (fitted.cleared.length > 0) {
            turn.messages.splice(0, turn.messages.length, ...fitted.messages);
            emit({ type: 'context.cleared', turnId: turn.id, cleared: fitted.cleared });
          }
          asked = { ...asked, messages: fitted.messages };
          if (!fitted.fits) {
            if (turn.plannerPrompt !== undefined) emit({ type: 'context-meter', turnId: turn.id, ...requestContext(turn.plannerPrompt, asked.messages, limits) });
            throw new BudgetExceeded({
              code: 'needs_input',
              reason: `The ${planner === 'compaction' ? 'compaction request' : 'planner'} needs about ${promptTokensOf(asked.messages)} prompt tokens plus ${reserveTokens} reserved tokens, but this model's window is ${limits.contextWindow} tokens. No request was sent.`,
              options: ['Compact the conversation', 'Raise the budget', 'Start a new session'],
              window: { promptTokens: promptTokensOf(asked.messages), reserveTokens, windowTokens: limits.contextWindow! },
            });
          }
        }
        guardReadBoundary(turn);
        hookGuard?.();
        if (planner === true && asked.messages.some(isHookContinuation)) asked = { ...asked, privatePayload: true };
        if (hookGuard === undefined && asked.messages.some((message) => textOf(message.content).includes('<<untrusted source="mcp-history:'))) taint(turn, [{ serverName: '', label: 'earlier conversation (connected-server text)' }]);
        const reservation = reserveCall(turn, asked, undefined, start);
        turn.modelCalls += 1;
        turn.calls += 1;
        const sent = !hasSink() ? asked : { ...asked, callIndex: turn.calls };
        if (planner && turn.plannerPrompt !== undefined) {
          const limits = limitsOf(sent);
          emit({ type: 'context-meter', turnId: turn.id, ...requestContext(turn.plannerPrompt, sent.messages, limits) });
        }
        emit({ type: 'model.call', turnId: turn.id, used: turn.modelCalls, limit: ctx.maxModelCalls });
        if (planner === 'compaction') emit({ type: 'session.compacting', turnId: turn.id });
        return watched(turn.cache, turn.calls, sent, planner === true, settling(turn, reservation, sent, signal, hookGuard, undefined, start));
      },
    },
    turnId: turn.id,
    ...signalOf(turn),
    // The turn's pins apply to the session's own role only: a call under another role resolves that role's profile, model and
    // thinking at the gateway instead of borrowing the session's. A pin that is the role's own primary is left off, so its
    // authorised fallbacks may answer; anything else is sent to the pinned destination alone.
    // A step the writer routed on its own is not the session's destination: the pins name where the panel's planning goes, so they
    // stand everywhere the step names no destination of its own (§6).
    ...(pinIsRolePrimary(turn, role) || stepRouted(turn, role, step) ? {} : {
      ...(turn.pins.profileId === undefined || role !== options.role ? {} : { profileId: turn.pins.profileId }),
      ...(turn.pins.model === undefined || role !== options.role ? {} : { model: turn.pins.model }),
      ...(turn.pins.thinking === undefined || role !== options.role ? {} : { thinking: turn.pins.thinking }),
    }),
    // A draft's deltas go to its scene's ghost region (`draft.delta`), and every other call's to the panel's stream tail.
    onDelta: onDelta ?? ((delta) => emit({ type: 'model.delta', turnId: turn.id, delta })),
    // Reasoning has one sink on every call — the panel's collapsed "Thinking" block. A draft's reasoning is the
    // turn's reasoning too: the ghost region gets `draft.delta` prose only, so nothing here lands in the editor.
    onReasoning: (delta) => emit({ type: 'model.reasoning', turnId: turn.id, delta }),
  };
  };


  const hookReplacements = new WeakMap<PlanStep, ModelHookRewrite>();
  const rewrittenBy = new WeakMap<PlanStep, ReadonlySet<string>>();

  function modelHookActor(turn: Turn, step?: PlanStep): ModelHookActor | undefined {
    if (turn.modelHooks.length === 0) return undefined;
    const skipped = step === undefined ? undefined : rewrittenBy.get(step);
    const hooks = skipped === undefined ? turn.modelHooks : turn.modelHooks.filter((hook) => !skipped.has(hook.id));
    const route = turn.modelHookRoute;
    if (route === undefined) return { hooks };
    return {
      hooks,
      complete: async (messages, signal, stillAllowed) => {
        const guard = () => {
          if (signal.aborted || turn.run?.broken === true || !stillAllowed() || hookRoute(turn.pins.profileId)?.identity !== route.identity || modelHookOutput() > MODEL_HOOK_OUTPUT_TOKENS) {
            throw new Error('The model hook request no longer matches its execution boundary.');
          }
        };
        guard();
        await syncRun(turn, 1, 'running');
        try {
          // A hook is not routed by a step: its consent named one destination, which `expectedRoute` holds it to.
          const call = modelCall(turn, { role: 'background', hookGuard: guard });
          const request: ChatRequest = {
            messages: [...messages],
            turnId: turn.id,
            privatePayload: true,
            expectedRoute: { profileId: route.profileId, model: route.model },
            thinking: 'off',
            maxOutputTokens: MODEL_HOOK_OUTPUT_TOKENS,
          };
          let text = '';
          let finish: ChatChunk['finishReason'];
          for await (const chunk of call.gateway.complete(request, signal)) {
            if (chunk.toolCalls?.length || (chunk.delta?.length ?? 0) > MODEL_HOOK_REPLY_MAX - text.length) return undefined;
            text += chunk.delta ?? '';
            finish = chunk.finishReason ?? finish;
          }
          return finish === 'stop' ? text : undefined;
        } finally {
          if (!signal.aborted) await syncRun(turn, 0);
        }
      },
    };
  }

  const hasExecutionHook = (turn: Turn, tool: string): boolean => harness.hasMcpHook(tool) || turn.modelHooks.some((hook) => hook.tool === tool);

  /**
   * A delegated agent's call site (agent-harness §2, "Delegate"). The turn reserved the agent's calls up front, so these are bound by that
   * reservation and not counted again against the turn's bound. Each request carries the agent path for the ledger, the turn's id so the
   * turn's totals sum its children, and the session's own pins. The agent's text and reasoning never stream to the panel.
   */
  const agentCall = (turn: Turn, agentPath: string, limit: number, chapter?: { readonly expectedRoute: NonNullable<ChatRequest['expectedRoute']>; readonly guard: () => void; readonly meter?: BudgetMeter }): ModelCall => {
    let used = 0;
    return {
      gateway: {
        complete: (request, signal) => {
          const chapterMeter = chapter?.meter;
          let chapterReservation: Reservation | undefined;
          try {
            guardRunLog(turn);
            if (used >= limit) throw modelCallBound(limit);
            guardReadBoundary(turn);
            chapter?.guard();
            const asked = { ...request, sessionId: usageSessionId, ...(options.role === undefined ? {} : { role: options.role }), ...(chapter === undefined ? {} : { expectedRoute: chapter.expectedRoute }) };
            const start = startAtOf(turn, asked);
            if (chapterMeter !== undefined) chapterReservation = reserveCall(turn, asked, chapterMeter, start);
            const reservation = reserveCall(turn, asked, undefined, start);
            used += 1;
            turn.calls += 1;
            const sent = !hasSink() ? asked : { ...asked, callIndex: turn.calls };
            return settling(turn, reservation, sent, signal, undefined, chapter === undefined ? undefined : {
              ...chapter, refund: () => { turn.chapterCalls -= 1; }, ...(chapterReservation === undefined ? {} : { reservation: chapterReservation }),
            }, start);
          } catch (error) {
            if (chapterReservation !== undefined) chapterMeter?.release(chapterReservation);
            if (chapter !== undefined) turn.chapterCalls -= 1;
            throw error;
          }
        },
      },
      turnId: turn.id,
      agentPath,
      ...signalOf(turn),
      ...(turn.pins.profileId === undefined ? {} : { profileId: turn.pins.profileId }),
      ...(turn.pins.model === undefined ? {} : { model: turn.pins.model }),
      ...(turn.pins.thinking === undefined ? {} : { thinking: turn.pins.thinking }),
    };
  };

  /**
   * The tool declarations a native planner call may send, or `undefined` on the JSON wire: the model
   * behind this turn's profile and model must report `tools` in its capabilities, and there must be
   * tools to declare. A gateway with no `modelCaps` reports nothing, which is the fallback either way.
   */
  const nativeToolsFor = (pins: Pins): ToolDef[] | undefined => {
    if (gateway.modelCaps?.(pins.profileId, pins.model)?.tools !== true) return undefined;
    const tools = plannerToolDefs(plannerListings(), harness.loadedNativeTools(), harness.loadedExternalTools(), loadEvery());
    return tools.length === 0 ? undefined : tools;
  };
  const nativeTools = (turn: Turn): ToolDef[] | undefined => nativeToolsFor(turn.pins);


  function transcriptionRoute(turn: Turn, route?: TranscriptionSecondRead): TranscriptionRouteInfo {
    // The read is the `read` step's call (the card shows that destination, and `runAwaited` sends there), so the card names it.
    const sent = route === undefined ? destinationFor(turn, options.role, 'read') : undefined;
    const profileId = route?.profileId ?? sent?.profileId ?? turn.pins.profileId;
    const model = route?.model ?? sent?.model ?? turn.pins.model;
    const resolved = options.transcriptionRoute?.(profileId, model);
    if (resolved !== undefined) return resolved;
    return {
      profileId: profileId ?? '',
      model: model ?? '',
      label: model ?? (profileId === undefined ? 'active model' : 'profile default model'),
      vision: gateway.modelCaps?.(profileId, model)?.vision === true,
    };
  }

  /** A second read is another, working vision route, chosen before its cost is approved. */
  function secondRouteProblem(turn: Turn, plan: PictureTranscriptionPlan): string | undefined {
    if (plan.secondRead === undefined) return undefined;
    const primary = transcriptionRoute(turn);
    const second = transcriptionRoute(turn, plan.secondRead);
    if (primary.profileId === second.profileId && primary.model === second.model) {
      return 'the second read names the same route as the first, so it would not be an independent read. Choose another vision profile or model in Settings › Providers.';
    }
    if (!second.vision) {
      return `the second-read route ${second.label} does not accept pictures. Choose a model with vision in Settings › Providers, or remove secondRead.`;
    }
    return undefined;
  }

  /**
   * The planner's own calls: the one budgeted call site, with the turn's declarations added on the
   * native wire. The list is rebuilt here, on the call itself, so a tool a mid-turn `tool.search`
   * loaded is declared on the very next request.
   */
  const plannerCall = (turn: Turn, maxOutputTokens?: number): ModelCall => {
    const base = modelCall(turn, { role: options.role, plan: true, step: 'plan' });
    const call = maxOutputTokens === undefined ? base : { ...base, maxOutputTokens };
    if (!turn.native) return call;
    // The declarations keep the turn's first order, and a tool loaded mid-turn joins at the end: the prompt cache keys on the
    // tools first, so re-sorting them would cost every later call its cached prefix (provider-gateway §3).
    const fresh = plannerToolDefs(plannerListings(), harness.loadedNativeTools(), harness.loadedExternalTools(), loadEvery(), undefined, turn.nonce);
    const tools = stableToolOrder(turn.declaredTools, fresh);
    turn.declaredTools = tools;
    return tools.length === 0 ? call : { ...call, tools };
  };


  /**
   * The model the prompt-pack engine calls through: each of its requests is one generation of the turn, so it
   * counts against the bound — and each runs under the 'drafting' role, whatever role the session itself carries.
   */
  const promptModel = (turn: Turn) =>
    promptModelOf(
      async (messages, jsonSchemaHint) => (await complete(modelCall(turn, { role: 'drafting', step: 'draft' }), messages, { jsonSchemaHint })).text,
      turn.pins.model ?? '',
    );

  return { settling, guardRunLog, guardReadBoundary, modelCall, hookReplacements, rewrittenBy, modelHookActor, hasExecutionHook, agentCall, nativeToolsFor, nativeTools, transcriptionRoute, secondRouteProblem, plannerCall, promptModel };
}
