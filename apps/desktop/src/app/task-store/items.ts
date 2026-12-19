/**
 * What a task stages and what its review shows (agent-harness §2): the items a plan is staged in, the step one item stages, the
 * calls it costs and the review the staged items form. Part of the task store (task-store.ts); the record and its validation
 * live in model.ts and the database store in store.ts.
 */
import { MODEL_BACKED_TOOLS, estimatedStepCalls, mergePreviews, stagedOf, type PlanStep, type PromptPreview, type StepRevisions } from '@caotang/harness';
import type { TaskItem, TaskRecord } from './model.js';

/**
 * The items a plan is staged in: one for each model-backed step, and for a synopsis step one for each document, so a failure or a stop
 * costs only the documents after it. A step that drafts nothing has no item: it runs at review, under the card.
 */
export function itemsOf(steps: readonly PlanStep[]): TaskItem[] {
  const items: TaskItem[] = [];
  for (const [index, step] of steps.entries()) {
    if (!MODEL_BACKED_TOOLS.has(step.tool)) continue;
    const docs = step.params['docs'];
    if (step.tool === 'synopsis.fill' && Array.isArray(docs) && docs.length > 0 && docs.every((ref) => typeof ref === 'string')) {
      for (const ref of new Set(docs as string[])) items.push({ key: `${index}:${ref}`, step: index, ref, state: 'pending' });
    } else {
      items.push({ key: `${index}`, step: index, state: 'pending' });
    }
  }
  return items;
}

/** The step one item stages: the plan's step, or for a synopsis item the step narrowed to its document. */
export function stepOfItem(task: Pick<TaskRecord, 'steps'>, item: TaskItem): PlanStep {
  const step = task.steps[item.step] as PlanStep;
  return item.ref === undefined ? step : { ...step, params: { ...step.params, docs: [item.ref] } };
}

/** The model calls one item makes when it is staged. */
export const callsOfItem = (task: Pick<TaskRecord, 'steps'>, item: TaskItem): number => estimatedStepCalls(stepOfItem(task, item));

/** What a review of the task is given: the plan as it will be shown, and the drafts and revisions staged for it. */
export interface TaskReview {
  readonly steps: readonly PlanStep[];
  readonly proposals: readonly unknown[];
  readonly revisions: readonly StepRevisions[];
  /** Documents of a synopsis step that could not be drafted and are left out of the review. */
  readonly omitted: number;
}

/**
 * The task's staged items as a plan to review. The documents of a synopsis step come back together as one batch; a document that was
 * not drafted is left out of the step, so the card shows the work that was done, and the omission is counted. A step with nothing
 * staged keeps its own parameters and no draft, so the card shows it as out of date.
 */
export function reviewOf(task: TaskRecord): TaskReview {
  const proposals: unknown[] = [];
  const revisions: StepRevisions[] = [];
  const steps: PlanStep[] = [];
  let omitted = 0;
  for (const [index, step] of task.steps.entries()) {
    if (step.tool === 'coherence.review') continue;
    const own = task.items.filter((item) => item.step === index);
    const staged = own.filter((item) => item.state === 'staged');
    if (own.length === 0 || staged.length === 0) {
      steps.push(step);
      proposals.push(undefined);
      revisions.push({});
      continue;
    }
    if (step.tool === 'synopsis.fill' && own.some((item) => item.ref !== undefined)) {
      omitted += own.length - staged.length;
      const merged: { docId: string; synopsis: string }[] = [];
      const previews: PromptPreview[] = [];
      let cut = false;
      let reads: Record<string, number> = {};
      for (const item of staged) {
        const part = item.proposal as { items?: { docId: string; synopsis: string }[]; cut?: boolean } | undefined;
        merged.push(...(Array.isArray(part?.items) ? part.items : []));
        const context = stagedOf(item.proposal).context;
        if (context !== undefined) previews.push(context);
        cut ||= part?.cut === true;
        reads = { ...reads, ...(item.revisions ?? {}) };
      }
      steps.push({ ...step, params: { ...step.params, docs: staged.flatMap((item) => (item.ref === undefined ? [] : [item.ref])) } });
      const context = mergePreviews(previews);
      proposals.push({ items: merged, ...(cut ? { cut: true } : {}), ...(context === undefined ? {} : { context }) });
      revisions.push(reads);
      continue;
    }
    const only = staged[0] as TaskItem;
    steps.push(step);
    proposals.push(only.proposal);
    revisions.push(only.revisions ?? {});
  }
  return { steps, proposals, revisions, omitted };
}
