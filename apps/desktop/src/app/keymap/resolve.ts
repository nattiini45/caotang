/**
 * How a keystroke becomes an action (ui-modules §2.5): the facts a key event carries, the key a chord compares on every
 * layout, the text-field guard, and the map from key facts to a `KeyAction`. Part of the keyboard map (keymap.ts); the
 * shortcut labels live in labels.ts and the layout store in layout.ts.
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
export const layoutLetter: (key: string, code: string) => string = chordKey;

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
  const arrow = context.rtl === true ? mirrorArrow(key) : key;
  if (facts.alt && !command(facts) && !facts.shift && (context.inBinder || context.inCorkboard === true)) {
    return ALT_ARROWS.get(arrow)?.[context.inBinder ? 0 : 1] ?? null;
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
  return TREE_ARROWS.get(arrow) ?? null;
}

/**
 * ui-modules §2.5 and §3.2: Alt+arrow moves the focused node, on a binder node and on a corkboard card. Up and Down change its place
 * among its siblings, and Left and Right take it out of its folder or into the folder before it. A card has one parent, so only the
 * order applies.
 */
const ALT_ARROWS = new Map<string, readonly [binder: KeyAction, card: KeyAction]>([
  ['ArrowUp', ['reorder-up', 'reorder-up']],
  ['ArrowDown', ['reorder-down', 'reorder-down']],
  ['ArrowLeft', ['reparent-out', 'reorder-up']],
  ['ArrowRight', ['reparent-in', 'reorder-down']],
]);

/** The bare arrows walk the binder's tree. */
const TREE_ARROWS = new Map<string, KeyAction>([
  ['ArrowUp', 'move-up'],
  ['ArrowDown', 'move-down'],
  ['ArrowLeft', 'move-left'],
  ['ArrowRight', 'move-right'],
]);

/** True when the keystroke is the app-wide open-in-editor chord, with the text-field rule already applied. */
export function isOpenInEditorChord(facts: KeyFacts, context: KeyContext): boolean {
  return resolveKey(facts, context) === 'open-in-editor';
}
