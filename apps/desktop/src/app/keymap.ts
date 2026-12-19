/**
/**
 * The keyboard map — ui-modules §2.5, plus the two app-wide chords the shell needs.
 *
 * Pure on purpose: the React layer translates a DOM `KeyboardEvent` into the
 * facts this function reads, and the table itself can be tested without a browser.
 *
 * The rule that matters most: **a key typed into a text field is never a shortcut**.
 * Ctrl+Z inside the editor is the editor's own undo (editor-engine §7's lane 1), so
 * the app-wide undo chord yields to any field, and so do the bare keys (F2, Delete,
 * arrows) that would otherwise eat a keystroke a writer meant as text.
 *
 * The same rule covers an input method's candidate window (ui-modules §2.5): the Enter that commits a candidate is the
 * writer's text, not an app action, so a composing Enter resolves to nothing at all.
 *
 * The parts live in `keymap/`: `resolve` (key facts, chord matching and the action map), `labels` (the shortcut names and
 * labels) and `layout` (the keyboard layout store). This module re-exports them as one keyboard map.
 */

/**
 * The IME guard every Enter-handling site asks first (ui-modules §2.5, i18n §7.3). It lives in `ime.ts`; it is re-exported here
 * so a key handler imports the keymap and the guard from one place. It reads the DOM event or a React event (its
 * `nativeEvent`), so `isImeEnter(event)` and `isImeEnter(event.nativeEvent)` agree.
 */
export { isImeEnter, type CompositionFacts } from './ime.js';

export { MODAL_DIALOG_SELECTOR, isTextFieldTarget, mirrorArrow, keyFacts, chordKey, layoutLetter, resolveKey, isOpenInEditorChord } from './keymap/resolve.js';
export type { KeyAction, KeyFacts, KeyContext, KeyEventLike } from './keymap/resolve.js';
export { printedKeyLabel, shortcutLabel, shortcutNames } from './keymap/labels.js';
export type { KeyboardLayoutMap, ShortcutNames } from './keymap/labels.js';
export { createKeyboardLayoutStore, keyboardLayoutStore } from './keymap/layout.js';
export type { KeyboardLayoutStore, KeyboardSource } from './keymap/layout.js';
