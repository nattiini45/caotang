/**
 * Mounting the live editor for one open document ([editor-engine.md §4, §7, §9, §15; ui-modules.md §1](docs/architecture/editor-engine.md)): the
 * pictures port, the undo journal, the selection published for the Inspector's picture strip, the caret kept for a window
 * that reopens its document, and the mount and teardown themselves. `EditorPane.tsx` calls `mountEditor` once per document
 * from its mount effect and `takeKeptCaret` when its editor is ready.
 *
 * The editor is handed the session's autosave at mount: the pane never writes the store (editor-engine §9).
 */
/* lingui-set comment="Shown as the editor's placeholder in a new scene." */

import { messageOf } from '@caotang/ids';
import { t } from '@lingui/core/macro';
import {
  createTiptapEditorApi,
  type FootnoteOrphan,
  type KeptCaret,
  type TiptapEditorInstance,
} from '@caotang/editor/tiptap';
import { getBody, getRevision } from '@caotang/store';
import type { RefObject } from 'react';

import { publishEditorCaret, type EditorCaret } from '../app/editor-selection.js';
import type { StoredMark } from '../app/store-rebase.js';
import type { AgentController } from '../app/agent.js';
import type { ProjectSession } from '../app/session.js';
import { createHistorySaver, loadHistoryJournal } from '../app/history-store.js';
import type { AgentEditMode } from '../app/settings.js';
import type { usePictureImporter } from '../media/picture-hooks.js';
import type { ImportReport } from '../media/picture-board-model.js';
import { editorLabels } from './editor-labels.js';
import { labelSurface } from './editor-parts.js';
import { createPicturesPort } from './editor-pictures.js';

/** One API for every mount: it holds no state of its own (the instance does). */
const editorApi = createTiptapEditorApi();

/** The last caret of each document whose editor unmounted with `keepsCaret`, for its next mount in this tab only (never saved). */
const keptCarets = new Map<string, KeptCaret>();

/** The caret a document's editor kept when it unmounted, taken once for its next mount in this tab. */
export function takeKeptCaret(key: string): KeptCaret | undefined {
  const caret = keptCarets.get(key);
  keptCarets.delete(key);
  return caret;
}

/** What `mountEditor` needs: the open document, the pane's refs and the callbacks that settle its state. */
export interface EditorMountRequest {
  readonly session: ProjectSession;
  readonly docId: string;
  readonly element: HTMLDivElement;
  readonly modeAtOpen: AgentEditMode;
  readonly keepsCaret: boolean;
  /** The controller through a ref: it arrives after the editor is built and must not rebuild it. */
  readonly agentRef: RefObject<AgentController | null>;
  readonly latestImporter: RefObject<ReturnType<typeof usePictureImporter>>;
  /** Whether the editor is shown; a hidden editor publishes no selection and keeps no range. */
  readonly visibleRef: RefObject<boolean>;
  /** Where the editor last reported the writer's selection, republished when a save lands. */
  readonly lastSelection: RefObject<EditorCaret | null>;
  readonly seedRebase: (mark: StoredMark) => void;
  readonly onNotice: (notice: ImportReport) => void;
  readonly onOrphans: (found: readonly FootnoteOrphan[]) => void;
  /** Each caret the editor reports, before it is published to the shell. */
  readonly onSelection: (caret: EditorCaret | null) => void;
  /** The editor is built and seeded: the pane takes it and shows the load's diagnostics once. */
  readonly onMounted: (instance: TiptapEditorInstance) => void;
  readonly onFailed: (message: string) => void;
}

