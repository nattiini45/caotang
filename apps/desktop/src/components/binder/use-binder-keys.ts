/**
 * The binder's keyboard navigation (../Binder.tsx, ui-modules §2.5): arrow keys move between rows, left and right expand,
 * collapse and step in or out, and the rename, delete and reorder keys act on the focused row. A rename field owns its own
 * keys, chords belong to the shell, and Escape is left to the panel around the tree. The key table is app/keymap.ts.
 */
import type { KeyboardEvent } from 'react';
import { childrenOf, isMovable, nodeById, type BinderRow, type KeyboardStep } from '../../app/binder-model.js';
import { keyFacts, resolveKey } from '../../app/keymap.js';
import { isImeEnter } from '../../app/ime.js';
import { uiIsRtl } from '../../i18n/direction.js';
import type { ProjectSession } from '../../app/session.js';
import { setExpanded } from '../actions.js';

/** The tree's reorder keys, as the step each one moves the row by. */
const REORDER_STEPS: Partial<Record<string, KeyboardStep>> = {
  'reorder-up': 'up',
  'reorder-down': 'down',
  'reparent-out': 'out',
  'reparent-in': 'in',
};

export function useBinderKeys({ rows, selected, session, focusRow, onRename, onAskDelete, keyboardMove }: {
  readonly rows: readonly BinderRow[];
  readonly selected: string | null;
  readonly session: ProjectSession;
  readonly focusRow: (nodeId: string) => void;
  readonly onRename: (nodeId: string | null) => void;
  readonly onAskDelete: (nodeId: string) => void;
  readonly keyboardMove: (nodeId: string, step: KeyboardStep) => void;
}): (event: KeyboardEvent<HTMLDivElement>) => void {
  return (event) => {
    if (event.target instanceof HTMLInputElement) return; // a rename field owns its keys
    if (event.ctrlKey || event.metaKey) return;
    const action = resolveKey(
      { ...keyFacts(event), ctrl: false, meta: false, composing: isImeEnter(event) },
      { inTextField: false, inBinder: true, rtl: uiIsRtl() },
    );
    // Escape means nothing to the tree itself: it is left to the panel around it (the narrow drawer, Modern's sidebar), which closes.
    if (action === null || action === 'escape') return;
    const state = session.state;
    const index = rows.findIndex((row) => row.node.id === selected);
    const current = index === -1 ? undefined : rows[index];
    event.preventDefault();

    const focusOn = (nodeId: string): void => {
      session.dispatch('view.setSelection', { nodeIds: [nodeId] });
      focusRow(nodeId);
    };
    const step = (delta: number): void => {
      const next = index === -1 ? rows[0] : rows[index + delta];
      if (next) focusOn(next.node.id);
    };
    const movable = current !== undefined && isMovable(current.node);
    const reorder = REORDER_STEPS[action];
    const keys: Partial<Record<string, () => void>> = {
      'move-down': () => step(1),
      'move-up': () => step(-1),
      'move-left': () => {
        if (!current) return;
        if (current.kind === 'node' && current.container && current.expanded) {
          setExpanded(session, current.node.id, false);
          return;
        }
        const parent = current.node.parentId === null ? undefined : nodeById(state, current.node.parentId);
        if (parent && parent.type !== 'root') focusOn(parent.id);
      },
      'move-right': () => {
        if (!current || current.kind !== 'node' || !current.container) return;
        if (!current.expanded) {
          setExpanded(session, current.node.id, true);
          return;
        }
        const first = childrenOf(state, current.node.id)[0];
        if (first) focusOn(first.id);
      },
      rename: () => {
        if (movable) onRename(current.node.id);
      },
      delete: () => {
        if (movable) onAskDelete(current.node.id);
      },
    };
    if (reorder === undefined) keys[action]?.();
    else if (current) keyboardMove(current.node.id, reorder);
  };
}
