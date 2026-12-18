/**
 * The slash menu: typing `/` at the start of a line, or after a space, offers to insert a picture.
 *
 * It opens only from text the writer typed, and never while an input method is composing: a composition's text is not final until it
 * ends, and a `/` typed for another script must not open a menu over it. It is re-read when the composition ends. The menu is a
 * listbox the keyboard drives (Arrow keys, Enter or Tab to choose, Escape to dismiss) and the pointer can too.
 *
 * Choosing a picture opens the file chooser; the slash and the text typed after it are replaced by the picture in the same
 * transaction, so one undo removes the picture and leaves what the writer typed. A cancelled chooser changes nothing.
 */
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { EditorLabels } from './labels.js';
import type { PictureController } from './pictures.js';

interface Slash {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

/** What a typed query is matched against, and what choosing it does. A second item needs no new keys. */
interface SlashItem {
  readonly id: string;
  readonly keywords: readonly string[];
  readonly title: (labels: EditorLabels) => string;
  readonly hint: (labels: EditorLabels) => string;
  readonly run: (controller: PictureController, view: EditorView, slash: Slash) => void;
}

const ITEMS: readonly SlashItem[] = [
  {
    id: 'picture',
    keywords: ['picture', 'image', 'photo'],
    title: (labels) => labels.insertPicture,
    hint: (labels) => labels.slashPictureHint,
    // The place is tracked: the text after the slash can change while the chooser is open and the files are stored.
    run: (controller, view, slash) => void controller.choose(view, controller.track(view, slash.from, slash.to)),
  },
];

/** The menu's state. A slash the writer dismissed (or chose from) stays dismissed until it is a different slash. */
type SlashState =
  | { readonly kind: 'closed'; readonly dismissedAt: number | null }
  | { readonly kind: 'open'; readonly dismissedAt: number | null; readonly slash: Slash; readonly active: number };

type SlashEvent =
  /** The slash before the caret after a view update (`null` when there is none), how many items match it, and whether it was typed. */
  | { readonly type: 'found'; readonly slash: Slash | null; readonly count: number; readonly typed: boolean }
  | { readonly type: 'move'; readonly by: 1 | -1; readonly count: number }
  /** Escape, or a choice. */
  | { readonly type: 'dismiss' }
  /** The document lost focus. */
  | { readonly type: 'close' };

const step = (state: SlashState, event: SlashEvent): SlashState => {
  switch (event.type) {
    case 'found': {
      if (event.slash === null || event.count === 0) return { kind: 'closed', dismissedAt: null };
      if (state.dismissedAt === event.slash.from) return state;
      // A menu that is not open opens from typing, not from the caret arriving beside a slash that was already there.
      if (state.kind === 'closed') return event.typed ? { ...state, kind: 'open', slash: event.slash, active: 0 } : state;
      const active = state.slash.query === event.slash.query ? Math.min(state.active, event.count - 1) : 0;
      return { ...state, slash: event.slash, active };
    }
    case 'move':
      return state.kind === 'open' ? { ...state, active: (state.active + (event.by === 1 ? 1 : event.count - 1)) % event.count } : state;
    case 'dismiss':
      return state.kind === 'open' ? { kind: 'closed', dismissedAt: state.slash.from } : state;
    case 'close':
      return state.kind === 'open' ? { kind: 'closed', dismissedAt: state.dismissedAt } : state;
  }
};

/** The slash and query before the caret, or `null`. */
const slashBefore = (state: EditorState): Slash | null => {
  const { selection } = state;
  if (!selection.empty) return null;
  const $pos = selection.$from;
  if (!$pos.parent.isTextblock || $pos.parent.type.spec.code === true) return null;
  const before = $pos.parent.textBetween(0, $pos.parentOffset, undefined, '￼');
  const match = /(^|\s)\/([^\s/]{0,24})$/.exec(before);
  if (match === null) return null;
  const query = match[2] ?? '';
  return { from: $pos.pos - query.length - 1, to: $pos.pos, query };
};

const matching = (query: string): SlashItem[] => {
  const needle = query.toLowerCase();
  return ITEMS.filter((item) => needle === '' || item.keywords.some((word) => word.startsWith(needle)));
};

const isInputMethodKey = (event: KeyboardEvent): boolean => event.isComposing || event.keyCode === 229;

const MOVES = new Map<string, 1 | -1>([
  ['ArrowDown', 1],
  ['ArrowUp', -1],
]);

export const slashMenu = (controller: PictureController, labels: EditorLabels): Plugin => {
  let state: SlashState = { kind: 'closed', dismissedAt: null };
  let menu: HTMLElement | null = null;
  let counter = 0;

  const render = (view: EditorView, open: Extract<SlashState, { kind: 'open' }>): void => {
    const doc = view.dom.ownerDocument;
    if (menu === null) {
      menu = doc.createElement('div');
      menu.className = 'caotang-slash-menu';
      menu.setAttribute('role', 'listbox');
      menu.id = `caotang-slash-${(counter += 1)}`;
      // The menu is not a place the caret goes, so a press on it must not take focus from the document.
      menu.addEventListener('mousedown', (event) => event.preventDefault());
      doc.body.append(menu);
    }
    const items = matching(open.slash.query);
    const id = menu.id;
    menu.setAttribute('aria-label', labels.slashMenu);
    menu.replaceChildren(
      ...items.map((item, index) => {
        const span = (className: string, text: string): HTMLElement => {
          const el = doc.createElement('span');
          el.className = className;
          el.textContent = text;
          return el;
        };
        const row = doc.createElement('div');
        row.className = 'caotang-slash-item';
        row.id = `${id}-${item.id}`;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', index === open.active ? 'true' : 'false');
        row.append(span('caotang-slash-title', item.title(labels)), span('caotang-slash-hint', item.hint(labels)));
        row.addEventListener('click', () => choose(view, item));
        return row;
      }),
    );
    view.dom.setAttribute('aria-controls', id);
    view.dom.setAttribute('aria-activedescendant', `${id}-${items[open.active]!.id}`);
    const caret = view.coordsAtPos(open.slash.from);
    menu.style.position = 'fixed';
    menu.style.left = `${caret.left}px`;
    menu.style.top = `${caret.bottom + 4}px`;
  };

  /** Steps the state, and brings the DOM into line with it. */
  const send = (view: EditorView, event: SlashEvent): void => {
    const next = step(state, event);
    if (next === state) return;
    state = next;
    if (next.kind === 'open') {
      render(view, next);
      return;
    }
    menu?.remove();
    menu = null;
    view.dom.removeAttribute('aria-activedescendant');
    view.dom.removeAttribute('aria-controls');
  };

  const choose = (view: EditorView, item: SlashItem): void => {
    if (state.kind !== 'open') return;
    const slash = state.slash;
    send(view, { type: 'dismiss' });
    item.run(controller, view, slash);
  };

  const refresh = (view: EditorView, typed: boolean): void => {
    if (view.composing || view.isDestroyed) return;
    const slash = slashBefore(view.state);
    send(view, { type: 'found', slash, count: slash === null ? 0 : matching(slash.query).length, typed });
  };

  return new Plugin({
    key: new PluginKey('caotangSlashMenu'),
    view: () => ({
      update(view, previous) {
        refresh(view, !previous.doc.eq(view.state.doc));
      },
      destroy() {
        menu?.remove();
        menu = null;
      },
    }),
    props: {
      handleKeyDown(view, event) {
        if (state.kind !== 'open' || isInputMethodKey(event)) return false;
        const items = matching(state.slash.query);
        const by = MOVES.get(event.key);
        if (by !== undefined) {
          send(view, { type: 'move', by, count: items.length });
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          const item = items[state.active];
          if (item === undefined) return false;
          choose(view, item);
          return true;
        }
        if (event.key === 'Escape') {
          send(view, { type: 'dismiss' });
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        // The composition's text is final now; the menu was held back while it ran.
        compositionend(view) {
          view.dom.ownerDocument.defaultView?.setTimeout(() => refresh(view, true), 0);
          return false;
        },
        blur(view) {
          send(view, { type: 'close' });
          return false;
        },
      },
    },
  });
};
