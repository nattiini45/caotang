/**
 * A plan-editing state for the card-edit tests (agent-harness §2, §8): the steps a card was built from, with each step's
 * origin, proposal, staleness, supersession and completion defaulted from the steps themselves. cards.test.ts and
 * stale-steps.test.ts each edit their own steps through the same builder.
 */

import type { EditableSteps } from '../src/index.js';

export function editableSteps(steps: readonly EditableSteps['steps'][number][], over: Partial<EditableSteps> = {}): EditableSteps {
  return {
    steps,
    origins: steps.map((_, index) => index),
    proposals: steps.map(() => undefined),
    stale: steps.map(() => false),
    superseded: [],
    completed: [],
    ...over,
  };
}
