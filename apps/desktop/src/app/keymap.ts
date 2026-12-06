import { t } from '@lingui/core/macro';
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
 */

export const MODAL_DIALOG_SELECTOR = 'dialog, [role="dialog"]:not([aria-modal="false"]), [role="alertdialog"]:not([aria-modal="false"])';

export type KeyAction =
  | 'new-document'
  | 'rename'
  | 'delete'
  | 'open-in-editor'
  | 'focus-mode'
  | 'focus-filter'
  | 'undo'
  | 'escape'
  | 'move-up'
  | 'move-down'
  | 'move-left'
  | 'move-right'
  | 'reorder-up'
  | 'reorder-down'
  | 'reparent-out'
  | 'reparent-in'
  | 'select-card'
  | 'open-menu'
  | 'agent-send'
  | 'agent-steer'
  | 'agent-stop'
  | 'agent-toggle'
  | 'new-menu'
  | 'palette';

export interface KeyFacts {
  /** `KeyboardEvent.key`, e.g. `'n'`, `'Enter'`, `'F2'`, `'ArrowUp'`. */
  readonly key: string;
  /**
   * `KeyboardEvent.code`, the physical key, e.g. `'KeyZ'`, `'Digit1'`. A chord falls back to it when `key` is a character outside
   * ASCII, so Ctrl+Z is undo on a Russian, Greek, Hebrew or Arabic layout too (ui-modules §2.5). Empty when unknown.
   */
  readonly code: string;
  /** `event.getModifierState('AltGraph')`: the layout's AltGr is down, which Windows also reports as Ctrl+Alt. */
  readonly altGraph: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  /**
   * True while an input method is composing (`isImeEnter`, i18n §7.3). The Enter that confirms a Chinese, Japanese or Korean
   * candidate, and the Escape that cancels one, belong to the input method, so no key is a shortcut then.
   */
  readonly composing?: boolean;
}

/**
 * The IME guard every Enter-handling site asks first (ui-modules §2.5, i18n §7.3). It lives in `ime.ts`; it is re-exported here
 * so a key handler imports the keymap and the guard from one place. It reads the DOM event or a React event (its
 * `nativeEvent`), so `isImeEnter(event)` and `isImeEnter(event.nativeEvent)` agree.
 */
export { isImeEnter, type CompositionFacts } from './ime.js';

/** True when a key event's target is a text field whose own keys the app never takes as shortcuts. */
export function isTextFieldTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLInputElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export interface KeyContext {
  /** True when the focus is in a text field (textarea, input, contenteditable). */
  readonly inTextField: boolean;
  /** True when the focus is on the binder tree, where the tree keys apply. */
  readonly inBinder: boolean;
  /** True when the focus is on a corkboard card, where the Alt+arrow reorder keys apply (ui-modules §3.2). */
  readonly inCorkboard?: boolean;
  /** True when the focus is inside the agent panel, where Escape stops a running turn. */
  readonly inAgent?: boolean;
  /** True when the agent's Intent box has no text, so Escape is not a half-typed message's to lose. */
  readonly agentIntentEmpty?: boolean;
  /** True when the focus is in the agent's Intent box, where Enter sends or queues and Ctrl+Enter steers. */
  readonly inAgentIntent?: boolean;
  /** True when the interface reads right to left, so Left and Right name the previous and the next place, not a screen side (i18n.md §5.5). */
  readonly rtl?: boolean;
  /**
   * The shell the key was typed in (modern-interface.md §8.11). Modern's chords (Ctrl+K, the palette; Ctrl+J, the agent's companion
   * window) resolve only when it is `'modern'`; absent reads as Classic, which gains no chord (D11). Only a component under
   * components/shell/ passes it.
   */
  readonly shell?: 'classic' | 'modern';
}

/** Left and Right swapped, every other key as it is: the arrow that means "next" in a right-to-left interface. */
export function mirrorArrow(key: string): string {
  return key === 'ArrowLeft' ? 'ArrowRight' : key === 'ArrowRight' ? 'ArrowLeft' : key;
}

/** The parts of a DOM or React keyboard event that `keyFacts` reads. */
export interface KeyEventLike {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  getModifierState?(key: string): boolean;
}

/** The facts `resolveKey` reads, taken from a key event. */
export function keyFacts(event: KeyEventLike): KeyFacts {
  return {
    key: event.key,
    code: event.code,
    altGraph: event.getModifierState?.('AltGraph') === true,
    ctrl: event.ctrlKey,
    meta: event.metaKey,
    shift: event.shiftKey,
    alt: event.altKey,
  };
}

