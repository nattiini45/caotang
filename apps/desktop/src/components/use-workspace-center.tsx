/**
 * The view in the workspace's centre, and leaving the project. Both ask first while proposed timeline changes wait in the tray
 * (timeline.md §4.4), and leaving waits for the save, which may hold the project open.
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import { useCallback, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';

import { noteLeaveSuggestion } from '../app/lifecycle.js';
import type { ProjectSession } from '../app/session.js';
import { clearTray, pendingRows } from '../app/timeline-tray.js';
import type { CenterMode } from './Binder.js';
import { useModalValue } from './modal.js';
import { ConfirmDialog, type Report } from './shared.js';

export interface WorkspaceCenter {
  readonly center: CenterMode;
  readonly setCenter: (next: CenterMode) => void;
  /** Back to the projects list. */
  readonly leave: () => void;
  readonly leaveDialog: ReactNode;
}

export function useWorkspaceCenter(session: ProjectSession, report: Report, nativeFolder: boolean, onHome: () => void): WorkspaceCenter {
  const [center, setCenterNow] = useState<CenterMode>('editor');
  /** Where the writer asked to go while proposed timeline changes were waiting, until they have answered the question that asks. */
  const [leaving, setLeaving] = useModalValue<CenterMode | 'home'>('leaving');
  // Reads `center` itself (not a ref), so the setter can be passed to a view built during render (react-hooks/refs).
  const setCenter = useCallback(
    (next: CenterMode): void => {
      if (center === 'timeline' && next !== 'timeline' && pendingRows(session.projectId) > 0) setLeaving(next);
      else setCenterNow(next);
    },
    [session, center, setLeaving],
  );

  const leaveNow = (): void => {
    void (async () => {
      await session.settle();
      if (session.saveState() === 'conflict') {
        report({
          text: t`This tab cannot save: another tab has newer text for this project. Export a backup to keep the words in this tab.`,
          tone: 'error',
        });
        return;
      }
      if (session.saveState() === 'failed') {
        report({
          text: nativeFolder
            ? t`Some changes have not reached the project folder, so the project stays open. Export a bundle to keep a copy.`
            : t`Some changes have not reached browser storage yet, so the project stays open. Export a bundle to keep a copy, then leave.`,
          tone: 'error',
        });
        return;
      }
      // Leaving with changes the writer has no copy of is not held up: the projects screen suggests a bundle, once (project-format §8).
      if (!nativeFolder && session.changedSinceExport()) {
        noteLeaveSuggestion({ projectId: session.projectId, name: session.state.manifest.project.name });
      }
      onHome();
    })();
  };
  const leave = (): void => {
    if (pendingRows(session.projectId) > 0) setLeaving('home');
    else leaveNow();
  };
  const confirmLeaving = (): void => {
    const next = leaving;
    clearTray(session.projectId);
    setLeaving(null);
    if (next === 'home') leaveNow();
    else if (next !== null) setCenterNow(next);
  };
  const leaveDialog = (
    <ConfirmDialog
      open={leaving !== null}
      title={t`Leave with proposed timeline changes?`}
      confirmLabel={t`Discard the changes and leave`}
      onCancel={() => setLeaving(null)}
      onConfirm={confirmLeaving}
    >
      <Trans>The timeline has proposed changes that are not applied. Nothing has been written to the project. Cancel keeps them in the tray; leaving discards them.</Trans>
    </ConfirmDialog>
  );
  return { center, setCenter, leave, leaveDialog };
}
