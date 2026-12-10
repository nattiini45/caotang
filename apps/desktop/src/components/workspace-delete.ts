/**
 * Where focus goes after the workspace deletes a node (ui-modules §2.2, §3.2). The confirm dialog returns focus to what opened it,
 * and that row or card is the one the delete removes, so the place to go is taken before the delete: the sibling that takes the
 * removed node's place, else its parent, on the surface the request came from.
 */

import type { ProjectState } from '@caotang/store';

import { childrenOf, nodeById } from '../app/binder-model.js';

/** The surface a delete was asked from: the binder's rows, or the corkboard's cards. */
type DeleteSurface = 'binder' | 'corkboard';

/** Where focus goes after a delete: the surface, and the node that takes the removed node's place (null for none). */
export interface DeletePlace {
  readonly surface: DeleteSurface;
  readonly successor: string | null;
}

/** The place for a delete asked now: the surface holding the focus, and the removed node's successor. */
export function deletePlaceOf(state: ProjectState, nodeId: string): DeletePlace {
  const surface: DeleteSurface = document.activeElement?.closest('.corkboard') ? 'corkboard' : 'binder';
  return { surface, successor: successorOf(state, nodeId) };
}

/** The sibling that takes a node's place when it is deleted: the next sibling, else the previous one, else the parent. */
function successorOf(state: ProjectState, nodeId: string): string | null {
  const node = nodeById(state, nodeId);
  if (!node || node.parentId === null) return null;
  const siblings = childrenOf(state, node.parentId);
  const at = siblings.findIndex((sibling) => sibling.id === nodeId);
  return siblings[at + 1]?.id ?? siblings[at - 1]?.id ?? node.parentId;
}

/**
 * Focus the row or card that took the removed node's place. It waits one turn, after the dialog has closed and returned focus to
 * the removed row (the deferred focus `keyboardMove` uses). On the corkboard, a parent that is not a card gives the first card.
 */
export function focusAfterDelete(place: DeletePlace): void {
  setTimeout(() => {
    const root = place.surface === 'binder' ? '.binder-tree' : '.corkboard';
    const item = place.surface === 'binder' ? '[data-node-id]' : 'article.card[data-node-id]';
    const successor = place.successor === null ? null : document.querySelector<HTMLElement>(`${root} [data-node-id="${CSS.escape(place.successor)}"]`);
    (successor ?? document.querySelector<HTMLElement>(`${root} ${item}`))?.focus();
  }, 0);
}

/** Focus an element once the next frame has rendered it. */
export function focusSoon(selector: string): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(selector)?.focus();
  });
}
