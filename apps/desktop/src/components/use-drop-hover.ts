/**
 * The drag state the binder and the corkboard share: the node being dragged, and the target the pointer is over with the zone it
 * would land in. A `dragover` fires many times a second, so a hover equal to the last one keeps the old object and renders nothing.
 */

import { useState, type DragEvent } from 'react';

export interface DragMove<H> {
  /** The node being dragged, or `null`. */
  readonly dragging: string | null;
  /** The target the last `dragover` chose, or `null`. */
  readonly hover: H | null;
  readonly start: (nodeId: string) => void;
  /** Takes a new hover, unless it equals the current one field by field. */
  readonly offer: (next: H) => void;
  /** Ends the drag: nothing dragged, nothing hovered. */
  readonly end: () => void;
  /** Clears the hover when the pointer leaves the element for one outside it. */
  readonly leave: (event: DragEvent<HTMLElement>) => void;
}

export function useDropHover<H extends object>(): DragMove<H> {
  const [dragging, setDragging] = useState<string | null>(null);
  const [hover, setHover] = useState<H | null>(null);
  return {
    dragging,
    hover,
    start: setDragging,
    offer: (next) => setHover((previous) => (previous !== null && sameFields(previous, next) ? previous : next)),
    end: () => {
      setDragging(null);
      setHover(null);
    },
    leave: (event) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setHover(null);
    },
  };
}

function sameFields<H extends object>(a: H, b: H): boolean {
  const keys = Object.keys(b) as (keyof H)[];
  return keys.length === Object.keys(a).length && keys.every((key) => a[key] === b[key]);
}
