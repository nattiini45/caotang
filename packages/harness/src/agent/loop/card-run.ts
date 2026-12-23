/** card-run — executing an approved card steps, including mixed plans and the per-card run. Linked onto the loop context by `loop.ts`. */

import { err } from '@caotang/bus';
import { refusal } from '../../errors.js';
import { askBackFor, planStepCallId, type PlanStep } from '../../plan.js';
import type { ToolOutcome } from '../../types.js';
import { type EditableSteps } from '../cards.js';
import { errorSummary } from '../protocol.js';
import type { Turn, Executed } from './types.js';
import { callIdFor, NOT_RUN, STOPPED_STEP, ranAt } from './wording.js';
import { signalOf, staleRefusal, stripCut } from './stop.js';
import type { LoopContext } from './context.js';
export interface CardRunApi {
  execute(turn: Turn, editable: EditableSteps, from: number, kind: 'plan' | 'confirm', prefix: string, grant: 'auto' | 'confirmed', acceptedCut?: boolean): Promise<Executed>;
  cancelAfter(turn: Turn, editable: EditableSteps, after: number, kind: 'plan' | 'confirm', prefix: string): void;
  runMixed(turn: Turn, editable: EditableSteps, from: number, prefix: string, acceptedCut?: boolean): Promise<Executed>;
  runCard(turn: Turn, editable: EditableSteps, from: number, kind: 'plan' | 'confirm', prefix: string, grant: 'auto' | 'confirmed', acceptedCut?: boolean): Promise<Executed>;
}

