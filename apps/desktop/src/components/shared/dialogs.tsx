/**
 * The native `<dialog>` confirmations every panel uses: `ConfirmDialog` for one question with a
 * destructive answer, and `ChoiceDialog` for a question with more than one way forward. Both go
 * through `DialogShell`, so focus is trapped and Escape cancels for free; Cancel is first and takes
 * focus on open. Exported through `shared.tsx`.
 */

import { useRef, type ReactNode } from 'react';

import { Trans } from '@lingui/react/macro';

import { accessibleText } from '../../i18n/accessible-text.js';
import { DialogShell } from '../modal.js';

/* ------------------------------------------------------------------ *
 * The one destructive dialog: a native <dialog>, so focus is trapped and
 * Escape cancels for free.
 * ------------------------------------------------------------------ */

export function ConfirmDialog({
  open,
  title,
  onConfirm,
  onCancel,
  confirmLabel,
  alternate,
  children,
}: {
  open: boolean;
  title: string;
  onConfirm: () => void;
  onCancel: () => void;
  confirmLabel: string;
  /** A second way to go ahead, between Cancel and the confirmation: a gentler action the dialog offers only when it applies. */
  alternate?: { readonly label: string; readonly onSelect: () => void };
  children: ReactNode;
}): ReactNode {
  return (
    <DialogShell
      open={open}
      priority="confirm"
      title={title}
      // The visible title may isolate writer text; the accessible name is the same words without the
      // invisible marks, so a role-name lookup matches what the writer reads.
      aria-label={accessibleText(title)}
      onCancel={onCancel}
      actions={
        <>
          <button type="button" className="button" autoFocus onClick={onCancel}>
            <Trans>Cancel</Trans>
          </button>
          {alternate === undefined ? null : (
            <button type="button" className="button is-primary" data-testid="confirm-alternate" onClick={alternate.onSelect}>
              {alternate.label}
            </button>
          )}
          <button type="button" className="button is-danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </DialogShell>
  );
}

/** One answer a {@link ChoiceDialog} offers. `danger` marks the answer that writes over something. */
export interface DialogChoice {
  readonly label: string;
  readonly onChoose: () => void;
  readonly danger?: boolean;
}

/**
 * A question with more than one way forward: the same native <dialog> as {@link ConfirmDialog}, with Cancel first and its answers
 * in the order given. Cancel takes the focus as the dialog opens, so Enter never writes over anything, and Escape cancels too.
 */
export function ChoiceDialog({
  open,
  title,
  choices,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  choices: readonly DialogChoice[];
  onCancel: () => void;
  children: ReactNode;
}): ReactNode {
  const cancel = useRef<HTMLButtonElement>(null);
  // One primary (#362): the first answer that writes over nothing; an answer that does stays danger.
  const primary = choices.findIndex((other) => other.danger !== true);
  return (
    <DialogShell
      open={open}
      priority="confirm"
      focus={cancel}
      title={title}
      aria-label={accessibleText(title)}
      onCancel={onCancel}
      actions={
        <>
          <button ref={cancel} type="button" className="button" autoFocus onClick={onCancel}>
            <Trans>Cancel</Trans>
          </button>
          {choices.map((choice, index) => (
            <button
              key={choice.label}
              type="button"
              className={choice.danger === true ? 'button is-danger' : index === primary ? 'button is-primary' : 'button'}
              onClick={choice.onChoose}
            >
              {choice.label}
            </button>
          ))}
        </>
      }
    >
      {children}
    </DialogShell>
  );
}
