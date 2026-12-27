/**
 * The editor's Discuss-selection menu (sources-and-evidence.md §4.1): its open state, the quote and offsets captured while
 * the selection is still live, its anchor beside the selection, Cut and Copy through the editor's own selection, and the
 * host div's context-menu and key handlers. `EditorPane.tsx` feeds it each caret from the editor's selection listener.
 *
 * The menu itself is lazy (`EditorPassageMenu.tsx`): the editor is first-load code, so the menu arrives only when the writer
 * first opens it. The handlers live on the host div, because the trigger element must never be swapped out from under the
 * mounted editor. Nothing here writes to the project.
 */

import { useCallback, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { ManuscriptPassageAttachment } from '@caotang/harness';
import type { TiptapEditorInstance } from '@caotang/editor/tiptap';

import type { EditorCaret } from '../app/editor-selection.js';
import type { ProjectSession } from '../app/session.js';
import type { ManuscriptPassageTarget } from './citation-lookup.js';
import { LazyBoundary, lazyView } from './lazy-view.js';

const EditorPassageMenuLazy = lazyView(async () => {
  const module = await import('./EditorPassageMenu.js');
  // The menu's strings travel in the agent chunk's catalogue (i18n.md §3.3), in place before it draws, so it never shows English
  // and then the writer's language.
  const { agentCatalogueReady } = await import('./agent-catalogue.js');
  await agentCatalogueReady;
  return module;
});

export interface PassageMenuOptions {
  readonly editor: TiptapEditorInstance | null;
  readonly host: RefObject<HTMLDivElement | null>;
  readonly docId: string;
  readonly onDiscussPassage: ((attachment: ManuscriptPassageAttachment) => void) | undefined;
  readonly session: ProjectSession;
  /** Whether the editor is the view in front. */
  readonly visible: boolean;
  /** Opens the shelf's reader at a passage the manuscript citation lookup resolved (sources-and-evidence.md §5.6). */
  readonly onOpenSourcePassage?: ((target: ManuscriptPassageTarget) => void) | undefined;
}

export interface PassageMenu {
  /** The host div's handlers: a right-click opens the menu at the pointer; the Menu key or Shift+F10 at the selection. */
  readonly hostHandlers: {
    readonly onContextMenu: (event: MouseEvent<HTMLDivElement>) => void;
    readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  };
  /** A caret reported by the editor: marks whether a passage is selected and captures its quote and offsets while live. */
  readonly noteSelection: (caret: EditorCaret | null) => void;
  /** The open menu, or null while it is closed or the shell offers no Discuss gesture. */
  readonly menu: ReactNode;
}

/** The passage menu's state, capture and handlers for one editor. */
export function usePassageMenu({ editor, host, docId, onDiscussPassage, onOpenSourcePassage, session, visible }: PassageMenuOptions): PassageMenu {
  // Whether the writer has a passage selected, which is what the Discuss-selection menu opens on (sources-and-evidence.md §4.1).
  // A ref, so the key handler reads what it has just asked the editor without waiting for a redraw.
  const hasPassage = useRef(false);
  const [open, setOpen] = useState(false);
  // The scene's body as the menu opened: the citation lookup (§5.6) reads marks from this capture, so a keystroke
  // that lands while the menu is open never moves the mark out from under the activation.
  const [passageBody, setPassageBody] = useState<{ readonly body: string; readonly selection: { readonly from: number; readonly to: number } | null }>({ body: '', selection: null });
  // The lazy menu stays mounted once it first opened: the citation lookup's picker and refusal modals are its children,
  // and they must outlive the menu popup they were chosen from.
  const [passageMenuMounted, setPassageMenuMounted] = useState(false);
  // The passage's text, captured while the selection is being made: opening the menu moves focus into it, which collapses
  // the editor's selection before the menu's action could read it, so the action reads this capture instead.
  const quote = useRef('');
  // The passage's offsets, captured beside the text: Cut and Copy put the selection back before running through the editor,
  // so the clipboard and undo behave as the keyboard shortcut's would.
  const selection = useRef<{ readonly from: number; readonly to: number } | null>(null);
  // Where the menu was asked for: the pointer for a right-click, or `null` for the keyboard, which anchors at the selection.
  const point = useRef<{ readonly x: number; readonly y: number } | null>(null);
  // The range that was selected as the keyboard opened the menu. Pressing on an item takes the live selection away, and a menu
  // that followed it would move out from under the pointer before the click landed.
  const askedRange = useRef<Range | null>(null);

  // Stable across renders (it touches only refs and the state setter), so the pane's mount effect may depend on it without remounting.
  const noteSelection = useCallback((caret: Pick<EditorCaret, 'from' | 'to'> | null): void => {
    const expanded = caret !== null && caret.from !== caret.to;
    hasPassage.current = expanded;
    if (caret === null || !expanded) return;
    selection.current = { from: caret.from, to: caret.to };
    const dom = document.getSelection();
    const surface = host.current?.querySelector('.ProseMirror') ?? null;
    if (dom !== null && dom.anchorNode !== null && surface !== null && surface.contains(dom.anchorNode)) quote.current = dom.toString();
  }, [host]);

  // The menu opens beside the selected passage itself. The rectangle is read when the menu positions, not while rendering,
  // so it follows the passage as the page scrolls.
  const anchor = {
    getBoundingClientRect: () => {
      const at = point.current;
      if (at !== null) return new DOMRect(at.x, at.y, 1, 1);
      const rect = askedRange.current?.getBoundingClientRect();
      if (rect !== undefined && (rect.width !== 0 || rect.height !== 0)) return rect;
      return host.current?.getBoundingClientRect() ?? new DOMRect();
    },
  };

  /**
   * Cut or Copy from the passage menu: the selection is put back and the command runs through the editor, exactly as the keyboard's
   * would, so a cut's deletion is the editor's own input and undo and the clipboard behave the same (sources-and-evidence.md §4.1).
   */
  const runOnPassage = (command: 'cut' | 'copy'): void => {
    const captured = selection.current;
    if (captured === null || editor === null) return;
    editor.focus();
    editor.revealRange(captured);
    document.execCommand(command);
  };

  const hostHandlers = {
    onContextMenu: (event: MouseEvent<HTMLDivElement>): void => {
      if (onDiscussPassage === undefined || !hasPassage.current) return;
      event.preventDefault();
      point.current = { x: event.clientX, y: event.clientY };
      setPassageBody({ body: editor?.getContent() ?? '', selection: selection.current });
      setPassageMenuMounted(true);
      setOpen(true);
    },
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>): void => {
      if (onDiscussPassage === undefined) return;
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      // Asked of the editor, not only remembered: the selection is announced on `selectionchange`, which can trail the key.
      if (editor !== null) noteSelection(editor.getSelection());
      if (!hasPassage.current) return;
      event.preventDefault();
      point.current = null;
      const live = document.getSelection();
      askedRange.current = live === null || live.rangeCount === 0 ? null : live.getRangeAt(0).cloneRange();
      setPassageBody({ body: editor?.getContent() ?? '', selection: selection.current });
      setPassageMenuMounted(true);
      setOpen(true);
    },
  };

  const menu = onDiscussPassage === undefined || !passageMenuMounted ? null : (
    <LazyBoundary label={null} variant="notice">
      <EditorPassageMenuLazy
        open={open}
        onOpenChange={setOpen}
        anchor={anchor}
        onCut={() => runOnPassage('cut')}
        onCopy={() => runOnPassage('copy')}
        onDiscuss={() => {
          const selected = quote.current;
          if (selected.trim() === '') return;
          onDiscussPassage({ kind: 'manuscript-passage', docId, quote: selected });
        }}
        body={passageBody.body}
        selection={passageBody.selection ?? undefined}
        session={session}
        editorHidden={!visible}
        sources={session.state.sources?.sources ?? []}
        annotations={session.state.sources?.annotations ?? []}
        onOpenPassage={onOpenSourcePassage}
      />
    </LazyBoundary>
  );

  return { hostHandlers, noteSelection, menu };
}
