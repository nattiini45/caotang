/**
 * The workspace's chord table (../Workspace.tsx, ui-modules §2.5): which key action runs which workspace handler — undo,
 * focus mode, the filter field, a new document and open-in-editor. Workspace's window keydown listener resolves the key
 * through app/keymap.ts and runs the table's entry; the chords' handlers stay in Workspace.
 */
import type { KeyAction } from '../../app/keymap.js';

export interface WindowChordDeps {
  readonly undo: () => void;
  readonly toggleFocus: () => void;
  /** Shows the binder rail and asks the effect in Workspace to focus the filter field once it has rendered. */
  readonly focusFilter: () => void;
  readonly newDocument: () => void;
  readonly openInEditor: () => void;
}

/** The app-wide chords the writing workspace answers, by the key action they run. */
export function workspaceChords(deps: WindowChordDeps): Partial<Record<KeyAction, () => void>> {
  return {
    undo: deps.undo,
    'focus-mode': deps.toggleFocus,
    // The filter field lives in the binder rail, which focus mode hides and the other rails replace. The chord shows the
    // binder rail, and the effect in Workspace focuses the field once that rail has rendered.
    'focus-filter': deps.focusFilter,
    'new-document': deps.newDocument,
    'open-in-editor': deps.openInEditor,
  };
}
