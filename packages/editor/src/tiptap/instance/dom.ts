/** The DOM an editor instance owns, and the selection it reads from and writes to the browser ([editor-engine.md] §4, §6). */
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
 * A position text can be inserted at or selected from: `pos` itself in a textblock, otherwise the nearest such position. The guard
 * for a document whose only blocks hold no text (an empty list item), where the seam's answer is a container position.
 */
export const textPosition = (doc: PmNode, pos: number): number => {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  return $pos.parent.inlineContent ? $pos.pos : Selection.near($pos).from;
};

/** Puts a range into the browser's own selection, for a window whose editor is not focused yet (ProseMirror leaves that case out). */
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
 * The selection the writer can see, which is the browser's: the view adopts a DOM selection on its observer's turn, so a read in the
 * same task as the keystroke would answer the range from before it (#1039). Only an editor that owns the browser's selection can
 * answer for it; elsewhere the state's range is the editor's own.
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
 * A restored range reaches the browser when its editor is focused next: the browser's selection is one per page, so writing it from
 * an editor nobody is in would take it from the window the writer is working in (#1039). A DOM with no boxes (a headless test) has no
 * selection to write into, and an editor that already has focus has ProseMirror write it.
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
