/** converse — the planner conversation: delivering steering notes, offers and the model exchange. Linked onto the loop context by `loop.ts`. */

import { type Result } from '@caotang/bus';
import { type ModelLimits, type ToolCall as WireToolCall } from '@caotang/gateway';
import { parsePlan, type Plan, type PlanStep } from '../../plan.js';
import { complete, assistantOf, type Completion } from '../drafting.js';
import { callArgs, parseReply, REPLY_SCHEMA_HINT, steeringMessage, stepsRefusalMessage, type Reply } from '../protocol.js';
import { requestCapFor, transmittedOutputCap } from '../output-cap.js';
import { BACKGROUND_OFFER_MIN_CALLS, backgroundEligibility, estimatedModelCalls } from '../background.js';
import type { PlanOfferReview, OfferAnswer, WireReply, Turn, Settled } from './types.js';
import { expectOf } from './wording.js';
import { checkStop, budgetAskBack, cutReplyWords, cutAskBack } from './stop.js';
import type { LoopContext } from './context.js';
export interface ConverseApi {
  deliverNotes(turn: Turn): void;
  offerBackground(turn: Turn, plan: Plan, fromPlanner: boolean): Promise<Settled | undefined>;
  cutOf(turn: Turn, reply: Completion, asked: number | undefined): { readonly atCap: boolean; readonly cap: number; readonly advertised?: number };
  plannerLimits(turn: Turn, asked: number | undefined): ModelLimits;
  afterCut(turn: Turn, cut: { readonly atCap: boolean; readonly cap: number; readonly advertised?: number }): Settled | undefined;
  converse(turn: Turn): Promise<Settled>;
}

