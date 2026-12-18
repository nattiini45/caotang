/** awaited — awaited steps: external tools and async native tools that run after their card is approved. Linked onto the loop context by `loop.ts`. */

import { err } from '@caotang/bus';
import { limitExceeded, refusal } from '../../errors.js';
import { askBackFor, type PlanStep } from '../../plan.js';
import type { ToolCall, ToolOutcome } from '../../types.js';
import type { PictureTranscriptionPlan } from '../../tools/transcription.js';
import { type ModelCall } from '../drafting.js';
import { errorSummary } from '../protocol.js';
import type { Turn, Executed } from './types.js';
import { STOPPED_STEP, STOPPED_CALL, mayHaveActedOf } from './wording.js';
import { signalOf, BudgetExceeded } from './stop.js';
import type { LoopContext } from './context.js';
export interface AwaitedApi {
  runAwaited(turn: Turn, index: number, step: PlanStep, id: string, grant: 'read' | 'confirmed' | 'plan', proposal: unknown, ): Promise<Executed>;
}

export function createAwaited(ctx: LoopContext): AwaitedApi {
  const { bodyOf, cardFor, failedSources, guardRecoveredSpend, guardRunLog, harness, hasExecutionHook, liveStepRefusal, loadedExternal, logApplied, logFailed, logIntent, modelCall, modelHookActor, moveCard, options, progressTo, pushRow, recordStep, secondRouteProblem, taint, usageSessionId, wireResult } = ctx;

  /**
   * One external call of a card's step, through `mcp.invoke` (extensibility §6). A write runs under the one-step confirmation
   * its card gave, and a read runs as a read does. The step's status card moves along, and its trace row and step record are
   * written as a native call's are. An external write that fails may have reached the server, so it is never adjusted (`effect`).
   */
  async function runAwaited(
    turn: Turn,
    index: number,
    step: PlanStep,
    id: string,
    grant: 'read' | 'confirmed' | 'plan',
    proposal: unknown,
  ): Promise<Executed> {
    guardRunLog(turn);
    if (step.tool === 'coherence.review') guardRecoveredSpend(turn);
    const write = grant !== 'read';
    const card = cardFor(turn, id, step.tool, step.params, write ? 'pending-approval' : 'running');
    if (card.status !== 'running') moveCard(turn, id, 'running');
    let runProposal = proposal;
    const intentError = write ? await logIntent(turn, id, index, step) : undefined;
    let generationFailure: ToolOutcome | undefined = intentError === undefined ? undefined : err(intentError);
    if (generationFailure === undefined && step.tool === 'pictures.transcribe' && loadedExternal(step.tool) === undefined) {
      const plan = proposal as PictureTranscriptionPlan | undefined;
      if (plan?.kind !== 'pictures.transcribe' || options.transcribe === undefined) {
        generationFailure = err(
          refusal('invalid-params', 'pictures.transcribe has no approved plan and generation port, so no page was sent and nothing was written', {
            target: step.tool,
            correctiveHint: 'run the transcription through the agent in a host that supplies its vision review',
          }),
        );
      } else {
        const routeProblem = secondRouteProblem(turn, plan);
        if (routeProblem !== undefined) {
          generationFailure = err(refusal('invalid-params', routeProblem, { target: 'secondRead', correctiveHint: 'choose another vision route, or remove secondRead' }));
        } else {
          try {
            const primaryCall = modelCall(turn, { step: 'read' });
            let secondModel: ModelCall | undefined;
            if (plan.secondRead !== undefined) {
              const second = plan.secondRead;
              const { profileId: _profile, model: _model, thinking: _thinking, ...shared } = primaryCall;
              secondModel = {
                ...shared,
                profileId: second.profileId,
                ...(second.model === undefined ? {} : { model: second.model }),
              };
            }
            const generated = await options.transcribe({
              plan,
              model: primaryCall,
              ...(secondModel === undefined ? {} : { secondModel }),
            });
            if (!generated.ok) generationFailure = err(generated.error);
            else runProposal = { plan, draft: generated.value };
          } catch (error) {
            generationFailure = err(
              error instanceof BudgetExceeded
                ? limitExceeded(error.message, 'select fewer pages, drop the second read, or raise the turn’s model-call budget', step.tool)
                : refusal('internal', error instanceof Error ? error.message : String(error), {
                    target: step.tool,
                    correctiveHint: 'retry the transcription; no reviewed pages were published',
                  }),
            );
          }
        }
      }
    }
    const call: ToolCall = { name: step.tool, callId: id, params: step.params, ...(runProposal === undefined ? {} : { proposal: runProposal }) };
    // A native async tool runs under the approval its card gave: the plan's, or the one-step confirmation. Transcription generates above
    // through the same budgeted model-call site as every other draft, then its port reviews and publishes. An external tool is called
    // through its own entry, under the confirmation its card gave (extensibility §4 rule 2).
    const stepOverrides = step.contextOverrides ?? turn.contextOverrides;
    const asyncContext = { turnId: turn.id, sessionId: usageSessionId, ...signalOf(turn), ...(stepOverrides === undefined ? {} : { contextOverrides: stepOverrides }) };
    let loggedApplied = false;
    const boundary = write && hasExecutionHook(turn, step.tool) ? {
      check: () => liveStepRefusal(turn, step),
      afterApply: (result: ToolOutcome) => {
        if (!result.ok || turn.run === undefined) return;
        loggedApplied = true;
        return logApplied(turn, id, index, step.tool, result.value.summary, undefined).then(() => turn.run?.broken !== true);
      },
    } : undefined;
    const outcome =
      generationFailure ??
      (loadedExternal(step.tool) === undefined
        ? await harness.callAsync(
            call,
            grant === 'plan'
              ? { ...asyncContext, permission: { approvedPlan: true } }
              : grant === 'confirmed'
                ? { ...asyncContext, permission: { confirmed: true } }
                : asyncContext,
            boundary,
            modelHookActor(turn),
          )
        : await harness.callExternal(
            call,
            grant === 'confirmed'
              ? { turnId: turn.id, permission: { confirmed: true }, ...signalOf(turn), onProgress: progressTo(turn, call) }
              : { turnId: turn.id, ...signalOf(turn), onProgress: progressTo(turn, call) },
          ));
    // A call that was sent and did not finish (timed out, or cancelled) may have done part of its work on the server.
    const mayHaveActed = !outcome.ok && mayHaveActedOf(outcome.error) ? true : undefined;
    // These tools write findings or call a server, not documents, and the wait is long: no document is claimed for the step.
    if (write) {
      if (outcome.ok) {
        if (!loggedApplied) await logApplied(turn, id, index, step.tool, outcome.value.summary, undefined);
      }
      else await logFailed(turn, id, index, step.tool, outcome.error.message);
    }
    if (!outcome.ok && turn.signal?.aborted === true) {
      // The wait ended because the writer stopped the turn: the step did not finish, and that is not a refusal to adjust.
      // A call that had been sent says so: the server may already have acted, so it is not reported as not run.
      const reason = mayHaveActed ? STOPPED_CALL : STOPPED_STEP;
      moveCard(turn, id, 'failed', { error: reason, mayHaveActed });
      if (mayHaveActed && !outcome.ok) pushRow(turn, { tool: step.tool, callId: id, outcome: 'refused', code: outcome.error.code, params: step.params }, reason);
      else pushRow(turn, { tool: step.tool, callId: id, outcome: 'not-run', params: step.params }, reason);
      turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'cancelled', ...(mayHaveActed ? { mayHaveActed, error: reason } : {}) });
      wireResult(turn, step, { ok: false, body: reason });
      return { ok: false, cancelled: true, effect: write, completed: [] };
    }
    if (outcome.ok) {
      recordStep(turn, id, id);
      pushRow(turn, { tool: step.tool, callId: id, outcome: 'ok', params: step.params }, bodyOf(outcome.value));
      turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'done', summary: outcome.value.summary, data: outcome.value.data });
      moveCard(turn, id, 'done', { summary: outcome.value.summary });
      wireResult(turn, step, { ok: true, body: bodyOf(outcome.value) });
      return { ok: true, effect: true, completed: [index], ...(outcome.value.undoGroupId === undefined ? {} : { undoGroupId: outcome.value.undoGroupId }) };
    }
    const reason = errorSummary(outcome.error);
    pushRow(turn, { tool: step.tool, callId: id, outcome: 'refused', code: outcome.error.code, params: step.params }, reason);
    turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'failed', error: reason, ...(mayHaveActed ? { mayHaveActed } : {}) });
    moveCard(turn, id, 'failed', { error: reason, mayHaveActed });
    taint(turn, failedSources(step.tool));
    wireResult(turn, step, { ok: false, body: reason });
    // A write that failed may have reached the server or the findings file, so it is never adjusted (`effect`).
    return { ok: false, failedAt: index, effect: write, askBack: askBackFor(outcome.error), completed: [] };
  }

  return { runAwaited };
}