export function createCardRun(ctx: LoopContext): CardRunApi {
  const { awaited, beginSkillAccess, bodyOf, cardFor, changedSince, decideCard, finishSkillLoad, harness, hasExecutionHook, hookReplacements, liveStepRefusal, loadedExternal, logApplied, logFailed, logIntent, modelHookActor, moveCard, oneStep, phase, planRun, planRunPrefix, pushCard, pushRow, recordStep, refusedAskBack, revisionsNow, riskOf, runAwaited, transferWire, wireResult } = ctx;

  /**
   * A card's run: the steps under the approval it carries, with each step's status card moved along.
   * The undo group a run produces is recorded on the turn here, whatever the outcome, so an applied
   * step is never left out of the turn's checkpoint.
   */
  async function execute(
    turn: Turn,
    editable: EditableSteps,
    from: number,
    kind: 'plan' | 'confirm',
    prefix: string,
    grant: 'auto' | 'confirmed',
    acceptedCut: boolean = false,
  ): Promise<Executed> {
    const executed = await runCard(turn, editable, from, kind, prefix, grant, acceptedCut);
    if (executed.undoGroupId !== undefined) turn.undoGroupId ??= executed.undoGroupId;
    return executed;
  }


  /**
   * The steps after a failed or declined one, which did not run, are shown as cancelled and are never run (agent-harness §7).
   */
  function cancelAfter(turn: Turn, editable: EditableSteps, after: number, kind: 'plan' | 'confirm', prefix: string): void {
    for (let index = after + 1; index < editable.steps.length; index += 1) {
      if (ranAt(editable, index)) continue;
      const later = editable.steps[index] as PlanStep;
      const id = callIdFor(kind, prefix, index);
      cardFor(turn, id, later.tool, later.params, 'pending-approval');
      moveCard(turn, id, 'cancelled');
      pushRow(turn, { tool: later.tool, callId: id, outcome: 'not-run', params: later.params }, NOT_RUN);
      turn.steps.push({ index, tool: later.tool, expect: later.expect, status: 'cancelled' });
    }
  }

  /**
   * A plan that holds an external step (extensibility §4, §6), run in the order the reply gave. Each run of native steps is one
   * sub-plan under the turn, approved by the plan card the writer approved. An external read runs without a card, as a read
   * does. An external write asks first, on a one-step confirm card of its own, because an external call is confirmed per call
   * (§4 rule 2). A writer who declines that card stops the run: the steps before it stay applied, and the turn says so.
   */
  async function runMixed(turn: Turn, editable: EditableSteps, from: number, prefix: string, acceptedCut: boolean = false): Promise<Executed> {
    const completed: number[] = [];
    let undoGroupId: string | undefined;
    let index = from;
    while (index < editable.steps.length) {
      const step = editable.steps[index] as PlanStep;
      if (ranAt(editable, index)) {
        index += 1;
        continue;
      }
      // The writer's stop is read before each step, never inside one: the steps that ran stay applied, and the rest are not run.
      if (turn.signal?.aborted === true) {
        cancelAfter(turn, editable, index - 1, 'plan', prefix);
        return { ok: false, cancelled: true, effect: completed.length > 0, completed, ...(undoGroupId === undefined ? {} : { undoGroupId }) };
      }
      const id = callIdFor('plan', prefix, index);
      if (awaited(step.tool)) {
        if (loadedExternal(step.tool) === undefined) {
          // A native async step (coherence.review) of an approved plan: the plan's approval covers it, so it runs at once.
          const proposal = acceptedCut ? stripCut([editable.proposals[index]])[0] : editable.proposals[index];
          const native = await runAwaited(turn, index, step, id, 'plan', proposal);
          if (!native.ok) {
            cancelAfter(turn, editable, index, 'plan', prefix);
            return { ...native, completed, ...(undoGroupId === undefined ? {} : { undoGroupId }) };
          }
          if (native.undoGroupId !== undefined) undoGroupId ??= native.undoGroupId;
          completed.push(index);
          index += 1;
          continue;
        }
        if (riskOf(step.tool) === 'read') {
          const read = await runAwaited(turn, index, step, id, 'read', undefined);
          if (!read.ok) {
            cancelAfter(turn, editable, index, 'plan', prefix);
            return { ...read, completed };
          }
          completed.push(index);
          index += 1;
          continue;
        }
        // An external write: its own one-step card, shown with the step as the writer approved it in the plan (or as it stands).
        const decided = await decideCard(turn, 'confirm', id, { editable: oneStep(step, index, editable.proposals[index]), from: 0, revision: 0, nested: true });
        if (decided.settled === 'cancelled') {
          pushCard(turn, { kind: 'confirm', tools: [step.tool], decision: 'cancelled', edits: decided.edits, retries: decided.retries });
          moveCard(turn, id, 'cancelled');
          turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'cancelled' });
          cancelAfter(turn, editable, index, 'plan', prefix);
          return { ok: false, cancelled: true, effect: completed.length > 0, completed, ...(undoGroupId === undefined ? {} : { undoGroupId }) };
        }
        if (decided.settled === 'refused') {
          moveCard(turn, id, 'cancelled');
          cancelAfter(turn, editable, index, 'plan', prefix);
          return {
            ok: false,
            failedAt: index,
            effect: completed.length > 0,
            askBack: askBackFor(decided.error ?? refusal('internal', 'the card could not be checked', { correctiveHint: 'send the request again' })),
            completed,
            ...(undoGroupId === undefined ? {} : { undoGroupId }),
          };
        }
        pushCard(turn, { kind: 'confirm', tools: [step.tool], decision: 'approved', edits: decided.edits, retries: decided.retries });
        phase(turn, 'running');
        const approved = decided.editable.steps[0] ?? step;
        // The step the writer left in the card is the call's answer, even when an edit made it a new object.
        transferWire(turn, step, approved);
        const write = await runAwaited(turn, index, approved, id, 'confirmed', undefined);
        if (!write.ok) {
          cancelAfter(turn, editable, index, 'plan', prefix);
          return { ...write, completed, ...(undoGroupId === undefined ? {} : { undoGroupId }) };
        }
        if (write.undoGroupId !== undefined) undoGroupId ??= write.undoGroupId;
        completed.push(index);
        index += 1;
        continue;
      }
      // A run of native steps, up to the next external one. The sub-plan carries the steps before the run as well, so a step in
      // it may name what an earlier native step created; `from` makes the harness run the run alone.
      let end = index;
      while (end < editable.steps.length && !awaited((editable.steps[end] as PlanStep).tool)) end += 1;
      const runCall = planRunPrefix(editable, from, prefix, index);
      const result = await planRun(
        turn,
        { steps: editable.steps.slice(0, end) },
        { turnId: turn.id, callId: runCall },
        { from: index, proposals: acceptedCut ? stripCut(editable.proposals.slice(0, end)) : editable.proposals.slice(0, end), ...signalOf(turn) },
      );
      if (!result.ok) {
        cancelAfter(turn, editable, index - 1, 'plan', prefix);
        return { ok: false, failedAt: index, effect: false, askBack: askBackFor(result.error), completed };
      }
      const outcome = result.value;
      if (outcome.status === 'refused') {
        cancelAfter(turn, editable, index - 1, 'plan', prefix);
        const conflict = staleRefusal(outcome.preflight);
        return {
          ok: false,
          failedAt: conflict?.index ?? index,
          effect: false,
          completed,
          askBack: conflict?.askBack ?? refusedAskBack(outcome.preflight),
        };
      }
      const finished = outcome.status === 'applied' ? outcome.steps : outcome.completed;
      for (const done of finished) {
        const ran = editable.steps[done.index] as PlanStep;
        const doneId = callIdFor('plan', prefix, done.index);
        recordStep(turn, doneId, planStepCallId(runCall, done.index));
        cardFor(turn, doneId, ran.tool, ran.params, 'pending-approval');
        moveCard(turn, doneId, 'running');
        pushRow(turn, { tool: ran.tool, callId: doneId, outcome: 'ok', params: ran.params }, bodyOf(done.value));
        turn.steps.push({ index: done.index, tool: ran.tool, expect: ran.expect, status: 'done', summary: done.value.summary, data: done.value.data });
        moveCard(turn, doneId, 'done', { summary: done.value.summary });
        wireResult(turn, ran, { ok: true, body: bodyOf(done.value) });
        completed.push(done.index);
      }
      if (outcome.undoGroupId !== undefined) undoGroupId ??= outcome.undoGroupId;
      if (outcome.status === 'applied') {
        index = end;
        continue;
      }
      if (outcome.status === 'stopped') {
        cancelAfter(turn, editable, outcome.stoppedAt - 1, 'plan', prefix);
        return { ok: false, cancelled: true, effect: completed.length > 0, completed, ...(undoGroupId === undefined ? {} : { undoGroupId }) };
      }
      const failedIndex = outcome.failedAt;
      const failed = editable.steps[failedIndex] as PlanStep;
      const failedId = callIdFor('plan', prefix, failedIndex);
      if (hookReplacements.has(failed)) {
        return { ok: false, failedAt: failedIndex, effect: completed.length > 0, completed, ...(undoGroupId === undefined ? {} : { undoGroupId }) };
      }
      const reason = errorSummary(outcome.error);
      cardFor(turn, failedId, failed.tool, failed.params, 'pending-approval');
      moveCard(turn, failedId, 'running');
      pushRow(turn, { tool: failed.tool, callId: failedId, outcome: 'refused', code: outcome.error.code, params: failed.params }, reason);
      turn.steps.push({ index: failedIndex, tool: failed.tool, expect: failed.expect, status: 'failed', error: reason });
      moveCard(turn, failedId, 'failed', { error: reason });
      wireResult(turn, failed, { ok: false, body: reason });
      cancelAfter(turn, editable, failedIndex, 'plan', prefix);
      return {
        ok: false,
        failedAt: failedIndex,
        effect: completed.some((index) => riskOf((editable.steps[index] as PlanStep).tool) !== 'read') || outcome.error.details?.['completedCommands'] !== undefined,
        askBack: outcome.askBack,
        completed,
        ...(undoGroupId === undefined ? {} : { undoGroupId }),
      };
    }
    return { ok: true, effect: true, completed, ...(undoGroupId === undefined ? {} : { undoGroupId }) };
  }

  /**
   * `grant` is how the run is authorised, and the bus records it: `auto` for a write-auto call (no
   * approval needed, and none is passed), `confirmed` for a one-step confirm card, and a plan's steps
   * run under the approval the plan card carries (the harness passes that itself). An external step is
   * called through `mcp.invoke`, under the confirmation its own card gave.
   */
  async function runCard(
    turn: Turn,
    editable: EditableSteps,
    from: number,
    kind: 'plan' | 'confirm',
    prefix: string,
    grant: 'auto' | 'confirmed',
    acceptedCut: boolean = false,
  ): Promise<Executed> {
    if (kind === 'plan' && editable.steps.some((step) => awaited(step.tool))) {
      return runMixed(turn, editable, from, prefix, acceptedCut);
    }
    if (kind === 'confirm' && awaited((editable.steps[from] as PlanStep).tool)) {
      return runAwaited(turn, from, editable.steps[from] as PlanStep, callIdFor(kind, prefix, from), 'confirmed', acceptedCut ? stripCut([editable.proposals[from]])[0] : editable.proposals[from]);
    }
    if (kind === 'confirm') {
      const step = editable.steps[from] as PlanStep;
      const id = callIdFor(kind, prefix, from);
      const proposal = acceptedCut ? stripCut([editable.proposals[from]])[0] : editable.proposals[from];
      const card = cardFor(turn, id, step.tool, step.params, grant === 'auto' ? 'running' : 'pending-approval');
      if (card.status !== 'running') moveCard(turn, id, 'running');
      const intentError = await logIntent(turn, id, from, step);
      let before = revisionsNow();
      let loggedApplied = false;
      let waitedForHook = false;
      let outcome: ToolOutcome;
      if (intentError === undefined) {
        await beginSkillAccess(turn, step.tool);
        const call = { name: step.tool, callId: id, params: step.params, ...(proposal === undefined ? {} : { proposal }) };
        const granted = { turnId: turn.id, ...(grant === 'auto' ? {} : { permission: { confirmed: true } }) } as const;
        const pending = hasExecutionHook(turn, step.tool)
          ? harness.callWithHooks(call, { ...granted, ...signalOf(turn) }, {
              check: () => liveStepRefusal(turn, step),
              rewrite: (replacement) => { hookReplacements.set(step, replacement); },
              beforeApply: () => { before = revisionsNow(); },
              afterApply: (outcome) => {
                if (!outcome.ok || turn.run === undefined) return;
                loggedApplied = true;
                return logApplied(turn, id, from, step.tool, outcome.value.summary, before, changedSince(before)).then(() => turn.run?.broken !== true);
              },
            }, modelHookActor(turn, step))
          : harness.call(call, granted);
        waitedForHook = pending instanceof Promise;
        outcome = pending instanceof Promise ? await pending : pending;
        await finishSkillLoad(turn, step.tool);
      } else {
        outcome = err(intentError);
      }
      if (outcome.ok) {
        if (!loggedApplied) await logApplied(turn, id, from, step.tool, outcome.value.summary, before);
      } else await logFailed(turn, id, from, step.tool, outcome.error.message);
      if (!outcome.ok && hookReplacements.has(step)) {
        return { ok: false, failedAt: from, effect: false, completed: [] };
      }
      if (outcome.ok) {
        recordStep(turn, id, id);
        pushRow(turn, { tool: step.tool, callId: id, outcome: 'ok', params: step.params }, bodyOf(outcome.value));
        turn.steps.push({ index: from, tool: step.tool, expect: step.expect, status: 'done', summary: outcome.value.summary, data: outcome.value.data });
        moveCard(turn, id, 'done', { summary: outcome.value.summary });
        wireResult(turn, step, { ok: true, body: bodyOf(outcome.value) });
        return { ok: true, ...(outcome.value.undoGroupId === undefined ? {} : { undoGroupId: outcome.value.undoGroupId }), effect: true, completed: [from] };
      }
      if (waitedForHook && turn.signal?.aborted === true && outcome.error.details?.['completedCommands'] === undefined) {
        pushRow(turn, { tool: step.tool, callId: id, outcome: 'not-run', params: step.params }, STOPPED_STEP);
        turn.steps.push({ index: from, tool: step.tool, expect: step.expect, status: 'cancelled' });
        moveCard(turn, id, 'failed', { error: STOPPED_STEP });
        wireResult(turn, step, { ok: false, body: STOPPED_STEP });
        return { ok: false, cancelled: true, effect: false, completed: [] };
      }
      const reason = errorSummary(outcome.error);
      pushRow(turn, { tool: step.tool, callId: id, outcome: 'refused', code: outcome.error.code, params: step.params }, reason);
      turn.steps.push({ index: from, tool: step.tool, expect: step.expect, status: 'failed', error: reason });
      moveCard(turn, id, 'failed', { error: reason });
      wireResult(turn, step, { ok: false, body: reason });
      const group = outcome.error.details?.['undoGroupId'];
      return {
        ok: false,
        failedAt: from,
        effect: outcome.error.details?.['completedCommands'] !== undefined,
        askBack: askBackFor(outcome.error),
        completed: [],
        ...(typeof group === 'string' ? { undoGroupId: group } : {}),
      };
    }

    const result = await planRun(
      turn,
      { steps: editable.steps },
      { turnId: turn.id, callId: prefix },
      { from, proposals: acceptedCut ? stripCut(editable.proposals) : editable.proposals, ...signalOf(turn) },
    );
    if (!result.ok) return { ok: false, failedAt: from, effect: false, completed: [], askBack: askBackFor(result.error) };
    const outcome = result.value;
    if (outcome.status === 'refused') {
      const conflict = staleRefusal(outcome.preflight);
      return {
        ok: false,
        failedAt: conflict?.index ?? from,
        effect: false,
        completed: [],
        askBack: conflict?.askBack ?? refusedAskBack(outcome.preflight),
      };
    }
    const finished = outcome.status === 'applied' ? outcome.steps : outcome.completed;
    for (const done of finished) {
      const step = editable.steps[done.index] as PlanStep;
      const id = callIdFor(kind, prefix, done.index);
      recordStep(turn, id, planStepCallId(prefix, done.index));
      cardFor(turn, id, step.tool, step.params, 'pending-approval');
      moveCard(turn, id, 'running');
      pushRow(turn, { tool: step.tool, callId: id, outcome: 'ok', params: step.params }, bodyOf(done.value));
      turn.steps.push({ index: done.index, tool: step.tool, expect: step.expect, status: 'done', summary: done.value.summary, data: done.value.data });
      moveCard(turn, id, 'done', { summary: done.value.summary });
      wireResult(turn, step, { ok: true, body: bodyOf(done.value) });
    }
    const completed = finished.map((done) => done.index);
    if (outcome.status === 'applied') {
      return { ok: true, ...(outcome.undoGroupId === undefined ? {} : { undoGroupId: outcome.undoGroupId }), effect: true, completed };
    }
    if (outcome.status === 'stopped') {
      // The steps before the stop are applied and kept; the stopped step and the rest are not run (agent-harness §2).
      cancelAfter(turn, editable, outcome.stoppedAt - 1, kind, prefix);
      return { ok: false, cancelled: true, effect: completed.length > 0, completed, ...(outcome.undoGroupId === undefined ? {} : { undoGroupId: outcome.undoGroupId }) };
    }
    const failedIndex = outcome.failedAt;
    const failed = editable.steps[failedIndex] as PlanStep;
    const failedId = callIdFor(kind, prefix, failedIndex);
    if (hookReplacements.has(failed)) {
      return { ok: false, failedAt: failedIndex, effect: completed.length > 0, completed, ...(outcome.undoGroupId === undefined ? {} : { undoGroupId: outcome.undoGroupId }) };
    }
    const reason = errorSummary(outcome.error);
    cardFor(turn, failedId, failed.tool, failed.params, 'pending-approval');
    moveCard(turn, failedId, 'running');
    pushRow(turn, { tool: failed.tool, callId: failedId, outcome: 'refused', code: outcome.error.code, params: failed.params }, reason);
    turn.steps.push({ index: failedIndex, tool: failed.tool, expect: failed.expect, status: 'failed', error: reason });
    moveCard(turn, failedId, 'failed', { error: reason });
    wireResult(turn, failed, { ok: false, body: reason });
    for (let index = failedIndex + 1; index < editable.steps.length; index += 1) {
      if (ranAt(editable, index)) continue;
      const later = editable.steps[index] as PlanStep;
      const id = callIdFor(kind, prefix, index);
      cardFor(turn, id, later.tool, later.params, 'pending-approval');
      moveCard(turn, id, 'cancelled');
      pushRow(turn, { tool: later.tool, callId: id, outcome: 'not-run', params: later.params }, NOT_RUN);
      turn.steps.push({ index, tool: later.tool, expect: later.expect, status: 'cancelled' });
    }
    const group = outcome.undoGroupId;
    return {
      ok: false,
      failedAt: failedIndex,
      effect: outcome.error.details?.['completedCommands'] !== undefined,
      askBack: outcome.askBack,
      completed,
      ...(group === undefined ? {} : { undoGroupId: group }),
    };
  }

  return { execute, cancelAfter, runMixed, runCard };
}
