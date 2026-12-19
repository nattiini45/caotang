/**
 * The shortcut labels a control shows, in the interface language's own key names (i18n.md §7.2): the key names, the printed
 * key a layout labels and the chord table. Part of the keyboard map (keymap.ts); key resolution is in resolve.ts and the
 * layout store in layout.ts.
 */
import { t } from '@lingui/core/macro';
import type { KeyAction } from './resolve.js';

/** Names of the keys a shortcut label spells out, in the interface language (i18n.md §7.2). */
export interface ShortcutNames {
  readonly ctrl: string;
  readonly shift: string;
  readonly alt: string;
  readonly enter: string;
  readonly escape: string;
  readonly delete: string;
  readonly up: string;
  readonly down: string;
  readonly left: string;
  readonly right: string;
}

/**
 * The key names in the active catalogue. German Windows keyboards print "Strg", "Umschalt", "Eingabe" and "Entf" on
 * these caps, so a label that said "Ctrl+Enter" would name a key the writer cannot find. The context keeps "Delete" the
 * key apart from "Delete" the command, which a translation words differently.
 */
export function shortcutNames(): ShortcutNames {
  return {
    ctrl: t({ message: 'Ctrl', context: 'keyboard key' }),
    shift: t({ message: 'Shift', context: 'keyboard key' }),
    alt: t({ message: 'Alt', context: 'keyboard key' }),
    enter: t({ message: 'Enter', context: 'keyboard key' }),
    escape: t({ message: 'Esc', context: 'keyboard key' }),
    delete: t({ message: 'Delete', context: 'keyboard key' }),
    up: t({ message: 'Up', context: 'keyboard key' }),
    down: t({ message: 'Down', context: 'keyboard key' }),
    left: t({ message: 'Left', context: 'keyboard key' }),
    right: t({ message: 'Right', context: 'keyboard key' }),
  };
}

/**
 * What `navigator.keyboard.getLayoutMap()` resolves to: the character each physical key prints with no modifier held,
 * keyed by `KeyboardEvent.code`. Chromium's `KeyboardLayoutMap` is a read-only map; only these two members are read.
 */
export interface KeyboardLayoutMap {
  get(code: string): string | undefined;
  values(): Iterable<string>;
}

/**
 * The letter or digit a label names, as the cap in front of the writer prints it.
 *
 * This follows `layoutLetter` rather than guessing: a Latin letter that some key prints is that letter (AZERTY's Z, on the
 * physical `KeyW`, labels "Z"). When no key prints it, the shortcut is on the physical key the map falls back to, so the
 * label is what that key prints: on a Russian layout `Ctrl+Z` is the key printing "Я". With no layout map (Firefox,
 * Safari, an insecure origin, a rejected call) the letter itself is the label, which is correct for every Latin layout.
 */
export function printedKeyLabel(key: string, layout?: KeyboardLayoutMap | null): string {
  const upper = key.toUpperCase();
  if (layout === undefined || layout === null || !/^[A-Za-z0-9]$/.test(key)) return upper;
  const lower = key.toLowerCase();
  for (const printed of layout.values()) {
    if (printed.toLowerCase() === lower) return upper;
  }
  const printed = layout.get(/^[0-9]$/.test(key) ? `Digit${key}` : `Key${upper}`);
  if (printed === undefined || [...printed].length !== 1 || /^[A-Za-z0-9]$/.test(printed) || printed.trim() === '') return upper;
  const cased = printed.toUpperCase();
  return [...cased].length === 1 ? cased : printed;
}

type Modifier = 'ctrl' | 'shift' | 'alt';
type NamedKey = Exclude<keyof ShortcutNames, Modifier>;
type Chord = readonly [modifiers: readonly Modifier[], key: { readonly named: NamedKey } | { readonly printed: string } | string];

const CHORDS: Partial<Record<KeyAction, Chord>> = {
  'new-document': [['ctrl'], { printed: 'n' }],
  rename: [[], 'F2'],
  delete: [[], { named: 'delete' }],
  'open-in-editor': [['ctrl'], { named: 'enter' }],
  'focus-mode': [['ctrl', 'shift'], { printed: 'f' }],
  'focus-filter': [['ctrl', 'alt'], { printed: 'f' }],
  'reorder-up': [['alt'], { named: 'up' }],
  'reorder-down': [['alt'], { named: 'down' }],
  'reparent-out': [['alt'], { named: 'left' }],
  'reparent-in': [['alt'], { named: 'right' }],
  'open-menu': [['shift'], 'F10'],
  'agent-send': [[], { named: 'enter' }],
  'agent-steer': [['ctrl'], { named: 'enter' }],
  'agent-stop': [[], { named: 'escape' }],
  'agent-toggle': [['ctrl'], { printed: 'j' }],
  undo: [['ctrl'], { printed: 'z' }],
  palette: [['ctrl'], { printed: 'k' }],
  'new-menu': [['ctrl', 'shift'], { printed: 'n' }],
  escape: [[], { named: 'escape' }],
};

/**
 * The shortcut labels a control shows, in the interface language's own key names. `layout` is the optional printed-key
 * source (see {@link keyboardLayoutStore}); without it the label is the Latin letter, exactly as before.
 */
export function shortcutLabel(action: KeyAction, layout?: KeyboardLayoutMap | null): string {
  const chord = CHORDS[action];
  if (chord === undefined) return action === 'select-card' ? t`Enter or Space` : t`Arrow keys`;
  const names = shortcutNames();
  const [modifiers, key] = chord;
  const spelled = typeof key === 'string' ? key : 'named' in key ? names[key.named] : printedKeyLabel(key.printed, layout);
  return [...modifiers.map((modifier) => names[modifier]), spelled].join('+');
}
