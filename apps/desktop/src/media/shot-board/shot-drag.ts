/**
 * What a drag on the shot board carries and tells apart (storyboard.md §3.1, §6): a card move carries its own
 * dataTransfer type, so it is told apart from a picture or a file dropped from the desktop, which carries `Files`.
 */

import type { DragEvent } from 'react';

/** The dataTransfer type a card drag carries, so a card move is told apart from a picture dropped from the desktop. */
export const SHOT_DRAG_TYPE = 'application/x-caotang-shot';

/** Whether a drag carries a card move, as opposed to a file dropped from the desktop. */
export function isShotDrag(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes(SHOT_DRAG_TYPE);
}

/** Whether a drag carries files, which a card takes as its picture. */
export function isFileDrag(event: DragEvent<HTMLElement>): boolean {
  return Array.from(event.dataTransfer.types).includes('Files');
}
