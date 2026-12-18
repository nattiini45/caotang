/**
 * The Trace tab's export dialog: what the file holds and how far its scrubbing goes (`exportWarning`),
 * and the question of which turns to export and whether to leave manuscript text out. It replaces
 * every prompt, reply, parameter and result by its length when asked to. Mounted by
 * `components/TracePanel.tsx`.
 */
/* lingui-set comment="The trace panel's rows. Interpolated values: millis, startMs and durationMs are times; chars, cutChars, replyCut, paramsCut and resultCut are character counts; inTokens, outTokens, estimated, calls and tokenCount are token and call counts; messagesSent, toolsDeclared, tools, sent and attempts describe what was sent; records is a record count; statusNote is a run's status; callId is a tool call id." */

import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/** The sentence the export dialog carries: what the file holds, and how far its scrubbing goes. */
export function exportWarning(): string {
  return t`The file contains the prompts and the manuscript text that were sent to the model, and keys are scrubbed on a best-effort basis, so read it before you share it.`;
}

/** What the export dialog was asked to export: the selected turn, or everything the tab holds. */
export type TraceExportScope = 'turn' | 'all';

export function TraceExportDialog({
  open,
  turnLabel,
  onCancel,
  onExport,
}: {
  open: boolean;
  /** The turn "this turn" means, or `null` when none is selected. */
  turnLabel: string | null;
  onCancel: () => void;
  onExport: (scope: TraceExportScope, omitText: boolean) => void;
}): ReactNode {
  useLingui();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [scope, setScope] = useState<TraceExportScope>('turn');
  const [omit, setOmit] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  const chosen: TraceExportScope = turnLabel === null ? 'all' : scope;
  return (
    <dialog
      ref={ref}
      className="confirm"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <form method="dialog" className="confirm-body" onSubmit={(event) => event.preventDefault()}>
        <h2 id={titleId}><Trans>Export trace</Trans></h2>
        <div className="confirm-text">
          <p>{exportWarning()}</p>
        </div>
        <fieldset className="trace-scope">
          <legend><Trans>What to export</Trans></legend>
          <label className="check">
            <input type="radio" name="trace-scope" checked={chosen === 'turn'} disabled={turnLabel === null} onChange={() => setScope('turn')} />
            {turnLabel === null ? t`This turn` : t`This turn: ${turnLabel}`}
          </label>
          <label className="check">
            <input type="radio" name="trace-scope" checked={chosen === 'all'} onChange={() => setScope('all')} />
            <Trans>All turns in this tab</Trans>
          </label>
        </fieldset>
        <label className="check">
          <input type="checkbox" checked={omit} onChange={(event) => setOmit(event.target.checked)} />
          <Trans>Leave out manuscript text</Trans>
        </label>
        <p className="trace-faint">
          <Trans>With this on, every prompt, reply, parameter and result is replaced by its length. Timing, tool names, outcomes and token counts stay.</Trans>
        </p>
        <div className="confirm-actions">
          <button type="button" className="button" autoFocus onClick={onCancel}>
            <Trans>Cancel</Trans>
          </button>
          <button type="button" className="button is-primary" onClick={() => onExport(chosen, omit)}>
            <Trans>Export</Trans>
          </button>
        </div>
      </form>
    </dialog>
  );
}
