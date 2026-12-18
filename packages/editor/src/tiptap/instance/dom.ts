/**
 * The DOM an editor instance owns ([editor-engine.md] §4, §6): the focus document and the
 * ghost region below it, and the selection the adapter reads from and writes to the browser.
 * The adapter (`tiptap/adapter.ts`) calls these helpers; none of them touches the document
 * model or the store, so they hold no state beyond the listeners `restoreOnFocus` returns.
 */
import type { Node as PmNode } from '@tiptap/pm/model';
import { Selection, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export const assertElement = (host: unknown): HTMLElement => {
  if (host === null || typeof host !== 'object' || (host as { nodeType?: unknown }).nodeType !== 1) {
    throw new TypeError('EditorApi.mount: host must be an element (programmer error)');
  }
  return host as HTMLElement;
};

/** The instance's root in `host`: the focus document, and the ghost region §8 renders below it. `destroy` removes the root only. */
export const mountRoot = (host: HTMLElement, docId: string): { root: HTMLElement; focusEl: HTMLElement; ghostEl: HTMLElement } => {
  const doc = host.ownerDocument;
  const div = (className: string): HTMLElement => {
    const el = doc.createElement('div');
    el.className = className;
    return el;
  };
  const root = div('caotang-editor');
  root.setAttribute('data-doc-id', docId);
  const focusEl = div('caotang-editor-focus');
  const ghostEl = div('caotang-editor-ghost');
  root.append(focusEl, ghostEl);
  host.append(root);
  return { root, focusEl, ghostEl };
};

/**
 * A position text can be inserted at or selected from: `pos` itself when it sits in a
 * textblock, and otherwise the nearest such position. The seam's offsets are clamped
 * to text positions already, so this is the guard for a document whose only blocks hold
 * no text at all (an empty list item), where the seam's answer is a container position.
 */
export const textPosition = (doc: PmNode, pos: number): number => {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  return $pos.parent.inlineContent ? $pos.pos : Selection.near($pos).from;
};

/**
 * Puts a range into the browser's own selection, as ProseMirror's own `selectionToDOM` does, for the case it leaves out: a window
 * whose editor is not focused yet, where the range has to be in the DOM before the writer's next keystroke extends it.
 */
const writeDomSelection = (view: EditorView, from: number, to: number): void => {
  const dom = view.dom.ownerDocument.getSelection();
  if (dom === null) return;
  try {
    const anchor = view.domAtPos(from);
    const head = view.domAtPos(to);
    dom.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
  } catch {
    // A position the DOM cannot be asked for is not a range to write; the state's selection still holds it.
  }
};

/**
 * The selection the writer can see, which is the browser's, not always the one ProseMirror last committed: the view adopts a DOM
 * selection on its observer's turn, so a read in the same task as the keystroke would answer the range from before it (#1039).
 * Mapping the DOM selection's ends through the view is the answer the observer would reach, asked for on demand.
 *
 * Only an editor that owns the browser's selection can answer for it: a window that does not is one the browser has not given
 * its selection to, and the page keeps the selection of wherever the writer is. There the state's range is this editor's own.
 */
export const currentSelection = (view: EditorView): Selection => {
  const committed = view.state.selection;
  if (!view.hasFocus()) return committed;
  const dom = view.dom.ownerDocument.getSelection();
  if (dom === null || dom.anchorNode === null || dom.focusNode === null) return committed;
  if (!view.dom.contains(dom.anchorNode) || !view.dom.contains(dom.focusNode)) return committed;
  try {
    const anchor = view.posAtDOM(dom.anchorNode, dom.anchorOffset);
    const head = view.posAtDOM(dom.focusNode, dom.focusOffset);
    if (committed.anchor === anchor && committed.head === head) return committed;
    return TextSelection.create(view.state.doc, anchor, head);
  } catch {
    return committed;
  }
};

/**
 * A restored range reaches the browser when its editor is focused next, which is the first moment it may be written there: the
 * browser's selection is the page's, one for every window, so writing it from an editor nobody is in would take it away from the
 * window the writer is working in (#1039, and the window the seventh editor reopens in). ProseMirror writes its state's selection
 * only while the editor owns that selection, so a window that has just reopened keeps its own caret where the closed window left
 * it, and the writer's next keystroke would extend that instead of the range just restored. A DOM with no boxes of its own — a
 * headless one in a unit test — has no selection to write into; there the state's answer is all there is.
 */
export const restoreOnFocus = (view: EditorView): { arm(): void; dispose(): void } => {
  let pending: { readonly anchor: number; readonly head: number } | null = null;
  const write = (): void => {
    const held = pending;
    pending = null;
    if (held !== null && !view.isDestroyed) writeDomSelection(view, held.anchor, held.head);
  };
  view.dom.addEventListener('focus', write);
  return {
    arm: () => {
      const { anchor, head } = view.state.selection;
      pending = view.hasFocus() || view.dom.getClientRects().length === 0 ? null : { anchor, head };
    },
    dispose: () => view.dom.removeEventListener('focus', write),
  };
};