/** Mounts the editor on `request.element`; the returned function is the teardown. */
export function mountEditor(request: EditorMountRequest): () => void {
  const { session, docId, element, modeAtOpen, keepsCaret, agentRef, latestImporter, visibleRef, lastSelection, seedRebase } = request;
  let alive = true;
  let mounted: TiptapEditorInstance | null = null;
  let opened: StoredMark | null = null;
  // The last range the writer made in this document, kept for the window that reopens it, because the caret read while a window
  // closes is the closing window's and not the writer's (#1039, window-manager §5.6).
  let range: KeptCaret | null = null;
  const pictures = createPicturesPort(session, () => latestImporter.current, (done) => {
    // A retry would store the pictures but not place them in the scene, so the notice offers none; the writer inserts again.
    const { retry: _retry, ...shown } = done;
    if (alive) request.onNotice(shown);
  });
  // The undo the writer's last visit left (history-store.ts) is read first, and the body and revision after it, so the editor opens on
  // what the store holds at the moment it mounts. The editor rebuilds the undo only if it replays to that body.
  const saver = createHistorySaver(session.projectId, docId);
  const caretKey = `${session.projectId}:${docId}`;
  /** Publishes one selection, or `null` while the editor is hidden or gone (a hidden editor publishes nothing). */
  const publishSelection = (instance: TiptapEditorInstance | null, selection: EditorCaret | null): void => {
    if (!alive || !visibleRef.current || instance === null || selection === null) {
      publishEditorCaret(null);
      return;
    }
    publishEditorCaret({ docId, from: selection.from, to: selection.to, dirty: instance.hasUnsavedEdits() });
  };
  // The range the writer makes is taken from the browser as they make it, not read back later: closing a window moves focus to its
  // close button, and the browser answers by collapsing the selection, so a caret read at teardown is not where the writer was.
  // A document's `selectionchange` is the browser saying where the caret is; only ends inside this editor's own surface count.
  let surface: Element | null = null;
  const rememberRange = (): void => {
    // Cheap guards first: this listener is on the document, so it runs for every selection change in every window.
    if (!keepsCaret || mounted === null || !visibleRef.current) return;
    // The ProseMirror surface is what holds the browser's selection; a click in the pane around it is not the writer's caret.
    surface ??= element.querySelector('.ProseMirror');
    const dom = document.getSelection();
    if (surface === null || dom === null || dom.anchorNode === null || !surface.contains(dom.anchorNode)) return;
    if (dom.focusNode === null || !surface.contains(dom.focusNode)) return;
    const caret = mounted.getCaret();
    if (caret !== null && caret.from !== caret.to) range = caret;
  };
  document.addEventListener('selectionchange', rememberRange);
  loadHistoryJournal(session.projectId, docId)
    .then((journal) => {
      if (!alive) return null;
      const body = getBody(session.state, docId);
      const at = getRevision(session.state, docId);
      opened = { body, revision: at };
      return editorApi.mount(element, {
        docId,
        initialBody: body,
        revision: at,
        autosave: session.autosave,
        injectCSS: false,
        placeholder: t`Start the scene. Your words are saved in this browser as you go.`,
        labels: editorLabels(),
        pictures,
        history: { journal, onChange: saver.onChange },
        // The Inspector's picture strip attaches a picture to the paragraph the caret is in, so the selection is published
        // for the shell (editor-selection.ts). The dirty flag rides along because an anchor is captured against the store's
        // body, which is the body the next write diffs against.
        onSelectionChange: (selection) => {
          // The seam's `EditorSelection` is the offsets alone; the caret adds which document they belong to.
          const caret: EditorCaret | null = selection === null ? null : { docId, from: selection.from, to: selection.to, dirty: mounted?.hasUnsavedEdits() ?? false };
          lastSelection.current = caret;
          const made = caret !== null && caret.from !== caret.to ? mounted?.getCaret() : null;
          if (made !== null && made !== undefined) range = made;
          request.onSelection(caret);
          publishSelection(mounted, caret);
        },
        agentEditMode: modeAtOpen,
        onFootnoteOrphaned: (found) => {
          if (alive) request.onOrphans(found);
        },
        ghost: {
          onApply: () => agentRef.current?.answer({ action: 'approve' }),
          onRetry: () => agentRef.current?.answer({ action: 'retry' }),
          onDiscard: () => agentRef.current?.answer({ action: 'cancel' }),
        },
      });
    })
    .then(
      (instance) => {
        if (instance === null) return;
        if (!alive) {
          instance.destroy();
          return;
        }
        mounted = instance;
        if (opened !== null) seedRebase(opened);
        labelSurface(element);
        // Once per load: the diagnostics of this parse. A later `setContent` does not bring the banner back.
        request.onMounted(instance);
      },
      (error: unknown) => {
        if (alive) request.onFailed(messageOf(error));
      },
    );
  return () => {
    alive = false;
    // What the window brings back is the last range the writer was seen in, taken while they were in the document (#1039). A
    // writer who only ever typed left no range, so the editor's own caret answers there — the closing button's collapse is the
    // one case that read is not the writer's, and that is the case the range covers.
    const caret = range ?? (keepsCaret ? (mounted?.getCaret() ?? null) : null);
    if (caret !== null) keptCarets.set(caretKey, caret);
    document.removeEventListener('selectionchange', rememberRange);
    // Teardown flushes the document's pending edit through the autosave (editor-engine §9).
    mounted?.destroy();
    pictures.dispose();
    publishEditorCaret(null);
    // The undo journal is written one last time, from what the editor held.
    void saver.dispose();
  };
}
