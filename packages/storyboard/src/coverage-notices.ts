/**
 * The coverage entries a project open must name (av-script.md §6). The codec keeps a kind it does not know;
 * the open reports it once, centrally, so no reader of `meta` can silently lose the notice.
 */

import type { ProjectState } from '@caotang/store';

import { isKnownCoverageKind } from './model.js';
import { shotFieldOf } from './nodes.js';
import { shotsInBinderOrder } from './ordering.js';
import { readShotMeta } from './shot-meta.js';

export interface UnrecognisedCoverage {
  readonly shotId: string;
  readonly shotTitle: string;
  readonly kind: string;
}

/** Each coverage kind a shot holds that this build does not know, in binder order. */
export function unrecognisedCoverageOf(state: ProjectState): readonly UnrecognisedCoverage[] {
  const found: UnrecognisedCoverage[] = [];
  for (const node of shotsInBinderOrder(state)) {
    const seen = new Set<string>();
    for (const coverage of readShotMeta(shotFieldOf(node)).meta.dialogue ?? []) {
      if (isKnownCoverageKind(coverage.kind) || seen.has(coverage.kind)) continue;
      seen.add(coverage.kind);
      found.push({ shotId: node.id, shotTitle: node.title || node.id, kind: coverage.kind });
    }
  }
  return found;
}
