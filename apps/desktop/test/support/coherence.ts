/**
 * Coherence review fixtures: the document body and id read out of a review prompt, and the queued review approval a task record
 * carries over a project's whole scope.
 */
import { emptyCoherenceFile, planReview } from '@caotang/coherence';
import type { ProjectState } from '@caotang/store';

import type { QueuedReviewApproval, QueuedReviewRoute } from '../../src/app/queued-review.js';

/** The document text between the prompt's document markers. */
export function bodyOf(user: string): string {
  const start = user.indexOf('--- BEGIN DOCUMENT ---\n') + '--- BEGIN DOCUMENT ---\n'.length;
  return user.slice(start, user.indexOf('\n--- END DOCUMENT ---'));
}

/** The document id the prompt's scope line names. */
export function docIdOf(user: string): string {
  return /docId: ([A-Za-z0-9]+)\)/.exec(user)?.[1] ?? '';
}

/** A queued review's approval over `state`'s whole scope, at `route` and with `fingerprint`. */
export function reviewApproval(state: ProjectState, route: QueuedReviewRoute, fingerprint: string): QueuedReviewApproval {
  const plan = planReview(state, emptyCoherenceFile(), { scope: { mode: 'full' } });
  return {
    plan,
    route,
    callBound: { extractCalls: plan.estimate.extractCalls, verifyCallsAtMost: plan.estimate.verifyCallsAtMost },
    scopeDocIds: plan.scopeDocIds,
    categories: plan.categories,
    maxFindings: plan.maxFindings,
    fingerprint,
  };
}