/**
 * The key a chord compares, lower-cased when it is one character. `key` wins, so the key labelled Z is undo on QWERTY, QWERTZ
 * and AZERTY alike. Only a character outside ASCII (`'я'`, `'ζ'`, `'ז'`, `'ئ'`) falls back to the physical key, and only a letter or digit key
 * (`KeyZ` reads as `'z'`, `Digit1` as `'1'`); any other code keeps its own key. ASCII punctuation keeps its own key, so a layout that types `;` or `[` on a letter key
 * (Dvorak, AltGr on Hungarian) never borrows that letter's chord.
 */
export function chordKey(key: string, code: string): string {
  if ([...key].length !== 1) return key;
  if (key.charCodeAt(0) < 0x80) return key.toLowerCase();
  const physical = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
  if (physical !== null) return (physical[1] ?? physical[2] ?? '').toLowerCase();
  return key.toLowerCase();
}

/** Ctrl on Windows and Linux, Cmd on macOS — either counts as the command modifier. */
function command(facts: KeyFacts): boolean {
  return facts.ctrl || facts.meta;
}

/**
 * The letter or digit a shortcut outside the map reads from a key event (the screenplay's element menu, the comic page's
 * B and T, the timeline's filter). It is {@link chordKey}, so there is one layout rule for every chord (ui-modules §2.5): a
 * printed ASCII character wins, a character in another script reads through the physical key, and a named key keeps its name.
 */
export function layoutLetter(key: string, code: string): string {
  return chordKey(key, code);
}

/**
 * The action a keystroke asks for, or `null` when it means nothing to the app.
 *
 * Order matters in one place: the chords (which carry the command modifier) are
 * checked first, so Ctrl+Enter is "open" and not a bare Enter.
 */
export function resolveKey(facts: KeyFacts, context: KeyContext): KeyAction | null {
  // A key the input method is composing with is never a shortcut (#188): Enter in the Intent box would send the half-typed line.
  if (facts.composing === true) return null;
  const cmd = command(facts);
  const key = chordKey(facts.key, facts.code);
  // ui-modules §2.5: AltGraph types a character (German AltGr+Q is "@", Hungarian AltGr+F is "["), and Windows reports
  // AltGr as Ctrl+Alt. Such a key is never a shortcut and the app must not cancel it, so it is refused before any chord.
  // Ctrl+Alt without the AltGraph fact keeps its documented meaning (`Ctrl+Alt+F` focuses the filter, below).
  if (facts.altGraph) return null;

  // modern-interface.md §8.11: Modern's own chords come before the text-field rule, so they work while typing; they mean nothing in
  // Classic (D10, D11). Ctrl+K (Cmd+K) opens the palette; Ctrl+J (Cmd+J) toggles the agent's companion window.
  if (context.shell === 'modern' && cmd && !facts.alt && !facts.shift && key === 'k') return 'palette';
  if (context.shell === 'modern' && cmd && !facts.alt && !facts.shift && key === 'j') return 'agent-toggle';
  // Ctrl+Shift+N (Cmd+Shift+N) opens Modern's + New menu (#483), where the browser lets the chord through; Chrome keeps it for a
  // private window, so the palette's New group is the path there.
  if (context.shell === 'modern' && cmd && !facts.alt && facts.shift && key === 'n') return 'new-menu';

  if (cmd && !facts.alt && key === 'n' && !facts.shift) return 'new-document';
  if (cmd && !facts.alt && key === 'z' && !facts.shift) return context.inTextField ? null : 'undo';
  if (cmd && !facts.alt && key === 'f' && facts.shift) return 'focus-mode';
  // binder-filters §5: Ctrl+Alt+F focuses the filter field. Ctrl+Shift+F stays focus mode, which the toolbar and the user
  // guide name, so the filter chord is the one that moves (the decision is recorded in docs/decisions.md).
  if (cmd && facts.alt && !facts.shift && key === 'f') return 'focus-filter';
  // The agent's Intent box (agent-harness §8): Enter sends, or queues while a turn runs, and Ctrl+Enter steers the running turn.
  if (context.inAgentIntent === true && !facts.alt && key === 'Enter') {
    if (cmd) return 'agent-steer';
    if (!facts.shift) return 'agent-send';
  }
  // Ctrl+Enter inside a field is a line break the writer may mean, so it yields.
  if (cmd && !facts.alt && key === 'Enter') return context.inTextField ? null : 'open-in-editor';
  // Escape in the agent panel stops the turn, but only with the Intent box empty: a message half typed is never lost to it.
  if (key === 'Escape') return context.inAgent === true && context.agentIntentEmpty === true ? 'agent-stop' : 'escape';

  // Everything below is a bare key, so it is meaningless while the user is typing.
  if (context.inTextField) return null;
  // ui-modules §2.5 and §3.2: Alt+arrow moves the focused node. Up and Down change its place among its siblings, and Left
  // and Right take it out of its folder or into the folder before it. A corkboard card has one parent, so only the order applies.
  if (facts.alt && !command(facts) && !facts.shift && (context.inBinder || context.inCorkboard === true)) {
    switch (context.rtl === true ? mirrorArrow(key) : key) {
      case 'ArrowUp':
        return 'reorder-up';
      case 'ArrowDown':
        return 'reorder-down';
      case 'ArrowLeft':
        return context.inBinder ? 'reparent-out' : 'reorder-up';
      case 'ArrowRight':
        return context.inBinder ? 'reparent-in' : 'reorder-down';
      default:
        return null;
    }
  }
  if (facts.ctrl || facts.meta || facts.alt) return null;

  // ui-modules §2.5 and §3.2: on a corkboard card, Enter or Space selects it, and Shift+F10 opens its menu. F2 renames and Delete asks
  // for a delete in the binder and on a card alike; the arrow keys (bar Alt) belong to the binder's tree.
  if (context.inCorkboard === true) {
    if (key === 'Enter' || key === ' ') return facts.shift ? null : 'select-card';
    if (key === 'F10' && facts.shift) return 'open-menu';
  }
  if (key === 'F2') return context.inBinder || context.inCorkboard === true ? 'rename' : null;
  if (key === 'Delete') return context.inBinder || context.inCorkboard === true ? 'delete' : null;
  if (!context.inBinder) return null;

  switch (context.rtl === true ? mirrorArrow(key) : key) {
    case 'ArrowUp':
      return 'move-up';
    case 'ArrowDown':
      return 'move-down';
    case 'ArrowLeft':
      return 'move-left';
    case 'ArrowRight':
      return 'move-right';
    default:
      return null;
  }
}

