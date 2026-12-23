/**
 * The plan card's own types, shared by its parts: a second transcription route the writer configured, and
 * the estimated cost a step carries. `PlanCard.tsx` re-exports the route choice its callers import.
 */

import type { PlanStepView } from '@caotang/harness';

export interface TranscriptionRouteChoice {
  readonly profileId: string;
  readonly model?: string;
  readonly label: string;
  readonly vision: boolean;
}

/** A step's estimated cost, as the card's step view carries it: the prompt's, or a staged review's (coherence.md §5.3). */
export type PlanStepCost = NonNullable<PlanStepView['cost']>;
