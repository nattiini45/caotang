/**
 * What a background run needs to know about a plan, without a model (agent-harness §2, "Background runs").
 *
 * A plan the writer sends to the background is staged on its own and reviewed later as a turn (`stageOnly` and
 * `submitStaged` in loop.ts). Three questions are answered here, all pure over the plan and the project: whether a plan may
 * run unattended and how many model calls it needs, which documents each step read when it was staged, and which staged
 * steps can no longer be trusted when the writer opens the result. The per-tool answers are rows of `MODEL_BACKED`.
 */

import { getRevision, type ProjectState } from '@caotang/store';

import { isToolName } from '../metadata.js';
import type { PlanStep } from '../plan.js';
import { modelBackedOf, reviewCallBoundOk, type ReviewCallBound } from './model-backed.js';

export { reviewCallBoundOk, type ReviewCallBound };

/** A plan that needs at least this many model calls is offered the background before it is staged. */
export const BACKGROUND_OFFER_MIN_CALLS = 5;

export function estimatedStepCalls(step: PlanStep, review?: ReviewCallBound): number {
  return modelBackedOf(step.tool)?.calls(step, review) ?? 0;
}

export function estimatedModelCalls(steps: readonly PlanStep[], reviews?: readonly (ReviewCallBound | undefined)[]): number {
  return steps.reduce((sum, step, index) => sum + estimatedStepCalls(step, reviews?.[index]), 0);
}

/** Whether a plan may run in the background; `reason` says why not, in words for the writer. */
export type BackgroundEligibility = { readonly eligible: true } | { readonly eligible: false; readonly reason: string };

/**
 * A plan may run in the background when every step is a native tool and at least one step drafts with a model or is a coherence review
 * the host has bounded and costed. The run executes nothing but staging and the approved review, so a step that drafts nothing is fine:
 * it runs at review, under the normal card. An external tool is refused because it could write while nobody watches.
 */
export function backgroundEligibility(steps: readonly PlanStep[], reviews?: readonly (ReviewCallBound | undefined)[], options?: { readonly allowNoModelStep?: boolean }): BackgroundEligibility {
  const external = steps.find((step) => !isToolName(step.tool));
  if (external !== undefined) return { eligible: false, reason: `${external.tool} is an external tool, and external tools do not run unattended.` };
  if (steps.some((step, index) => step.tool === 'coherence.review' && !reviewCallBoundOk(reviews?.[index]))) {
    return { eligible: false, reason: 'A coherence review cannot be queued yet, so this plan runs now.' };
  }
  if (steps.some((step) => step.tool === 'skill.load' || step.tool === 'skill.read')) {
    return { eligible: false, reason: 'Skills belong to this turn and cannot move to a background task. Send this request again to run it in the foreground.' };
  }
  if (steps.some((step) => step.tool === 'timeline.edit')) {
    return { eligible: false, reason: 'A timeline edit is checked against the days and parts as they are when the card is shown, so this plan runs now.' };
  }
  if (options?.allowNoModelStep !== true && !steps.some((step) => modelBackedOf(step.tool) !== undefined)) return { eligible: false, reason: 'No step of this plan drafts with a model.' };
  return { eligible: true };
}

/** The revision of each document a step reads, by document id, taken before the step's model calls. */
export type StepRevisions = Readonly<Record<string, number>>;

/** The revisions of what `step` reads now: recorded before the step is staged, compared with the project at review. */
export function revisionsOf(state: ProjectState, step: PlanStep): StepRevisions {
  const revisions: Record<string, number> = {};
  for (const id of modelBackedOf(step.tool)?.reads(state, step) ?? []) revisions[id] = getRevision(state, id);
  return revisions;
}

/** Whether a staged proposal has the shape its tool's port reads. Stored data is untrusted, so a tampered or damaged one is refused here. */
export function proposalShapeOk(tool: string, proposal: unknown): boolean {
  return modelBackedOf(tool)?.shapeOk(proposal) ?? false;
}

/**
 * Which staged steps are out of date: a model-backed step with no usable proposal (its staging failed, or the stored proposal fails its
 * shape guard), or one whose recorded revisions no longer match the project. Such a step cannot be approved; the card's own Retry
 * drafts it again in the foreground, or the writer drops it.
 */
export function staleSteps(
  state: ProjectState,
  steps: readonly PlanStep[],
  proposals: readonly unknown[],
  revisions: readonly (StepRevisions | undefined)[],
): boolean[] {
  const present = new Set(state.manifest.tree.map((node) => node.id));
  return steps.map((step, index) => {
    const row = modelBackedOf(step.tool);
    if (row === undefined) return false;
    if (!row.shapeOk(proposals[index])) return true;
    return Object.entries(revisions[index] ?? {}).some(([id, revision]) => !present.has(id) || getRevision(state, id) !== revision);
  });
}
