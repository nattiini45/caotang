// i18n: package-refs
/**
 * What the agent header shows for a turn's task list (agent-harness §8): the waiting card's line, or the active step with
 * its count, as a MessageRef and as English; and how close the turn is to its model-call bound.
 */

import type { MessageRef } from '@caotang/i18n';

import { isSettled, type TaskList } from './model.js';
import { english } from './phrases.js';

/**
 * The line the agent header shows: "Step 3 of 5 · Drafting “The Landing”" while an item runs (the planner row is one of the
 * items, as the checklist shows it), "Waiting for you · Plan, 3 steps" while a card waits. `null` when the turn is not running, or has nothing to say yet:
 * the header then keeps its own words. It changes when the active step changes and not when text streams.
 */
export function headerLineOf(list: TaskList): string | null {
  const ref = headerRefOf(list);
  return ref === null ? null : english(ref);
}

// The app renders nested phrases before the frame; headless callers keep the original English values.
export function headerRefOf(list: TaskList, render?: (ref: MessageRef) => string): MessageRef | null {
  if (list.phase === 'idle' || isSettled(list.phase)) return null;
  const { awaiting } = list.track;
  if (list.phase === 'awaiting-approval' && awaiting !== null) {
    return awaiting.kind === 'plan'
      ? {
          id: 'harness.progress.header.waitingPlan',
          message: 'Waiting for you · Plan, {count, plural, one {# step} other {# steps}}',
          values: { count: awaiting.steps },
        }
      : {
          id: 'harness.progress.header.waitingConfirm', message: 'Waiting for you · {content}',
          values: { content: render !== undefined && awaiting.contentRef !== undefined ? render(awaiting.contentRef) : awaiting.content },
        };
  }
  const active = list.items.find((item) => item.state === 'in_progress');
  if (active === undefined) return null;
  const steps = list.items.filter((item) => item.state !== 'skipped');
  return {
    id: 'harness.progress.header.step',
    message: 'Step {step} of {total} · {activeForm}',
    values: { step: steps.indexOf(active) + 1, total: steps.length, activeForm: render !== undefined && active.activeFormRef !== undefined ? render(active.activeFormRef) : active.activeForm },
  };
}

/** How close a turn is to its model-call bound: `limit` at the bound, `near` one call short of it (the last two calls). */
export function budgetLevelOf(modelCalls: TaskList['modelCalls']): 'ok' | 'near' | 'limit' {
  if (modelCalls.used >= modelCalls.limit) return 'limit';
  return modelCalls.used === modelCalls.limit - 1 && modelCalls.limit > 1 ? 'near' : 'ok';
}
