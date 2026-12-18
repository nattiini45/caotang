/**
 * The agent panel's restore dialog state: what a turn's restore would take back, the dialog's exact
 * choice when the planner proves later changes stand, and the reports after restoring. Used by
 * `components/AgentPanel.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import { useState } from 'react';
import { t } from '@lingui/core/macro';
import type { AgentController } from '../../app/agent.js';
import type { Report } from '../shared.js';
import { onlyLine, restoredLine, restoredStepLine, type PendingRestore } from './restore.js';

export function usePanelRestore({ agent, report, refill }: {
  readonly agent: AgentController;
  readonly report: Report;
  readonly refill: (text: string) => void;
}) {
  // The instruction of a turn the writer rewound, offered when the Intent box already holds a draft: that draft is never replaced unasked.
  const [restoring, setRestoring] = useState<PendingRestore | null>(null);

  // The dialog opens at once with the full restore; the planner is asked after pending typing is saved, and the dialog gains "keep your
  // later edits" only when it proves the later changes are elsewhere. A newer dialog is never changed by an older answer.
  const openRestore = (next: PendingRestore): void => {
    setRestoring(next);
    if (next.both || next.later.length === 0) return;
    void agent.restorePlan(next.turnId, next.stepId).then((plan) => {
      // Saving the typing may have added a change to the list the dialog shows, so the list is read again with the answer.
      setRestoring((now) =>
        now !== null && now.turnId === next.turnId && now.stepId === next.stepId && !now.both
          ? { ...now, later: agent.laterChanges(now.turnId), exact: plan?.kind === 'exact' }
          : now,
      );
    });
  };

  const confirmOnly = (): void => {
    if (restoring === null) return;
    const { turnId, stepId } = restoring;
    setRestoring(null);
    void agent.restoreOnly(turnId, stepId).then((outcome) => {
      if (!outcome.ok) report({ text: outcome.message, tone: 'error' });
      else report({ text: onlyLine(stepId !== undefined, outcome.kept), tone: 'info' });
    });
  };

  const confirmRestore = (): void => {
    if (restoring === null) return;
    const { turnId, both, stepId } = restoring;
    setRestoring(null);
    if (stepId !== undefined) {
      void agent.restoreStep(turnId, stepId).then((outcome) => {
        if (!outcome.ok) report({ text: outcome.message, tone: 'error' });
        else report({ text: restoredStepLine(outcome.later), tone: 'info' });
      });
      return;
    }
    if (!both) {
      void agent.restore(turnId).then((outcome) => {
        if (!outcome.ok) report({ text: outcome.message, tone: 'error' });
        else report({ text: restoredLine(outcome.later), tone: 'info' });
      });
      return;
    }
    void agent.restoreBoth(turnId).then((outcome) => {
      if (!outcome.ok) report({ text: outcome.projectRestored ? outcome.message : t`${{ message: outcome.message }} The conversation was not rewound.`, tone: 'error' });
      else {
        report({ text: t`${{ restored: restoredLine(outcome.later) }} The conversation was rewound too.`, tone: 'info' });
        refill(outcome.intent);
      }
    });
  };
  return { restoring, setRestoring, openRestore, confirmOnly, confirmRestore };
}
