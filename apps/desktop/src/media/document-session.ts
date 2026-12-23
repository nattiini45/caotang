/**
 * The autosave and store-rebase lifecycle the three text-editing media views share: a screenplay scene
 * (`ScreenplayView.tsx`), a dialogue container (`DialogueView.tsx`) and an AV episode (`ScriptView.tsx`). It opens the
 * document on the session's autosave at the revision the store holds, flushes it when the view goes (naming a flush that
 * did not write on the status line, because nothing on screen is left to say so), takes a store change that is not the
 * view's own write (an undo, a restore or an agent apply) by the view's own rule, and publishes the view as ready once
 * the rebase settles.
 */

import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { t } from '@lingui/core/macro';
import { getBody, getRevision, type FlushReport } from '@caotang/store';

import { publishEditorReady } from '../app/editor-ready.js';
import type { ProjectSession } from '../app/session.js';
import type { StoredMark } from '../app/store-rebase.js';
import { useReport } from '../components/shared.js';
import { useStoreRebase } from '../components/use-store-rebase.js';

export interface MediaDocumentOptions {
  readonly session: ProjectSession;
  readonly docId: string;
  /**
   * The status line's words when a flush the view started on leaving did not write; `null` when every report saved,
   * found nothing to save, or joined a write that was already running (the view's model owns the wording).
   */
  readonly flushLineOf: (reports: readonly FlushReport[]) => string | null;
  /** Runs at the start of the leaving cleanup, before the flush: the view stops its idle timer or mints its last ids here. */
  readonly onLeave?: () => void;
  /**
   * How the view takes the stored mark on a store change: reopening the autosave slot at the mark after flushing it
   * (screenplay, dialogue), or reseating the slot at the mark (the AV episode, whose ids were minted into the text).
   */
  readonly reseat?: boolean;
  /** Runs after the stored mark is accepted and before the draft is replaced, so the view can stop its timers. */
  readonly beforeApply?: () => void;
  /** Runs after the draft is replaced with the stored body, so the view resets the state read from the old one. */
  readonly onApplied?: (mark: StoredMark) => void;
}

export interface MediaDocument {
  /** The text the view shows and edits; the store's body at open. */
  readonly draft: string;
  readonly setDraft: Dispatch<SetStateAction<string>>;
  /** The rebase state, for the view's `data-editor-state`. */
  readonly rebase: ReturnType<typeof useStoreRebase>;
  /** The view's section element, published as the ready editor once the rebase settles. */
  readonly viewRef: RefObject<HTMLElement | null>;
}

export function useMediaDocument({ session, docId, flushLineOf, onLeave, reseat = false, beforeApply, onApplied }: MediaDocumentOptions): MediaDocument {
  const report = useReport();
  // The cleanup below runs after the view is gone, so it calls the report it last saw, and the effect does not restart for it.
  const reportRef = useRef(report);
  useEffect(() => {
    reportRef.current = report;
  });
  const viewRef = useRef<HTMLElement>(null);
  const stored = getBody(session.state, docId);
  const revision = getRevision(session.state, docId);
  const [draft, setDraft] = useState(stored);
  // The body and revision this view last agreed with the store. The rebase tells its own write from a change made
  // underneath it, the way the editor does (EditorPane).
  const [opened] = useState(() => ({ body: stored, revision }));
  // The cleanup's callbacks are read from the latest render without restarting the effect that owns the cleanup.
  const latest = useRef({ onLeave, flushLineOf, beforeApply, onApplied });
  useEffect(() => {
    latest.current = { onLeave, flushLineOf, beforeApply, onApplied };
  });

  // Open the document on the session's autosave, at the revision the store holds, and flush it when the view goes.
  useEffect(() => {
    session.autosave.open(docId, opened);
    return () => {
      latest.current.onLeave?.();
      void session.autosave.flush(docId).then((reports) => {
        const line = latest.current.flushLineOf(reports);
        if (line !== null) reportRef.current({ text: line, tone: 'error' });
      });
    };
  }, [session, docId, opened]);

  // A store change that is not this view's own write is an undo, a restore or an agent apply. The view takes the
  // stored mark by reopening or reseating its autosave slot, then re-seeds its draft with the body the store holds.
  const rebase = useStoreRebase({
    session,
    docId,
    initial: opened,
    apply: async (mark, current) => {
      if (reseat) {
        if (!current()) return false;
        latest.current.beforeApply?.();
        await session.autosave.reseat(docId, mark);
      } else {
        await session.autosave.flush(docId);
        if (!current()) return false;
        session.autosave.open(docId, mark);
        latest.current.beforeApply?.();
      }
      setDraft(mark.body);
      latest.current.onApplied?.(mark);
    },
    failed: (error) => report({ text: t`The text could not be brought up to date: ${{ reason: error instanceof Error ? error.message : String(error) }}`, tone: 'error' }),
  });
  useEffect(() => {
    if (rebase.state !== 'loading' && viewRef.current !== null) publishEditorReady(viewRef.current);
  }, [rebase.state]);

  return { draft, setDraft, rebase, viewRef };
}
