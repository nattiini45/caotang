/**
 * The Findings tab's model-review sections: the queued background review preview with its Queue this
 * review action, the review plan with its cost and Start the review, the running card, and the
 * cancelled, partial, failed and complete outcomes. Composed by `components/FindingsPanel.tsx`.
 */
/* lingui-set comment="Counts describe findings, citations, documents or model calls. Dates are formatted timestamps. Titles, evidence, errors and model notes are supplied values, not translated prose." */

import type { MouseEvent, ReactNode, RefObject } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import { formatCount } from '../shared.js';
import { isolate } from '@caotang/i18n';
import type { ReviewPlan } from '@caotang/coherence';
import type { StepCost } from '@caotang/harness';
import type { ReviewState } from '../../app/coherence-review-state.js';
import { formatUsd } from '../../app/plan-preview.js';
import { panelState } from '../../app/panel-state.js';
import type { QueuedReviewPreview } from '../../app/queued-review.js';
import { UserText } from '../../i18n/UserText.js';
import { PanelGlyph as Icon } from '../panel-glyph.js';
import { QueuedReviewDetails } from '../QueuedReviewDetails.js';

/** The preview of a background review the agent is ready to queue, with its cancel and queue actions. */
export function QueuedReviewPlan({ preview, cancelling, submitting, busy, headingRef, onCancel, onQueue }: {
  readonly preview: QueuedReviewPreview;
  readonly cancelling: boolean;
  readonly submitting: boolean;
  readonly busy: boolean;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly onCancel: (event: MouseEvent<HTMLElement>) => void;
  readonly onQueue: (event: MouseEvent<HTMLElement>) => void;
}): ReactNode {
  useLingui();
  return (
    <section className="findings-plan" aria-label={t`The queued model review plan`} data-testid="queued-review-plan">
      <h3 ref={headingRef} tabIndex={-1} className="findings-section-title"><Trans>Approve a background review</Trans></h3>
      <QueuedReviewDetails preview={preview} />
      {cancelling ? <p className="field-note" role="status"><Trans>Cancelling the queue request. Waiting for its save to settle.</Trans></p> : null}
      <div className="finding-actions">
        <Button className="button is-quiet" disabled={busy || cancelling} focusableWhenDisabled={cancelling} pendingAnnouncement="" onClick={onCancel}>{submitting ? t`Cancel queue request` : t`Cancel this preview`}</Button>
        <Button className="button is-primary" data-agent-confirm={t`Sends the shown documents to the Background model and records its findings.`} disabled={busy || cancelling} pendingAnnouncement={t`Queuing the review`} onClick={onQueue}><Trans>Queue this review</Trans></Button>
      </div>
    </section>
  );
}

/** The model review plan: what it reads, what it costs, its first prompt and Start the review. */
export function ModelReviewPlan({ plan, documentCount, extractCalls, cost, costDetail, scanBusy, onCancel, onStart }: {
  readonly plan: ReviewPlan;
  readonly documentCount: number;
  readonly extractCalls: number;
  readonly cost: number | undefined;
  readonly costDetail: StepCost | undefined;
  readonly scanBusy: boolean;
  readonly onCancel: () => void;
  readonly onStart: () => void;
}): ReactNode {
  useLingui();
  return (
    <section className="findings-plan" aria-label={t`The model review plan`} data-testid="review-plan">
      <h3 className="findings-section-title"><Trans>Model review plan</Trans></h3>
      <p className="finding-message">{t`Reads ${plural(documentCount, { one: '# document', other: '# documents' })}: ${{ titles: plan.documents.map((doc) => isolate(doc.title)).join(', ') }}.`}</p>
      <p className="field-note">
        {t`About ${plural(extractCalls, { one: '# model call', other: '# model calls' })} to read them, then up to ${{ verifyCalls: plan.estimate.verifyCallsAtMost }} to check the pairs they raise; about ${{ tokens: formatCount(plan.estimate.totalTokensAtMost) }} tokens at most (an estimate).`}
        {cost === undefined ? null : <> {costDetail?.includesThinking === true
          ? t`About ${{ cost: formatUsd(cost) }} for the whole plan, including thinking, at this profile’s prices.`
          : t`About ${{ cost: formatUsd(cost) }} for the whole plan, at this profile’s prices.`}</>}
      </p>
      {plan.documents.some((doc) => doc.truncated || doc.codexDropped.length > 0 || doc.storyDropped.length > 0) ? <p className="field-note"><Trans>Some text did not fit the budget and is left out of the prompt: the longest passages are cut, and the least important codex entries and earlier scenes are dropped first.</Trans></p> : null}
      {plan.overGuard ? <p className="form-message is-error" role="alert"><Trans>This scope is over the 20-document guard. Approving the plan approves reading all of it.</Trans></p> : null}
      <details className="findings-prompt"><summary><Trans>The first prompt the model reads</Trans></summary><pre>{plan.promptPreview}</pre></details>
      <div className="finding-actions">
        <button type="button" className="button is-quiet" onClick={onCancel}><Trans>Cancel</Trans></button>
        <Button className="button is-primary" onClick={onStart} disabled={scanBusy}><Trans>Start the review</Trans></Button>
      </div>
    </section>
  );
}

