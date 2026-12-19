/**
 * The plan card's action row: Review changes, Approve (twice when an external step sends project text),
 * accept-cut, retry or read the timeline again, and Cancel — each offered only in the state that makes
 * it possible. Composed by `components/PlanCard.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import type { RefObject, ReactNode } from 'react';

import { MODEL_BACKED_TOOLS, type Decision, type PlanCardView, type PlanStepView } from '@caotang/harness';

export function PlanActions({
  auto,
  card,
  pending,
  live,
  held,
  approvable,
  refused,
  needsSecond,
  armed,
  replyCutOnly,
  retryable,
  showReview,
  reviewButtonRef,
  onReview,
  onApprove,
  onDecide,
}: {
  readonly auto: boolean;
  readonly card: PlanCardView;
  readonly pending: readonly PlanStepView[];
  readonly live: boolean;
  readonly held: string | null;
  readonly approvable: boolean;
  readonly refused: string | undefined;
  readonly needsSecond: boolean;
  readonly armed: boolean;
  readonly replyCutOnly: boolean;
  readonly retryable: boolean;
  readonly showReview: boolean;
  readonly reviewButtonRef: RefObject<HTMLButtonElement | null>;
  readonly onReview: () => void;
  readonly onApprove: () => void;
  readonly onDecide: (decision: Decision) => void;
}): ReactNode {
  useLingui();
  return (
    <div className="plan-actions" hidden={auto}>
      {showReview ? (
        <button type="button" className="button" ref={reviewButtonRef} onClick={onReview} data-testid="review-changes">
          {t`Review changes`}
        </button>
      ) : null}
      <button type="button" className="button is-primary" disabled={!approvable} onClick={onApprove}>
        {needsSecond && armed ? t`Click again to send this text` : card.kind === 'confirm' ? t`Approve` : t`Approve plan`}
      </button>
      {!approvable && refused !== undefined ? (
        <p className="plan-notice is-warn plan-approve-reason" role="status">
          {refused}
        </p>
      ) : null}
      {card.canAcceptCut ? (
        <button
          type="button"
          className="button"
          disabled={!live || held !== null}
          onClick={() => onDecide({ action: 'approve', acceptTruncated: true })}
        >
          {replyCutOnly ? t`Approve the plan as it is` : t`Approve and keep the cut text`}
        </button>
      ) : null}
      {retryable ? (
        <button type="button" className="button" disabled={!live} onClick={() => onDecide({ action: 'retry' })}>
          {pending.every((step) => step.tool === 'timeline.edit' || !MODEL_BACKED_TOOLS.has(step.tool)) ? <Trans>Read the timeline again</Trans> : <Trans>Retry draft</Trans>}
        </button>
      ) : null}
      <button type="button" className="button is-quiet" disabled={!live} onClick={() => onDecide({ action: 'cancel' })}>
        <Trans>Cancel</Trans>
      </button>
    </div>
  );
}
