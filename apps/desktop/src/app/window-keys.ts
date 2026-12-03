/**
 * The windowed desktop's chords (window-manager.md §6.1), beside the app's keymap (keymap.ts) and read through its {@link chordKey}, in a
 * module of their own so they load with the `window-manager` chunk and not with the app.
 */

import { chordKey, type KeyFacts } from './keymap.js';

/** The windowed desktop's chords (window-manager.md §6.1), which mean something only while Modern's Windows switch is on. */
export type WindowKeyAction =
  | 'window-next'
  | 'window-previous'
  | 'window-snap-left'
  | 'window-snap-right'
  | 'window-maximise'
  | 'window-restore'
  | 'window-minimise'
  | 'window-close'
  | 'window-menu'
  | 'tab-next'
  | 'tab-previous'
  | 'tab-detach'
  | 'preset-side-by-side'
  | 'preset-three-columns'
  | 'preset-grid'
  | 'preset-write-agent';

/**
 * The window action a keystroke asks for, or `null`. Browser-safe chords only: Ctrl+W, Ctrl+Tab and Alt+Tab stay the browser's and the
 * system's. Like keymap.ts's `resolveKey`, AltGraph is never a chord, so Ctrl+Alt on a layout that types with AltGr is left alone. Snap keys
 * name the physical side; the desktop turns them into logical zones for the page's direction.
 */
export function resolveWindowKey(facts: KeyFacts): WindowKeyAction | null {
  if (facts.composing === true || facts.altGraph || facts.meta) return null;
  if (facts.ctrl && !facts.alt && (facts.code === 'Backquote' || facts.key === '`')) return facts.shift ? 'window-previous' : 'window-next';
  if (!facts.ctrl || !facts.alt || facts.shift) return null;
  switch (chordKey(facts.key, facts.code)) {
    case '1':
      return 'preset-side-by-side';
    case '2':
      return 'preset-three-columns';
    case '3':
      return 'preset-grid';
    case '4':
      return 'preset-write-agent';
    case 'PageDown':
      return 'tab-next';
    case 'PageUp':
      return 'tab-previous';
    case 'n':
      return 'tab-detach';
    case 'ArrowLeft':
      return 'window-snap-left';
    case 'ArrowRight':
      return 'window-snap-right';
    case 'ArrowUp':
      return 'window-maximise';
    case 'ArrowDown':
      return 'window-restore';
    case 'm':
      return 'window-minimise';
    case 'w':
      return 'window-close';
    case ' ':
      return 'window-menu';
    default:
      return null;
  }
}
