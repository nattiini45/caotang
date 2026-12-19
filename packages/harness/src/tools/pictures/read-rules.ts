/**
 * How the read rules reach the picture tools (agent-harness §4): the project as a tool may read it, with the
 * withheld nodes and the placements pinned to them dropped (`pictureView`), and the pictures only withheld
 * parts hold (`withheldPictures`), so no caption, alt text or transcription of a hidden part reaches an answer.
 */

import { picturesUsesSnapshot } from '@caotang/bus';
import { withheldState } from '@caotang/context';
import { collectUses, type ReadAssetLink } from '@caotang/pictures';
import type { ProjectState } from '@caotang/store';

export const NO_HIDDEN: ReadonlySet<string> = new Set<string>();

/**
 * The project as a tool may read it under the read rules: the withheld nodes, their documents and codex entries left out
 * (`withheldState`), and the placements pinned to a withheld node with them, so no title, id or quote of one reaches the answer.
 */
export function pictureView(state: ProjectState, hidden: ReadonlySet<string>): ProjectState {
  if (hidden.size === 0) return state;
  const view = withheldState(state, hidden);
  const links = state.manifest.assetLinks;
  if (links === undefined) return view;
  const visible = (links as readonly ReadAssetLink[]).filter((link) => {
    const nodeId = (link.target as { nodeId?: string }).nodeId;
    return nodeId === undefined || !hidden.has(nodeId);
  });
  return { ...view, manifest: { ...view.manifest, assetLinks: visible as typeof links } };
}

/**
 * The pictures a read rule withholds: those that are placed or used somewhere, and only in withheld parts of the project. Their
 * caption, alt text and transcription describe what the writer keeps from the agent, so they are left out like the nodes.
 */
export function withheldPictures(state: ProjectState, view: ProjectState): ReadonlySet<string> {
  if (view === state) return NO_HIDDEN;
  const all = collectUses(picturesUsesSnapshot(state));
  const seen = collectUses(picturesUsesSnapshot(view));
  const held = new Set<string>();
  for (const [assetId, uses] of all) if (uses.length > 0 && (seen.get(assetId) ?? []).length === 0) held.add(assetId);
  return held;
}
