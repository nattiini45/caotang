/**
 * The agent panel's restore confirmation: the turn or step restored to, the later changes it would
 * also take back, and the keep-later-edits choice when the planner proves it exact. Mounted by
 * `components/AgentPanel.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { ConfirmDialog } from '../shared.js';
import { RestoreResult } from '../RestoreResult.js';
import type { PendingRestore } from './restore.js';

export function RestoreDialog({ restoring, onCancel, onConfirm, onOnly }: {
  readonly restoring: PendingRestore | null;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onOnly: () => void;
}): ReactNode {
  useLingui();
  return (
    <ConfirmDialog
      open={restoring !== null}
      title={
        restoring?.stepId !== undefined
          ? t`Restore to before this step?`
          : restoring?.both === true
            ? t`Restore the project and rewind the conversation?`
            : t`Restore to before this turn?`
      }
      confirmLabel={restoring?.both === true ? t`Restore both` : t`Restore`}
      alternate={
        restoring?.exact === true && restoring.later.length > 0
          ? {
              label: restoring.stepId !== undefined ? t`Restore only this step (keep your later edits)` : t`Restore only this turn (keep your later edits)`,
              onSelect: onOnly,
            }
          : undefined
      }
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      {restoring?.stepId !== undefined ? (
        <p>
          <Trans>This restores the project to its state before this step of the turn. The steps after it, and your edits since then, are included in the restore. The steps before it stay.</Trans>
        </p>
      ) : (
        <p>
          <Trans>This restores the project to its state before this turn. Your edits since then are included in the restore.</Trans>
          {restoring?.both === true ? <> {t`The agent then forgets this turn and the ones after it.`}</> : null}
        </p>
      )}
      {restoring?.summary ? <p className="muted"><RestoreResult summary={restoring.summary} /></p> : null}
      {restoring?.note === undefined ? null : <p className="muted">{restoring.note}</p>}
      {restoring?.exact === true && restoring.later.length > 0 ? (
        <p data-testid="restore-exact">
          <Trans>Your later changes are in other parts of the project, so this can be taken back on its own and they stay. Restore takes them back too.</Trans>
        </p>
      ) : null}
      {restoring !== null && restoring.later.length > 0 ? (
        <>
          <p>{restoring.exact === true ? t`Restore would also take back these later changes, oldest first:` : t`It also takes back these later changes, oldest first:`}</p>
          <ul aria-label={t`Later changes`}>
            {restoring.later.map((line, index) => (
              <li key={`${index}:${line}`}>{line}</li>
            ))}
          </ul>
        </>
      ) : null}
    </ConfirmDialog>
  );
}