/** The card a writer sees while the model review runs. */
export function ReviewRunning({ stopRequested, completedCalls, onStop }: {
  readonly stopRequested: boolean;
  readonly completedCalls: number;
  readonly onStop: () => void;
}): ReactNode {
  useLingui();
  return (
    <section className="findings-plan" aria-label={t`The model review in progress`} data-testid="review-running" {...panelState('loading')}>
      <Icon name="loading" label={t`Review in progress`} />
      <p className="finding-message" role="status"><Trans>Reviewing with the model. This can take a while, and the findings appear here when it is done.</Trans></p>
      <p className="field-note">{plural(completedCalls, { one: '# model call completed.', other: '# model calls completed.' })}</p>
      <div className="finding-actions"><button type="button" className="button" disabled={stopRequested} onClick={onStop}><Trans>Stop the review</Trans></button></div>
    </section>
  );
}

/** The outcome of a model review: stopped, partial, failed, or complete. */
export function ReviewOutcome({ review }: { readonly review: ReviewState }): ReactNode {
  useLingui();
  const outcome = 'outcome' in review ? review.outcome : undefined;
  const added = outcome?.added ?? 0;
  if (review.kind === 'cancelled') {
    return (
      <section className="findings-plan" role="status" data-testid="review-outcome" {...panelState('partial')}>
        <h3 className="findings-section-title"><Trans>The model review was stopped.</Trans></h3>
        <p>{t`${plural(added, { one: '# finding', other: '# findings' })} kept. Start another review when you are ready.`}</p>
      </section>
    );
  }
  if (review.kind === 'partial') {
    return (
      <section className="form-message is-error" role="alert" data-testid="review-outcome" {...panelState('partial')}>
        <Icon name="error" label={t`Check stopped`} />
        <h3 className="findings-section-title"><Trans>The model review is partial.</Trans></h3>
        <p>{t`${plural(added, { one: '# finding', other: '# findings' })} kept.`}</p>
        {review.outcome.notes.map((note, index) => <p key={index} className="field-note"><UserText value={note} /></p>)}
        <p><Trans>Run a scan or start another review to try again. Any findings already recorded are kept below.</Trans></p>
      </section>
    );
  }
  if (review.kind === 'failed') {
    return (
      <div className="form-message is-error" role="alert" data-testid="review-outcome" {...panelState('error')}>
        <Icon name="error" label={t`Check stopped`} />
        <p>{t`The model review did not run: ${{ error: review.message }}`}</p>
        <p><Trans>Run a scan or start another review to try again. Any findings already recorded are kept below.</Trans></p>
      </div>
    );
  }
  if (review.kind === 'idle' && outcome !== undefined) {
    return <p role="status" data-testid="review-outcome">{t`The model review is complete: ${plural(added, { one: '# finding', other: '# findings' })} added or updated.`}</p>;
  }
  return null;
}
