import { isImeEnter } from './ime.js';

/**
 * Guards the Ctrl+Enter open chord after focus moves into the editor. Holding the chord makes the
 * browser repeat Enter; without this guard those repeats reach the editor as hard-break keystrokes.
 */

const enter = (event: KeyboardEvent): boolean => event.key === 'Enter' && !isImeEnter(event);

const chord = (event: KeyboardEvent): boolean =>
  enter(event) && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;

const inText = (target: EventTarget | null): boolean =>
  target instanceof HTMLTextAreaElement ||
  target instanceof HTMLInputElement ||
  (target instanceof HTMLElement && target.isContentEditable);

/** Installs the open-chord repeat guard once for the app. */
export function installOpenChordGuard(): void {
  let held = false;
  window.addEventListener(
    'keydown',
    (event) => {
      if (!chord(event)) return;
      if (held) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!inText(event.target)) held = true;
    },
    true,
  );
  window.addEventListener(
    'keyup',
    (event) => {
      if (enter(event) || event.key === 'Control' || event.key === 'Meta') held = false;
    },
    true,
  );
  window.addEventListener('blur', () => {
    held = false;
  });
}
