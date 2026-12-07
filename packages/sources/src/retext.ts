/** The re-extraction plan — sources-and-evidence.md §5.4. Pure: no files, no commands. */

import type { SourceAnchor, SourceAnnotation } from './model.js';
import type { ReadingProjection } from './projection.js';
import { verifyAnchor, type VerificationStatus } from './verify.js';

export interface RetextAnnotationPlan {
  readonly annotationId: string;
  /** The status the annotation would carry against the new projection. */
  readonly status: VerificationStatus;
  /** The rewritten anchor when the quote moved; absent otherwise, so a drifted quote keeps its old range. */
  readonly anchor?: SourceAnchor;
}

export interface RetextPlan {
  readonly annotations: readonly RetextAnnotationPlan[];
  /** Count of annotations whose status against the new projection differs from their status against the old. */
  readonly changesStatus: number;
  readonly counts: Record<VerificationStatus, number>;
}

/**
 * Re-verify every annotation of one source against a freshly extracted projection. The
 * `changesStatus` count is what the confirmation names before the command writes (§5.4):
 * an annotation already drifted on the old projection is not a change.
 */
export function planRetext(
  annotations: readonly SourceAnnotation[],
  oldProjection: ReadingProjection,
  newProjection: ReadingProjection,
  sourceSha: string,
  newProjectionSha: string,
): RetextPlan {
  const counts: Record<VerificationStatus, number> = { verified: 0, moved: 0, ambiguous: 0, drifted: 0, missing: 0 };
  let changesStatus = 0;
  const planned = annotations.map((annotation) => {
    const before = verifyAnchor(annotation.anchor, oldProjection);
    const after = verifyAnchor(annotation.anchor, newProjection, sourceSha, newProjectionSha);
    counts[after.status] += 1;
    if (before.status !== after.status) changesStatus += 1;
    const entry: RetextAnnotationPlan = {
      annotationId: annotation.id,
      status: after.status,
      ...(after.status === 'moved' && after.anchor !== undefined ? { anchor: after.anchor } : {}),
    };
    return entry;
  });
  return { annotations: planned, changesStatus, counts };
}
