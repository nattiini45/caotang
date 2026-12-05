/**
 * A hall's suggested coherence checks, as the Findings tab offers them ([halls.md §10, default 11](../../../docs/architecture/halls.md)):
 * the hall says which checks suit this kind of project, the writer answers once, and the answer is kept in app settings because the checks a
 * scan runs are the writer's own — never the project's, and never a hall's to switch on.
 *
 * Pure: the definition is read elsewhere, so what is left is the question "is there anything to ask" and "what does yes mean".
 */

import { DETERMINISTIC_CHECK_IDS, type DeterministicCheckId } from '@caotang/coherence';

import type { HallCheckAnswers } from './settings.js';

/**
 * The checks worth asking about for one project: the hall's suggestion, kept to the checks this build has, minus the ones already on — a
 * check the writer already runs is not news. `undefined` when there is nothing to ask, which is every project without a hall.
 */
export function hallChecksToOffer(suggested: readonly string[], enabled: readonly DeterministicCheckId[], answers: HallCheckAnswers, projectId: string): readonly DeterministicCheckId[] | undefined {
  // Once the writer has answered for this project, the question is closed: "not now" is an answer, not a deferral (halls.md §10).
  if (Object.hasOwn(answers, projectId)) return undefined;
  const on = new Set(enabled);
  const offered = DETERMINISTIC_CHECK_IDS.filter((id) => suggested.includes(id) && !on.has(id));
  return offered.length === 0 ? undefined : offered;
}

/** The checks a "use them" answer turns on: the ones already on, plus the offer, in registry order. */
export function withHallChecks(enabled: readonly DeterministicCheckId[], offered: readonly DeterministicCheckId[]): readonly DeterministicCheckId[] {
  const wanted = new Set([...enabled, ...offered]);
  return DETERMINISTIC_CHECK_IDS.filter((id) => wanted.has(id));
}
