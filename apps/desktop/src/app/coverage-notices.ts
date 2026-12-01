/* lingui-set comment="Project-open coverage notices. Interpolated values: shot is a shot title; kind is a stored coverage kind." */

import { t } from '@lingui/core/macro';
import { isolate } from '@caotang/i18n';
import type { ProjectState } from '@caotang/store';

/** The notices a shot's coverage carries into an open. The storyboard owns the codec, and it is loaded only when shots exist. */
export async function coverageNoticesOf(state: ProjectState): Promise<string[]> {
  if (!state.manifest.tree.some((node) => node.type === 'shot')) return [];
  const { unrecognisedCoverageOf } = await import('@caotang/storyboard/coverage-notices');
  return unrecognisedCoverageOf(state).map(
    (coverage) =>
      t`A script coverage entry in “${{ shot: isolate(coverage.shotTitle) }}” uses the unrecognised kind “${{ kind: isolate(coverage.kind) }}”. It was kept.`,
  );
}
