/** writes — executing a plan write steps and adjusting a refused one. Linked onto the loop context by `loop.ts`. */

import { preloadAnchorLibraries } from '@caotang/editor';
import { refusal } from '../../errors.js';
import { askBackFor, type AskBack, type Plan, type PlanStep } from '../../plan.js';
import { MODEL_BACKED_TOOLS as MODEL_BACKED, type EditableSteps } from '../cards.js';
import { complete, assistantOf } from '../drafting.js';
import { callArgs, parseReply, PLAN_CANCELLED_MESSAGE, refusalSentence, refusedStepsMessage, REPLY_SCHEMA_HINT, retryMessage } from '../protocol.js';
import { MODEL_HOOK_REWRITE_PENDING } from '../../model-hooks.js';
import type { Turn, Settled, Staged, Executed } from './types.js';
import { callIdFor, STAGED_STEP, STAGED_PLAN_MESSAGE, expectOf, ranAt } from './wording.js';
import { ADJUSTABLE } from './stop.js';
import type { LoopContext } from './context.js';
export interface WritesApi {
  adjustStep(turn: Turn, previous: PlanStep): Promise<PlanStep | undefined>;
  runWrites(turn: Turn, plan: Plan, staged: Staged, restore?: { readonly kind: 'plan' | 'confirm'; readonly completed: readonly number[]; readonly hookRewrites?: EditableSteps['hookRewrites'] }): Promise<Settled | 'continue'>;
  settle(turn: Turn, executed: Executed): Settled;
}