/** True when the keystroke is the app-wide open-in-editor chord, with the text-field rule already applied. */
export function isOpenInEditorChord(facts: KeyFacts, context: KeyContext): boolean {
  return resolveKey(facts, context) === 'open-in-editor';
}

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
  if (chord === undefined) {
    switch (action) {
      case 'select-card':
        return t`Enter or Space`;
      default:
        return t`Arrow keys`;
    }
  }
  const names = shortcutNames();
  const [modifiers, key] = chord;
  const spelled = typeof key === 'string' ? key : 'named' in key ? names[key.named] : printedKeyLabel(key.printed, layout);
  return [...modifiers.map((modifier) => names[modifier]), spelled].join('+');
}

/** The part of `navigator.keyboard` this module reads. Chromium only; every member may be absent or throw. */
export interface KeyboardSource {
  getLayoutMap?: () => Promise<KeyboardLayoutMap>;
  addEventListener?: (type: 'layoutchange', listener: () => void) => void;
  removeEventListener?: (type: 'layoutchange', listener: () => void) => void;
}

/**
 * The current keyboard layout, shaped for `useSyncExternalStore(store.subscribe, store.snapshot)`.
 *
 * Mount-safe: nothing is read until the first subscriber, a read that fails leaves the snapshot `null` (labels keep the
 * Latin letters), a read that resolves after the last unsubscribe is dropped, and the layout is read again on
 * `layoutchange` so a writer switching input language sees the labels follow.
 */
export interface KeyboardLayoutStore {
  snapshot(): KeyboardLayoutMap | null;
  subscribe(listener: () => void): () => void;
}

export function createKeyboardLayoutStore(source: () => KeyboardSource | undefined): KeyboardLayoutStore {
  let layout: KeyboardLayoutMap | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();

  const refresh = (): void => {
    const keyboard = source();
    if (keyboard?.getLayoutMap === undefined) return;
    const requested = generation;
    let pending: Promise<KeyboardLayoutMap>;
    try {
      pending = keyboard.getLayoutMap();
    } catch {
      return;
    }
    pending.then(
      (map) => {
        if (requested !== generation) return;
        layout = map;
        for (const listener of [...listeners]) listener();
      },
      () => undefined,
    );
  };

  return {
    snapshot: () => layout,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        source()?.addEventListener?.('layoutchange', refresh);
        refresh();
      } else if (layout !== null) {
        queueMicrotask(listener);
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size > 0) return;
        generation += 1;
        source()?.removeEventListener?.('layoutchange', refresh);
      };
    },
  };
}

/** The store over the browser's own `navigator.keyboard`; an empty one wherever that does not exist. */
export const keyboardLayoutStore: KeyboardLayoutStore = createKeyboardLayoutStore(() =>
  typeof navigator === 'undefined' ? undefined : (navigator as { keyboard?: KeyboardSource }).keyboard,
);
