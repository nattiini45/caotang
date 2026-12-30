/**
 * The editor pane's side of apply-then-review (editor-engine §15), kept out of the pane so a writer who never turns the mode on does not
 * load it. The pane renders it only for a document opened in review mode, and imports `reportLanding` when an agent edit lands there.
 *
 * The review bar itself is the pane's, shown for whatever marks are on screen — an agent edit's, or a stored review's (review.md, issue
 * #439). What is left here is what only the agent controller can do: hold the open editor's marks for a turn's card, and note what is left
 * marked in this document.
 */
/* lingui-set comment="Review landing sentences. Interpolated value: unsettled is the number of suggestions from a redline." */

import { plural } from '@lingui/core/macro';
import { useEffect, type ReactNode } from 'react';
import type { AgentEditOutcome } from '@caotang/editor';
import type { TiptapEditorInstance } from '@caotang/editor/tiptap';

import type { AgentController } from '../app/agent.js';
import { activeAppDb } from '../app/app-db.js';
import { recordPending } from '../app/review-notice.js';
import { landingNotice } from '../app/review-text.js';
import type { Report } from './shared.js';

/**
 * Hands the open editor's review calls to the agent controller, so a turn's card can show and resolve its suggestions, and notes what is
 * left marked in this document. The marks live only in the editor and the store holds the accepted text, so what is left when the editor
 * goes is noted per document, and the pane says so once on the next open (review-notice.ts). Returns the function that ends both.
 */
function startReview(projectId: string, docId: string, agent: AgentController, editor: TiptapEditorInstance): () => void {
  const note = (): void => {
    void recordPending(projectId, docId, editor.review.state().pending, activeAppDb());
  };
  const { review } = editor;
  const hold = (): void => {
    const entries = review.state().byToolCall.map((entry) => ({ turnId: agent.turnOf(entry.toolCallId), toolCallId: entry.toolCallId, pending: entry.pending }));
    const pending = new Map<string, number>();
    for (const { turnId, pending: count } of entries) if (turnId !== null) pending.set(turnId, (pending.get(turnId) ?? 0) + count);
    agent.setReview(docId, {
      views: [...pending].map(([turnId, count]) => ({ turnId, pending: count })),
      resolve: (turnId, mode) =>
        entries.reduce((sum, entry) => (entry.turnId !== turnId ? sum : sum + (mode === 'accept' ? review.acceptToolCall(entry.toolCallId) : review.rejectToolCall(entry.toolCallId))), 0),
    });
  };
  const stop = review.subscribe(() => {
    note();
    hold();
  });
  hold();
  return () => {
    stop();
    agent.setReview(docId, null);
  };
}

/** The hold on the open editor's marks, for as long as the editor is open. */
export function ReviewSide({
  projectId,
  docId,
  agent,
  editor,
}: {
  projectId: string;
  docId: string;
  agent: AgentController;
  editor: TiptapEditorInstance;
}): ReactNode {
  useEffect(() => startReview(projectId, docId, agent, editor), [projectId, docId, agent, editor]);
  return null;
}

/**
 * Says why an agent edit replaced the text instead of being marked, when it did for a reason the writer should hear. An edit that replaced
 * a stored review's marks says what is still pending and when it comes back.
 */
export function reportLanding(outcome: AgentEditOutcome, report: Report): void {
  if (outcome.landed === 'replaced' && outcome.reason === 'review') {
    const unsettled = outcome.unsettled;
    const text = plural(unsettled, {
      one: 'The agent’s edit replaced the text, because a suggestion from a redline was on screen. That suggestion is still pending and comes back when this document is reopened.',
      other: 'The agent’s edit replaced the text, because # suggestions from a redline were on screen. Those suggestions are still pending and come back when this document is reopened.',
    });
    report({ text, tone: 'info' });
    return;
  }
  const text = landingNotice(outcome);
  if (text !== null) report({ text, tone: 'info' });
}
