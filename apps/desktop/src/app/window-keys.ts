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
  return CTRL_ALT_CHORDS.get(chordKey(facts.key, facts.code)) ?? null;
}

/** The Ctrl+Alt chords, by the key {@link chordKey} reads. */
const CTRL_ALT_CHORDS = new Map<string, WindowKeyAction>([
  ['1', 'preset-side-by-side'],
  ['2', 'preset-three-columns'],
  ['3', 'preset-grid'],
  ['4', 'preset-write-agent'],
  ['PageDown', 'tab-next'],
  ['PageUp', 'tab-previous'],
  ['n', 'tab-detach'],
  ['ArrowLeft', 'window-snap-left'],
  ['ArrowRight', 'window-snap-right'],
  ['ArrowUp', 'window-maximise'],
  ['ArrowDown', 'window-restore'],
  ['m', 'window-minimise'],
  ['w', 'window-close'],
  [' ', 'window-menu'],
]);