export function createConverse(ctx: LoopContext): ConverseApi {
  const { callsLeft, emit, flushWire, gateway, guardRepeats, harness, options, phase, plannerCall, policyOf, riskOf, runReads, runWrites, stage, syncRun } = ctx;

  /**
   * Hands the model the notes the writer sent since its last request (agent-harness §2): one user message per note, after the
   * previous reply's tool messages so the conversation stays valid on the native wire. A note a card is still waiting on is
   * not here yet; it lands after the decision.
   */
  function deliverNotes(turn: Turn): void {
    const waiting = turn.notes.filter((note) => note.deliveredAtCall === undefined);
    if (waiting.length === 0) return;
    if (turn.native) flushWire(turn);
    for (const note of waiting) {
      note.deliveredAtCall = turn.modelCalls + 1;
      turn.messages.push({ role: 'user', content: steeringMessage(note.text) });
      emit({ type: 'steer', turnId: turn.id, note: { noteId: note.noteId, text: note.text, deliveredAtCall: note.deliveredAtCall } });
    }
  }

  /**
   * The writer's choice for a plan that needs many model calls, asked before any of them is made (`AgentSessionOptions.beforeStage`).
   * Undefined means stage the plan now. The wait ends at once with a cancel when the writer stops the turn.
   */
  async function offerBackground(turn: Turn, plan: Plan, fromPlanner: boolean): Promise<Settled | undefined> {
    const ask = options.beforeStage;
    if (ask === undefined || turn.tainted || harness.loadedSkills(turn.id).length > 0) return undefined;
    const reviews = plan.steps.map((step, index): PlanOfferReview | undefined => {
      if (step.tool !== 'coherence.review' || options.reviewOffer === undefined) return undefined;
      const overrides = step.contextOverrides ?? turn.contextOverrides;
      const planned = harness.reviewPlan(step.params, overrides);
      if (!planned.ok) return undefined;
      const preview = options.reviewOffer({ ...step, ...(overrides === undefined ? {} : { contextOverrides: overrides }) }, planned.value);
      return preview === undefined ? undefined : { ...preview, stepIndex: index, ...(overrides === undefined ? {} : { contextOverrides: structuredClone(overrides) }) };
    });
    const bounds = reviews.map((review) => review?.callBound);
    if (!backgroundEligibility(plan.steps, bounds).eligible) return undefined;
    const calls = estimatedModelCalls(plan.steps, bounds);
    const costedReviews = reviews.filter((review): review is PlanOfferReview => review !== undefined);
    if (costedReviews.length === 0 && (!fromPlanner || calls < BACKGROUND_OFFER_MIN_CALLS)) return undefined;
    checkStop(turn);
    phase(turn, 'awaiting-approval');
    const { signal } = turn;
    turn.deciding = true;
    turn.meter?.pauseClock();
    let release = (): void => {};
    try {
      const asked = ask({ turnId: turn.id, steps: plan.steps, ...(turn.contextOverrides === undefined ? {} : { contextOverrides: structuredClone(turn.contextOverrides) }), estimatedCalls: calls, turnCap: ctx.maxModelCalls, ...(costedReviews.length === 0 ? {} : { reviews: costedReviews }) });
      const stopped = new Promise<OfferAnswer>((resolve) => {
        if (signal === undefined) return;
        const onAbort = (): void => resolve('cancel');
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        release = () => signal.removeEventListener('abort', onAbort);
      });
      const answer = await Promise.race([asked, stopped]);
      if (signal?.aborted === true || answer === 'cancel') return { status: 'cancelled' };
      if (answer === 'now') return undefined;
      return { status: 'replied', queuedInBackground: true, text: `Queued in the background: ${calls} model ${calls === 1 ? 'call' : 'calls'}. Results appear in Tasks when ready.` };
    } finally {
      release();
      turn.meter?.resumeClock();
      turn.deciding = false;
    }
  }

  /**
   * How a cut planner reply that could not be read is described: whether it reached the output cap its request was sent with (the
   * provider's reported completion tokens against that cap), and the cap. Without the provider's count it is not said to have reached it.
   */
  function cutOf(turn: Turn, reply: Completion, asked: number | undefined): { readonly atCap: boolean; readonly cap: number; readonly advertised?: number } {
    const limits = plannerLimits(turn, asked);
    const cap = transmittedOutputCap(limits, asked);
    const atCap = reply.completionTokens !== undefined && reply.completionTokens >= cap;
    return { atCap, cap, ...(limits.modelMaxOutputTokens === undefined ? {} : { advertised: limits.modelMaxOutputTokens }) };
  }

  /** The limits of a planner request that asks for `asked`: the turn's pins and the session's role, the route `plannerCall` sends through. */
  function plannerLimits(turn: Turn, asked: number | undefined): ModelLimits {
    return gateway.modelLimits(turn.pins.profileId, turn.pins.model, turn.pins.thinking, {
      ...(asked === undefined ? {} : { maxOutputTokens: asked }),
      ...(options.role === undefined ? {} : { role: options.role }),
    });
  }

  /**
   * After an unreadable cut reply: the retry is once. A second such reply, or no model call left for the retry, ends the turn on an
   * ask-back about the cut, naming the output limit when a cut reached its request's cap. Otherwise the next request asks for twice the cap, never above the model's advertised cap,
   * when the reply reached the cap it was sent with; a reply cut for another reason (the context, the provider's own) keeps its cap.
   */
  function afterCut(turn: Turn, cut: { readonly atCap: boolean; readonly cap: number; readonly advertised?: number }): Settled | undefined {
    turn.unreadCuts += 1;
    if (cut.atCap) turn.cutCap = cut.cap;
    // A retry that was cut short of its raised cap still follows a reply that reached the output limit: the ask-back names that limit.
    if (turn.unreadCuts > 1 || callsLeft(turn) < 1) return { status: 'failed', askBack: cutAskBack(turn.cutCap !== undefined, turn.cutCap) };
    // The raise is in transmitted terms: twice the cap the cut reply went out with, held to the advertised cap. The request asks for
    // the cap the settlement turns into that, so a budget route's thinking is not added a second time on top of it.
    if (cut.atCap && cut.advertised !== undefined && cut.advertised > cut.cap) {
      const target = Math.min(cut.advertised, cut.cap * 2);
      turn.plannerCap = requestCapFor(target, (asked) => transmittedOutputCap(plannerLimits(turn, asked), asked));
    }
    return undefined;
  }

  /** The model conversation of one turn: a reply, parsed, with a bad one answered by the words it needs. */
  async function converse(turn: Turn): Promise<Settled> {
    for (;;) {
      checkStop(turn);
      if (callsLeft(turn) < 1) return { status: 'failed', askBack: budgetAskBack(ctx.maxModelCalls) };
      phase(turn, 'planning');
      // The loaded-tools addendum is read for each request, not once per turn: a search earlier in this turn may have loaded
      // a tool the model has not been told about yet. It is sent again only when the set has changed (context-assembly §2).
      const addendum = harness.loadedAddendum();
      if (addendum !== undefined && addendum !== turn.addendumSent) {
        turn.messages.push({ role: 'user', content: addendum });
        turn.addendumSent = addendum;
      }
      deliverNotes(turn);
      await syncRun(turn, 1, 'running');
      // A raised cap is for the one request after an unreadable cut reply, and is spent by it.
      const cap = turn.plannerCap;
      turn.plannerCap = undefined;
      const reply = await complete(plannerCall(turn, cap), turn.messages, turn.native ? undefined : { jsonSchemaHint: REPLY_SCHEMA_HINT });
      turn.messages.push(assistantOf(reply));
      turn.replyCut = false;
      if (reply.cut) turn.cutReplies += 1;

      let plan: Plan;
      if (turn.native) {
        // A reply's calls are the plan's steps, in the order they were made; its text is the card's
        // rationale. A call whose arguments do not parse is refused back by its id, like a JSON reply
        // that could not be parsed, and nothing of the reply is staged.
        const calls = reply.toolCalls ?? [];
        if (calls.length === 0) return { status: 'replied', text: reply.text };
        const pending: WireReply = { calls, results: new Map() };
        turn.wireReplies.push(pending);
        const steps: PlanStep[] = [];
        const malformed: { index: number; tool: string; message: string }[] = [];
        for (const [index, call] of calls.entries()) {
          const args = callArgs(call);
          const step: PlanStep = { tool: call.name, params: args.params ?? {}, expect: expectOf(reply.text) };
          steps.push(step);
          turn.wireSteps.set(step, call);
          if (args.error !== undefined) {
            malformed.push({ index, tool: call.name, message: args.error });
            pending.results.set(call.id, { ok: false, body: args.error });
          }
        }
        if (malformed.length > 0) {
          turn.malformedReplies += 1;
          // A cut reply's last call is the one that stops mid-way: its refusal names the cut, not its arguments, and keeps its step number.
          // An earlier call that failed to parse was whole when it arrived, so it keeps its own refusal.
          const truncated = reply.cut ? malformed.find((refused) => refused.index === calls.length - 1) : undefined;
          const cut = truncated === undefined ? undefined : cutOf(turn, reply, cap);
          if (truncated !== undefined && cut !== undefined) {
            truncated.message = cutReplyWords(cut.atCap);
            pending.results.set((calls[truncated.index] as WireToolCall).id, { ok: false, body: truncated.message });
          }
          flushWire(turn);
          turn.messages.push({
            role: 'user',
            content: malformed.map((refused) => `Step ${refused.index + 1} (${refused.tool}) was refused: ${refused.message}`).join('\n'),
          });
          if (cut !== undefined) {
            const ended = afterCut(turn, cut);
            if (ended !== undefined) return ended;
          }
          continue;
        }
        // The native reply is bound by the same plan schema as the JSON reply (plan.ts `PLAN_STEPS_MAX`):
        // an over-bound reply is refused back to the model, answered by every call's id, and none of it
        // runs — the JSON wire's own feedback, instead of a turn that fails at the card or runs unbounded
        // reads. The validated copy is only the check; the steps below stay the objects `wireSteps` keys on.
        const bounded = parsePlan({ steps });
        if (!bounded.ok) {
          const words = stepsRefusalMessage(bounded.error);
          for (const call of calls) pending.results.set(call.id, { ok: false, body: words });
          flushWire(turn);
          turn.messages.push({ role: 'user', content: words });
          continue;
        }
        plan = { steps };
        // Every call parsed, but the reply was cut: the plan may be missing the steps after its last call. Its card says so.
        turn.replyCut = reply.cut;
      } else {
        const parsed: Result<Reply, string> = parseReply(reply.text);
        if (!parsed.ok) {
          turn.malformedReplies += 1;
          // The parse decides whether there is a problem; the finish reason decides how it is described (issue #97).
          const cut = reply.cut ? cutOf(turn, reply, cap) : undefined;
          turn.messages.push({ role: 'user', content: cut === undefined ? parsed.error : cutReplyWords(cut.atCap) });
          if (cut !== undefined) {
            const ended = afterCut(turn, cut);
            if (ended !== undefined) return ended;
          }
          continue;
        }
        if (parsed.value.kind === 'reply') return { status: 'replied', text: parsed.value.text };
        plan = parsed.value.plan;
      }

      if (policyOf(turn).decides) guardRepeats(turn, plan.steps);
      const offered = policyOf(turn).readOnly ? undefined : await offerBackground(turn, plan, true);
      if (offered !== undefined) return offered;
      const staged = await stage(turn, plan.steps);
      if (staged.refusals.length > 0) {
        flushWire(turn);
        turn.messages.push({
          role: 'user',
          content: staged.refusals.map((refused) => `Step ${refused.index + 1} (${refused.tool}) was refused: ${refused.message}`).join('\n'),
        });
        continue;
      }
      if (plan.steps.every((step) => riskOf(step.tool) === 'read')) {
        const ended = await runReads(turn, plan.steps, staged.proposals);
        if (ended !== undefined) return ended;
        continue;
      }
      const written = await runWrites(turn, plan, staged);
      if (written === 'continue') continue;
      return written;
    }
  }

  return { deliverNotes, offerBackground, cutOf, plannerLimits, afterCut, converse };
}
