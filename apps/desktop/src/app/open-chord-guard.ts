import { MODAL_DIALOG_SELECTOR, isImeEnter, isOpenInEditorChord, isTextFieldTarget, keyFacts } from './keymap.js';

/**
 * Guards the Ctrl+Enter open chord after focus moves into the editor. Holding the chord makes the
 * browser repeat Enter; without this guard those repeats reach the editor as text keystrokes.
 */

const enter = (event: KeyboardEvent): boolean => event.key === 'Enter' && !isImeEnter(event);

const openChord = (event: KeyboardEvent): boolean =>
  isOpenInEditorChord({ ...keyFacts(event), composing: isImeEnter(event) }, { inTextField: false, inBinder: false });

/** Installs the open-chord repeat guard once for the app. Returns its release, which tests and hot reloads use. */
export function installOpenChordGuard(): () => void {
  let held = false;
  const swallow = (event: KeyboardEvent): void => {
    event.preventDefault();
    event.stopPropagation();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (held && enter(event)) {
      swallow(event);
      return;
    }
    if (!openChord(event) || isTextFieldTarget(event.target)) return;
    if (event.target instanceof Element && event.target.closest(MODAL_DIALOG_SELECTOR) !== null) return;
    held = true;
  };
  const onKeyUp = (event: KeyboardEvent): void => {
    if (enter(event)) held = false;
  };
  const onBlur = (): void => {
    held = false;
  };
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);
  return () => {
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', onBlur);
  };
}
