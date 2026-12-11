/**
 * What one panel asks of another through the workspace: the editor to show a passage, the findings a fact group or a task's run, the
 * timeline a finding's scenes, the picture board a picture, the codex an entry. Each request carries a serial, so asking for the same
 * place twice is two requests, and the panel that answers withdraws it.
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import { useCallback, useState } from 'react';
import { t } from '@lingui/core/macro';

import type { AgentController } from '../app/agent.js';
import { nodeById } from '../app/binder-model.js';
import type { NarrowPanel } from '../app/narrow-model.js';
import type { ProjectSession } from '../app/session.js';
import type { TimelineFocusRequest } from '../app/timeline-model.js';
import type { PictureFocusRequest } from '../media/picture-board-model.js';
import type { CenterMode } from './Binder.js';
import type { RevealRequest } from './EditorPane.js';
import { selectNode } from './actions.js';
import { useSerialRequest, type Report } from './shared.js';
import type { RailTab } from './shell/regions.js';

export interface PanelRequestContext {
  readonly session: ProjectSession;
  readonly report: Report;
  readonly agent: AgentController | null;
  readonly setCenter: (mode: CenterMode) => void;
  readonly setRail: (tab: RailTab) => void;
  readonly setPanel: (panel: NarrowPanel | null) => void;
  /** Shows a rail tab and gives it the rail's request. */
  readonly revealRail: (tab: RailTab) => void;
  readonly setAgentOpen: (open: boolean) => void;
}

export function usePanelRequests({ session, report, agent, setCenter, setRail, setPanel, revealRail, setAgentOpen }: PanelRequestContext) {
  const [timelineFocus, setTimelineFocus] = useSerialRequest<Omit<TimelineFocusRequest, 'serial'>>();
  const [pictureFocus, setPictureFocus] = useSerialRequest<Omit<PictureFocusRequest, 'serial'>>();
  const [findingsFocus, setFindingsFocus] = useSerialRequest<{ readonly factGroup: string }>();
  const [findingsRunFocus, setFindingsRunFocus] = useSerialRequest<{ readonly runId: string }>();
  const [inboxReturnTask, setInboxReturnTask] = useState<string | null>(null);
  const [inboxFocus, setInboxFocus] = useSerialRequest<{ readonly taskId: string }>();
  const [codexFocus, setCodexFocus] = useSerialRequest<{ readonly entryId: string }>();
  const [reveal, setReveal] = useState<RevealRequest | null>(null);
  const clearReveal = useCallback(() => setReveal(null), []);

  /**
   * A document opened from somewhere other than the binder (the codex's appearance view): selected and shown, not focused.
   * With an offset, the editor also reveals that point, which is where the entry first appears (codex-panels §1).
   */
  const openDocument = useCallback(
    (docId: string, offset?: number): void => {
      selectNode(session, docId);
      setCenter('editor');
      setPanel(null);
      if (offset !== undefined) setReveal({ docId, from: offset, to: offset });
    },
    [session, setCenter, setPanel],
  );

  /** "Open in Findings" from the timeline: the Findings rail opens on the fact group, which the panel scrolls to and focuses. */
  const openInFindings = useCallback((factGroup: string): void => {
    setRail('findings');
    setFindingsRunFocus(null);
    setInboxReturnTask(null);
    setFindingsFocus({ factGroup });
  }, [setRail, setFindingsFocus, setFindingsRunFocus]);

  /** A review task's report from the agent's inbox: the Findings rail opens on its run, with a way back to the inbox. */
  const openTaskFindings = async (taskId: string, runId: string): Promise<void> => {
    setAgentOpen(false);
    revealRail('findings');
    setFindingsFocus(null);
    setInboxReturnTask(taskId);
    setFindingsRunFocus({ runId });
    try {
      await agent?.acknowledgeReviewTask(taskId);
    } catch {
      report({ text: t`The report’s read marker could not be saved. It may appear unread after reload.`, tone: 'error' });
    }
  };

  const returnToInbox = (task: string): void => {
    setAgentOpen(true);
    setPanel(null);
    setInboxFocus({ taskId: task });
    setFindingsRunFocus(null);
    setInboxReturnTask(null);
  };

  /** "Show on timeline" from a finding: the timeline replaces the centre and moves to the scenes the finding cites. */
  const showOnTimeline = useCallback((docIds: readonly string[], findingId: string): void => {
    setCenter('timeline');
    setTimelineFocus({ docIds, findingId });
  }, [setCenter, setTimelineFocus]);

  /** "Open on the board" from the Inspector's picture strip: the picture board replaces the centre with that picture's details open. */
  const openPictureBoard = useCallback((assetId: string): void => {
    setCenter('pictures');
    setPictureFocus({ assetId });
  }, [setCenter, setPictureFocus]);

  /** A placement's "Go to it" on the board: the binder item is selected, and a document opens in the editor. */
  const openPictureNode = useCallback(
    (nodeId: string): void => {
      selectNode(session, nodeId);
      setCenter(nodeById(session.state, nodeId)?.type === 'document' ? 'editor' : 'corkboard');
    },
    [session, setCenter],
  );

  /** A mention chip's click: the codex tab shows the entry (codex.md §8). */
  const openCodexEntry = useCallback((entryId: string): void => {
    setRail('codex');
    setPanel('rail');
    setCodexFocus({ entryId });
  }, [setRail, setCodexFocus, setPanel]);

  /** A quoted passage of a finding: its document opens in the editor, and the passage is scrolled to and selected there. */
  const revealPassage = useCallback(
    (docId: string, from: number, to: number): void => {
      openDocument(docId);
      setReveal({ docId, from, to });
    },
    [openDocument],
  );

  return {
    timelineFocus,
    clearTimelineFocus: () => setTimelineFocus(null),
    pictureFocus,
    clearPictureFocus: () => setPictureFocus(null),
    findingsFocus,
    clearFindingsFocus: () => setFindingsFocus(null),
    findingsRunFocus,
    /** Back to the inbox from a task's findings, while they were opened from it. */
    backToInbox: inboxReturnTask === null ? undefined : () => returnToInbox(inboxReturnTask),
    inboxFocus,
    clearInboxFocus: () => setInboxFocus(null),
    codexFocus,
    reveal,
    clearReveal,
    openDocument,
    openInFindings,
    openTaskFindings,
    showOnTimeline,
    openPictureBoard,
    openPictureNode,
    openCodexEntry,
    revealPassage,
  };
}