export function createWrites(ctx: LoopContext): WritesApi {
  const { asksWriter, callsLeft, cardOf, decideCard, emit, execute, flushWire, holdToBudget, hookReplacements, logCard, maxRetries, moveCard, nextCallPrefix, now, options, outsideOf, phase, plannerCall, policyOf, pushCard, pushRow, reconcileWire, redraft, refusedBeforeCard, rewrittenBy, riskOf, syncRun, trace, transferWire, wireResult, writesOf } = ctx;

  /** The adjusted step the model sends for a refused one. Anything other than one step of the same tool is not an adjustment. */
  async function adjustStep(turn: Turn, previous: PlanStep): Promise<PlanStep | undefined> {
    const tool = previous.tool;
    await syncRun(turn, 1, 'running');
    const reply = await complete(plannerCall(turn), turn.messages, turn.native ? undefined : { jsonSchemaHint: REPLY_SCHEMA_HINT });
    turn.messages.push(assistantOf(reply));
    if (turn.native) {
      const calls = reply.toolCalls ?? [];
      const only = calls.length === 1 ? calls[0] : undefined;
      if (only === undefined || only.name !== tool) return undefined;
      const args = callArgs(only);
      if (args.error !== undefined) return undefined;
      // The adjustment's call is registered like a plan's: its result is flushed at the next request.
      turn.wireReplies.push({ calls, results: new Map() });
      const step: PlanStep = { tool, params: args.params ?? {}, expect: expectOf(reply.text), ...(previous.contextOverrides === undefined ? {} : { contextOverrides: previous.contextOverrides }) };
      turn.wireSteps.set(step, only);
      return step;
    }
    const parsed = parseReply(reply.text);
    if (!parsed.ok || parsed.value.kind !== 'steps') return undefined;
    const steps = parsed.value.plan.steps;
    const only = steps[0];
    if (steps.length !== 1 || only === undefined || only.tool !== tool) return undefined;
    return { ...only, ...(previous.contextOverrides === undefined ? {} : { contextOverrides: previous.contextOverrides }) };
  }

  /**
   * The write path of a reply: a card per decision, the run, and the verify ladder on a refusal that
   * changed nothing. Returns the turn's end, or `continue` when a refused preflight went back to the model.
   */
  async function runWrites(turn: Turn, plan: Plan, staged: Staged, restore?: { readonly kind: 'plan' | 'confirm'; readonly completed: readonly number[]; readonly hookRewrites?: EditableSteps['hookRewrites'] }): Promise<Settled | 'continue'> {
    const single = plan.steps.length === 1 ? (plan.steps[0] as PlanStep) : undefined;
    // A rule that asks gives a single write-auto call the one-step card a write-confirm call has (agent-harness §4, "Rules").
    // A tainted turn does the same: the outside text it read may be what asked for the write (issue #54).
    const asked = single !== undefined && (asksWriter(single, turn.id) || (turn.tainted && riskOf(single.tool) === 'write-auto'));
    const kind: 'plan' | 'confirm' = restore?.kind ?? (single !== undefined && (riskOf(single.tool) === 'write-confirm' || asked) ? 'confirm' : 'plan');
    // A single write-auto call runs at once: a reversible op skips the plan (agent-harness §2), unless the writer asked for a plan card (`/plan`).
    // A card restored from a log is shown, not run.
    const auto = restore === undefined && single !== undefined && !asked && !turn.forcePlan && !turn.replyCut && options.stageEveryWrite !== true && riskOf(single.tool) !== 'write-confirm' && staged.stale?.some(Boolean) !== true;
    if (plan.steps.some((step) => step.params['selection'] !== undefined)) await preloadAnchorLibraries();

    let editable: EditableSteps = {
      steps: plan.steps,
      origins: plan.steps.map((_, index) => index),
      proposals: staged.proposals,
      stale: plan.steps.map((_, index) => staged.stale?.[index] === true),
      superseded: [],
      completed: [...(restore?.completed ?? [])],
      ...(restore?.hookRewrites === undefined ? {} : { hookRewrites: restore.hookRewrites }),
    };
    // Steps run in order, so what a restored card has run is its first steps and the card is checked from the first that has not.
    let from = 0;
    while (ranAt(editable, from)) from += 1;
    const prefix = nextCallPrefix(turn, auto ? 'a' : 'p');
    const checked = cardOf(turn, editable, from, 0, kind, undefined);
    if ('refused' in checked) return { status: 'failed', askBack: askBackFor(checked.refused) };

    let ladder = 0;
    let retries = 0;
    let edits = 0;
    let attempt = 0;
    let rewriteCards = 0;
    let attemptPrefix = prefix;
    let notice: string | undefined = staged.notice;
    const reviewRewrite = (executed: Executed): boolean => {
      if (executed.failedAt === undefined) return false;
      const index = executed.failedAt;
      const step = editable.steps[index] as PlanStep;
      const replacement = hookReplacements.get(step);
      if (replacement === undefined) return false;
      hookReplacements.delete(step);
      const previousKind = auto && attempt === 0 ? 'confirm' : kind;
      for (let position = index; position < editable.steps.length; position += 1) {
        const id = callIdFor(previousKind, attemptPrefix, position);
        const card = turn.statusCards.find((entry) => entry.id === id);
        if (card?.status === 'pending-approval') moveCard(turn, id, 'cancelled');
        else if (card?.status === 'running') moveCard(turn, id, 'failed', { error: MODEL_HOOK_REWRITE_PENDING });
      }
      const rewritten = { ...step, params: replacement.params };
      transferWire(turn, step, rewritten);
      rewrittenBy.set(rewritten, new Set([...(rewrittenBy.get(step) ?? []), replacement.hookId]));
      const origin = editable.origins[index] ?? index;
      const hookRewrites = [...(editable.hookRewrites ?? [])];
      hookRewrites[origin] = { tool: step.tool, field: replacement.field, name: replacement.name, before: replacement.before };
      editable = {
        ...editable, hookRewrites,
        steps: editable.steps.map((entry, position) => position === index ? rewritten : entry),
        superseded: [...editable.superseded, { origin, step }],
      };
      from = index;
      attempt += 1;
      rewriteCards += 1;
      attemptPrefix = `${prefix}.rewrite${attempt}`;
      notice = undefined;
      return true;
    };

    if (single !== undefined && auto) {
      // A single write-auto call has no card to refuse on, so its refusal goes back to the model to correct.
      if (!checked.preflight.ok) {
        const refusedEntry = checked.preflight.steps.find((entry) => entry.status === 'refused');
        refusedBeforeCard(turn, single, refusalSentence(refusedEntry?.error?.message ?? 'refused', refusedEntry?.error?.correctiveHint));
        // The call's own tool message goes first, so the refusal text that follows reads as its explanation.
        flushWire(turn);
        turn.messages.push({ role: 'user', content: refusedStepsMessage(checked.preflight, turn.nonce, outsideOf) });
        return 'continue';
      }
      // A mode that decides cards holds this write to the budgets as it holds a card (agent-harness §4).
      if (policyOf(turn).decides) holdToBudget(turn, editable, plan.steps);
      await logCard(turn, 'confirm', editable, 'running');
      await turn.run?.append({ t: 'card.decided', turnId: turn.id, decision: 'auto' });
      const executed = await execute(turn, editable, 0, 'confirm', prefix, 'auto');
      pushCard(turn, { kind: 'auto', tools: [single.tool], decision: 'auto', edits: 0, retries: 0 });
      if (!reviewRewrite(executed)) return settle(turn, executed);
    }

    for (;;) {
      const decided = await decideCard(turn, kind, attemptPrefix, { editable, from, revision: edits + retries + rewriteCards, ...(notice === undefined ? {} : { notice }) });
      notice = undefined;
      // The card may have replaced a step's object: its wire call follows the step the writer approved.
      reconcileWire(turn, editable, decided.editable);
      editable = decided.editable;
      edits += decided.edits;
      retries += decided.retries;
      if (decided.settled === 'refused') {
        return { status: 'failed', askBack: askBackFor(decided.error ?? refusal('internal', 'the card could not be checked', { correctiveHint: 'send the request again' })) };
      }
      const tools = editable.steps.slice(from).map((step) => step.tool);
      if (decided.settled === 'staged') {
        pushCard(turn, { kind, tools, decision: 'staged', edits, retries });
        const stagedSteps: { step: PlanStep; proposal: unknown }[] = [];
        for (const [index, step] of editable.steps.entries()) {
          if (index < from || ranAt(editable, index)) continue;
          const id = callIdFor(kind, attemptPrefix, index);
          moveCard(turn, id, 'cancelled');
          turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'staged' });
          pushRow(turn, { tool: step.tool, callId: id, outcome: 'refused', params: step.params }, STAGED_STEP);
          wireResult(turn, step, { ok: false, body: STAGED_STEP });
          stagedSteps.push({ step, proposal: editable.proposals[index] });
        }
        emit({ type: 'staged', turnId: turn.id, kind, steps: stagedSteps });
        // The planner is told the truth about a deferred step and the turn continues (agent-harness §14).
        if (turn.converses && turn.signal?.aborted !== true) {
          flushWire(turn);
          turn.messages.push({ role: 'user', content: STAGED_PLAN_MESSAGE });
          return 'continue';
        }
        return { status: 'cancelled' };
      }
      if (decided.settled === 'cancelled') {
        pushCard(turn, { kind, tools, decision: 'cancelled', edits, retries });
        for (const [index, step] of editable.steps.entries()) {
          if (index < from || ranAt(editable, index)) continue;
          const id = callIdFor(kind, attemptPrefix, index);
          moveCard(turn, id, 'cancelled');
          turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'cancelled' });
        }
        // A note sent with the Cancel (agent-harness §2): the plan is cancelled as any is, and the turn goes back to the model with
        // the note instead of ending. A stopped turn ends.
        if (turn.converses && turn.signal?.aborted !== true && turn.notes.some((note) => note.deliveredAtCall === undefined)) {
          flushWire(turn);
          turn.messages.push({ role: 'user', content: PLAN_CANCELLED_MESSAGE });
          return 'continue';
        }
        return { status: 'cancelled' };
      }
      pushCard(turn, decided.auto === true ? { kind: 'auto', tools, decision: 'auto', edits, retries } : { kind, tools, decision: 'approved', edits, retries });
      phase(turn, 'running');
      const acceptedCut = decided.acceptedCut === true;
      const executed = await execute(turn, editable, from, kind, attemptPrefix, 'confirmed', acceptedCut);
      editable = { ...editable, completed: [...editable.completed, ...executed.completed.map((index) => editable.origins[index] ?? index)] };
      if (executed.ok) return settle(turn, executed);
      if (reviewRewrite(executed)) continue;
      // A writer declined an external write's card mid-run: the steps before it are applied and kept, and the turn ends as cancelled.
      if (executed.cancelled === true) return { status: 'cancelled' };

      const failedAt = executed.failedAt ?? from;
      const askBack = executed.askBack as AskBack;
      const failed = editable.steps[failedAt] as PlanStep;
      attempt += 1;

      // A draft the document has moved on from: it is kept, marked stale, and the card is shown again so the
      // user retries it or cancels. The model is not asked to rewrite it (agent-harness §8).
      if (askBack.code === 'conflict' && !executed.effect && MODEL_BACKED.has(failed.tool)) {
        const stale = editable.stale.map((flag, index) => (index === failedAt ? true : flag));
        editable = { ...editable, stale };
        from = failedAt;
        attemptPrefix = `${prefix}.retry${attempt}`;
        notice =
          failed.tool === 'timeline.edit'
            ? `${askBack.reason} The edit was kept: retry it to read the timeline again, or cancel the card.`
            : `${askBack.reason} The draft was kept: retry it against the current text, or cancel the card.`;
        continue;
      }

      if (!ADJUSTABLE.has(askBack.code) || executed.effect || ladder >= maxRetries || turn.restored) return settle(turn, executed);

      // Verify ladder, rung one: the model adjusts the refused step, and the card is shown again for approval.
      if (callsLeft(turn) < 1) return settle(turn, executed);
      ladder += 1;
      phase(turn, 'retrying');
      emit({ type: 'ladder', turnId: turn.id, callId: callIdFor(kind, attemptPrefix, failedAt), attempt: ladder, askBack });
      trace({ kind: 'ladder', at: now(), turnId: turn.id, callId: callIdFor(kind, attemptPrefix, failedAt), attempt: ladder, reason: askBack.reason });
      // The run's calls are answered first: the failed step's tool message carries its refusal, and the
      // corrective text that follows names what to correct, as the JSON wire's retry does.
      flushWire(turn);
      turn.messages.push({ role: 'user', content: retryMessage(failedAt, failed.tool, askBack, turn.native, outsideOf, turn.nonce) });
      const adjusted = await adjustStep(turn, failed);
      if (adjusted === undefined) return settle(turn, executed);

      const steps = editable.steps.map((step, index) => (index === failedAt ? adjusted : step));
      const proposals = editable.proposals.map((value, index) => (index === failedAt ? undefined : value));
      // The adjusted step has no draft yet: a model-backed one is drafted just below, which clears the flag; any other one is
      // checked again by its preflight when the card is shown, so its flag stays clear.
      const stale = editable.stale.map((flag, index) => (index === failedAt ? false : flag));
      const superseded = [...editable.superseded, { origin: editable.origins[failedAt] ?? failedAt, step: failed }];
      editable = { ...editable, steps, proposals, stale, superseded };
      if (MODEL_BACKED.has(adjusted.tool)) {
        const redrafted = await redraft(turn, editable, (index) => index === failedAt);
        if (redrafted.refusal !== undefined) return { status: 'failed', askBack: askBackFor(refusal('invalid-params', redrafted.refusal, { correctiveHint: 'draft the step again' })) };
        editable = redrafted.editable;
      }
      from = failedAt;
      attemptPrefix = `${prefix}.retry${attempt}`;
      retries += 1;
    }
  }

  /** The settled outcome of a run. The summary names the writes, not the reads. */
  function settle(turn: Turn, executed: Executed): Settled {
    if (executed.ok) {
      const writes = writesOf(turn);
      return { status: 'applied', summary: writes.length > 0 ? writes.join('; ') : 'nothing changed' };
    }
    return { status: 'failed', askBack: executed.askBack ?? askBackFor(refusal('internal', 'the step failed without a reason', { correctiveHint: 'send the request again' })) };
  }

  return { adjustStep, runWrites, settle };
}
