/** plan-run — running an approved plan through the harness, step by step. Linked onto the loop context by `loop.ts`. */

import { ok, type CommandError, type Result } from '@caotang/bus';
import { refusal } from '../../errors.js';
import { askBackFor, planStepCallId, type PlanOptions, type PlanOutcome, type PlanStep, type StepResult } from '../../plan.js';
import type { Turn } from './types.js';
import { signalOf } from './stop.js';
import { toolStep } from './tools.js';
import type { LoopContext } from './context.js';
export interface PlanRunApi {
  planRun(turn: Turn, plan: { readonly steps: readonly PlanStep[] }, context: { readonly turnId: string; readonly callId: string }, planOptions: PlanOptions, ): Promise<Result<PlanOutcome, CommandError>>;
}

export function createPlanRun(ctx: LoopContext): PlanRunApi {
  const { beginSkillAccess, changedSince, finishSkillLoad, harness, hasExecutionHook, hookReplacements, liveStepRefusal, logApplied, logFailed, logIntent, modelHookActor, revisionsNow } = ctx;

  /**
   * Runs a plan's steps from `planOptions.from` through the harness. A turn with a run log runs them one at a time, writing each step's intent
   * before it runs and its applied record after the project is saved; the outcome is the one the whole plan would have given. A turn without
   * one is a single `executePlan`, as it always was.
   */
  async function planRun(
    turn: Turn,
    plan: { readonly steps: readonly PlanStep[] },
    context: { readonly turnId: string; readonly callId: string },
    planOptions: PlanOptions,
  ): Promise<Result<PlanOutcome, CommandError>> {
    const executable = { steps: plan.steps.map(toolStep) };
    const from = planOptions.from ?? 0;
    const until = planOptions.until ?? plan.steps.length;
    if (turn.run === undefined) {
      if (!plan.steps.slice(from, until).some((step) => hasExecutionHook(turn, step.tool))) {
        return harness.executePlan(executable, context, planOptions);
      }
      const preflight = harness.previewPlan(executable, { ...planOptions, turnId: context.turnId });
      if (!preflight.ok) return preflight;
      if (!preflight.value.ok) return ok({ status: 'refused', preflight: preflight.value });
    }
    const completed: StepResult[] = [];
    let undoGroupId: string | undefined;
    const group = (): { undoGroupId?: string } => (undoGroupId === undefined ? {} : { undoGroupId });
    for (let index = from; index < until; index += 1) {
      const step = plan.steps[index] as PlanStep;
      const callId = planStepCallId(context.callId, index);
      if (planOptions.signal?.aborted === true) return ok({ status: 'stopped', completed, stoppedAt: index, ...group() });
      const intentError = turn.run === undefined ? undefined : await logIntent(turn, callId, index, step);
      if (intentError !== undefined) {
        await logFailed(turn, callId, index, step.tool, intentError.message);
        return ok({ status: 'failed', completed, failedAt: index, error: intentError, askBack: askBackFor(intentError), ...group() });
      }
      let before = revisionsNow();
      let loggedApplied = false;
      if (turn.run !== undefined) await beginSkillAccess(turn, step.tool);
      let result: Result<PlanOutcome, CommandError>;
      if (turn.run !== undefined && !hasExecutionHook(turn, step.tool)) {
        result = harness.executePlan(executable, context, { ...planOptions, from: index, until: index + 1 });
      } else {
        const preflight = turn.run === undefined
          ? undefined
          : harness.previewPlan(executable, { ...planOptions, turnId: context.turnId, from: index, until: index + 1 });
        if (preflight !== undefined && !preflight.ok) {
          result = preflight;
        } else if (preflight !== undefined && !preflight.value.ok) {
          result = ok({ status: 'refused', preflight: preflight.value });
        } else {
          const proposal = planOptions.proposals?.[index];
          const call = { name: step.tool, callId, params: step.params, ...(proposal === undefined || proposal === null ? {} : { proposal }) };
          const granted = { turnId: context.turnId, permission: { approvedPlan: true } } as const;
          const pending = hasExecutionHook(turn, step.tool)
            ? harness.callWithHooks(call, { ...granted, ...signalOf(turn) }, {
                check: () => liveStepRefusal(turn, step),
                rewrite: (replacement) => { hookReplacements.set(step, replacement); },
                beforeApply: () => { before = revisionsNow(); },
                afterApply: (outcome) => {
                  if (!outcome.ok || turn.run === undefined) return;
                  loggedApplied = true;
                  if (outcome.value.undoGroupId !== undefined) turn.undoGroupId ??= outcome.value.undoGroupId;
                  return logApplied(turn, callId, index, step.tool, outcome.value.summary, before, changedSince(before)).then(() => turn.run?.broken !== true);
                },
              }, modelHookActor(turn, step))
            : harness.call(call, granted);
          const outcome = pending instanceof Promise ? await pending : pending;
          if (outcome.ok) {
            result = ok({
              status: 'applied', steps: [{ index, tool: step.tool, expect: step.expect, value: outcome.value }],
              ...(outcome.value.undoGroupId === undefined ? {} : { undoGroupId: outcome.value.undoGroupId }),
            });
          } else if (turn.signal?.aborted === true && outcome.error.details?.['completedCommands'] === undefined) {
            await logFailed(turn, callId, index, step.tool, outcome.error.message);
            result = ok({ status: 'stopped', completed: [], stoppedAt: index });
          } else {
            const groupId = outcome.error.details?.['undoGroupId'];
            result = ok({
              status: 'failed', completed: [], failedAt: index, error: outcome.error, askBack: askBackFor(outcome.error),
              ...(typeof groupId === 'string' ? { undoGroupId: groupId } : {}),
            });
          }
        }
      }
      if (turn.run !== undefined) await finishSkillLoad(turn, step.tool);
      if (!result.ok) {
        await logFailed(turn, callId, index, step.tool, result.error.message);
        return result;
      }
      const outcome = result.value;
      if (outcome.status === 'applied') {
        completed.push(...outcome.steps);
        undoGroupId ??= outcome.undoGroupId;
        if (undoGroupId !== undefined) turn.undoGroupId ??= undoGroupId;
        if (turn.run !== undefined && !loggedApplied) await logApplied(turn, callId, index, step.tool, outcome.steps[0]?.value.summary, before);
        continue;
      }
      if (outcome.status === 'failed') {
        await logFailed(turn, callId, index, step.tool, outcome.error.message);
        undoGroupId ??= outcome.undoGroupId;
        return ok({ ...outcome, completed, ...group() });
      }
      if (outcome.status === 'refused') {
        // Refused at the first step it is the whole plan's refusal; after earlier steps ran, the project moved under the plan, and it failed here.
        const entry = outcome.preflight.steps.find((checked) => checked.status === 'refused');
        const error = entry?.error ?? refusal('invalid-params', 'the step was refused before it ran', { correctiveHint: 'correct the step and send it again' });
        await logFailed(turn, callId, index, step.tool, error.message);
        if (completed.length === 0) return result;
        return ok({ status: 'failed', completed, failedAt: index, error, askBack: askBackFor(error), ...group() });
      }
      return ok({ status: 'stopped', completed, stoppedAt: outcome.stoppedAt, ...group() });
    }
    return ok({ status: 'applied', steps: completed, ...group() });
  }

  return { planRun };
}
