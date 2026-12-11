/**
 * Reads the storyboard the pack works over: shot numbers, storyboard order, the folder
 * chain of a shot, and the per-vendor upsert of a shot's `vendorRefs`.
 *
 * Everything here is a pure function of the snapshot. Shot numbers and order come from
 * the binder tree, never from a stored counter (storyboard.md §2.2: `shotNumber` is
 * derived, so a reorder renumbers for free).
 */

import { binderOrder, childrenOf, focusScope } from '@caotang/codex';
import type { TreeNode } from '@caotang/store';

import { PromptPackError } from './errors.js';
import type { FolderLink, ShotNode, StoryboardSnapshot, VideoShotRef } from './model.js';

/**
 * Each shot's 1-based number among the shots that share its parent folder. A shot
 * that is not in the snapshot's list has no number.
 */
export function shotNumbers(storyboard: StoryboardSnapshot): Map<string, number> {
  const shotIds = new Set(storyboard.shots.map((shot) => shot.id));
  const numbers = new Map<string, number>();
  for (const siblings of childrenOf(storyboard.tree).values()) {
    let count = 0;
    for (const node of siblings) {
      if (shotIds.has(node.id)) numbers.set(node.id, ++count);
    }
  }
  return numbers;
}

/**
 * The storyboard order of every shot: the binder's depth-first walk, counting only shots.
 * It is the order the story-so-far layer reads prior shots in (video-prompt-pack.md §7).
 */
export function storyboardRank(storyboard: StoryboardSnapshot): Map<string, number> {
  const shotIds = new Set(storyboard.shots.map((shot) => shot.id));
  return new Map(binderOrder(storyboard.tree).filter((node) => shotIds.has(node.id)).map((node, rank) => [node.id, rank]));
}

/**
 * The folders above a shot, nearest first, without the project root. The root's title
 * and synopsis describe the project, not the place the shot is in, so it is left out.
 */
export function folderChain(shotId: string, tree: readonly TreeNode[]): FolderLink[] {
  const nodes = new Map(tree.map((node) => [node.id, node]));
  return focusScope(tree, shotId)
    .slice(1)
    .flatMap((id) => {
      const node = nodes.get(id);
      return node === undefined || node.type === 'root' ? [] : [{ id: node.id, title: node.title, synopsis: node.synopsis }];
    });
}

export function shotById(storyboard: StoryboardSnapshot, shotId: string): ShotNode | undefined {
  return storyboard.shots.find((shot) => shot.id === shotId);
}

/** The shot's prompt record for one vendor, when it has one (storyboard.md §2.2 `vendorRefs`). */
export function vendorRefOf(shot: ShotNode, vendor: string): VideoShotRef | undefined {
  return shot.vendorRefs?.find((ref) => ref.vendor === vendor);
}

/** Refuses, never skips, an id that names no storyboard shot. */
export function requireShotIds(storyboard: StoryboardSnapshot, shotIds: readonly string[]): void {
  const known = new Set(storyboard.shots.map((shot) => shot.id));
  const unknown = shotIds.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new PromptPackError('unknown-shot', `No storyboard shot has the id ${unknown.join(', ')}. Name shots by the ids in their storyboard folder.`);
  }
}

/** A copy of the shots in storyboard order. */
export function inStoryboardOrder(storyboard: StoryboardSnapshot, shots: readonly ShotNode[]): ShotNode[] {
  const rank = storyboardRank(storyboard);
  return [...shots].sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
}

/**
 * The shot's `vendorRefs` after one vendor's record is set. A record for the vendor is
 * replaced where it stands, and a new vendor's record is appended. The input is not mutated.
 */
export function withVendorRef(refs: readonly VideoShotRef[] | undefined, ref: VideoShotRef): VideoShotRef[] {
  const current = refs ?? [];
  if (current.some((existing) => existing.vendor === ref.vendor)) {
    return current.map((existing) => (existing.vendor === ref.vendor ? ref : existing));
  }
  return [...current, ref];
}
