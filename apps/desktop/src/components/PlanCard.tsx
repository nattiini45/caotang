/**
 * A plan card (agent-harness §2): the steps a turn asks to run, editable before the user approves them. Each change the user
 * makes is one `edit` decision, which the loop applies, checks and shows again, so the card on the screen is always the card
 * the loop holds. The loop shows the card again after every decision, and each showing is read afresh, so a value the loop
 * refused comes back as the card holds it. The one-step confirm card is the same card with one step.
 *
 * A step that has run is shown as done and cannot be changed (agent-harness §7). A step that has not run can have its expectation
 * and params edited, and the loop's preflight checks each edit again before the card is shown (agent-harness §2). A drafted step
 * is drafted again after an edit (agent-harness §8). A card whose preflight refused a step can be edited or cancelled, but not
 * approved. A drafted scene is approved only once its
 * draft has been on screen in its scene (agent-harness §8); a draft that is not on screen now is written out in its step. The
 * prompt behind each step is one click away (context-assembly §5).
 *
 * A card also says what the writer should check (issue #54): that the turn read text from outside before it, what an external step would
 * send of the project, and what the scan found in its arguments. A step that quotes the project needs a second click on Approve.
 *
 * This file is the card's composition: its heading and state, the steps, the caution and notices, the cost line, the action row
 * and the review dialog. The step row, its fields and its previews live under `agent/plan/`.
 */

import { useRef, useState, type ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import {
  MODEL_BACKED_TOOLS,
  type Decision,
  type PlanCardView,
  type PlanEdit,
} from '@caotang/harness';
import type { ProjectState } from '@caotang/store';

import type { ProjectSession } from '../app/session.js';
import type { DraftCheck } from '../app/agent-model.js';
import { formatUsd, planCostOf, refusalReasonOf } from '../app/plan-preview.js';
import { accessibleText } from '../i18n/accessible-text.js';
import { editsForLeftOut, reviewOffered } from '../app/review-model.js';
import { ReviewDialog } from './ReviewDialog.js';
import { CautionNotes } from './agent/plan/caution-notes.js';
import { PlanActions } from './agent/plan/plan-actions.js';
import { StepRow } from './agent/plan/step-row.js';
import type { TranscriptionRouteChoice } from './agent/plan/types.js';
import './plan-card.css';

export type { TranscriptionRouteChoice } from './agent/plan/types.js';

/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

export interface PlanCardProps {
  readonly card: PlanCardView;
  /** The loop is waiting for this card's decision. Only then are the controls live. */
  readonly live: boolean;
  /** The drafted scenes of the card and what they need before approval, while the loop waits for the decision; `null` otherwise. */
  readonly drafts: DraftCheck | null;
  /** The project the card acts on, which names what a step's preview refers to (a codex attachment, a restructure's place). */
  readonly project: ProjectState;
  /** Supplies real thumbnails to a transcription preview; headless card tests may omit it and show page names. */
  readonly session?: ProjectSession;
  /** The configured choices for an explicitly selected second transcription route. */
  readonly transcriptionRoutes?: readonly TranscriptionRouteChoice[];
  /** The project's pictures by asset id, as their file names: a codex step's visual references are named by these (video-prompt-pack §3). */
  readonly pictureNames: ReadonlyMap<string, string>;
  readonly onDecide: (decision: Decision) => void;
  /** Keys (`${stepIndex}`) already read in the review view at this card revision, for the list's Reviewed state. */
  readonly reviewedInDialog?: ReadonlySet<number>;
  /** The review view showed a step's diff (issue #75); the controller counts it as previewed. */
  readonly onReviewedInDialog?: (stepIndex: number) => void;
  /** The mode's policy approved this card, so the writer was not asked (agent-harness §4). */
  readonly auto?: boolean;
}

/** A card's heading: the one-step card, or the plan with the steps still to run. */
export function planHeading(card: PlanCardView): string {
  const count = card.steps.filter((step) => step.status !== 'done').length;
  return card.kind === 'confirm' ? t`One step to confirm` : plural(count, { one: 'Plan, # step', other: 'Plan, # steps' });
}

export function PlanCard({ card, live, drafts, project, session, transcriptionRoutes = [], pictureNames, onDecide, reviewedInDialog, onReviewedInDialog, auto = false }: PlanCardProps): ReactNode {
  useLingui();
  const pending = card.steps.filter((step) => step.status !== 'done');
  // A retry drafts again the steps the loop drafts (agent-harness §8); a step with no draft is not one of them.
  const retryable = pending.some((step) => MODEL_BACKED_TOOLS.has(step.tool));
  const heading = planHeading(card);
  const edit = (edits: PlanEdit[]): void => onDecide({ action: 'edit', edits });
  const held = live ? (drafts?.blocked ?? null) : null;
  const approvable = live && card.approvable && held === null;
  // A refused step is why Approve is off, and its reason is the preflight's own words (plan-preview.ts `refusalReasonOf`).
  const refused = refusalReasonOf(card.steps);
  // The planner's reply was cut though its calls arrived whole (issue #97): the plan, not only a draft, is what may be short.
  const replyCut = card.replyCut === true;
  const replyCutOnly = replyCut && !pending.some((step) => step.cut);
  const caution = card.caution;
  // A step that sends project text out asks twice: the first click arms the button for this showing of the card, the second approves.
  const showing = `${card.id}:${card.revision}`;
  const [armedFor, setArmedFor] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const reviewButtonRef = useRef<HTMLButtonElement>(null);
  // Done reviewing returns focus to the button that opened the dialog, so the keyboard writer lands
  // where they were rather than at the top of the card.
  const closeReview = (): void => {
    setReviewOpen(false);
    requestAnimationFrame(() => reviewButtonRef.current?.focus());
  };
  const showReview = live && reviewOffered(card);
  // The list's Reviewed state, keyed as the items are: the controller tracks step indexes, the items key by origin.
  const reviewedKeys = new Set(
    [...(reviewedInDialog ?? [])]
      .map((stepIndex) => card.steps[stepIndex]?.origin)
      .filter((origin): origin is number => typeof origin === 'number')
      .map((origin) => `${origin}`),
  );
  const leaveOut = (keys: readonly string[]): void => {
    setReviewOpen(false);
    edit(editsForLeftOut(card, new Set(keys)));
  };
  const needsSecond = live && caution?.requiresSecondClick === true;
  const armed = armedFor === showing;
  const approve = (): void => {
    if (needsSecond && !armed) setArmedFor(showing);
    else onDecide({ action: 'approve' });
  };
  // The window check and the estimate are the prompt's own (context-assembly §5, §7), read from each step's preview.
  const windowWarnings = card.steps.flatMap((step) => {
    const warning = step.context?.window?.warning;
    return warning === undefined ? [] : [warning];
  });
  // A step's cost is its prompt's, or a coherence review's own estimate (coherence.md §5.3) when the step stages a review.
  const planCost = planCostOf(card.steps.map((step) => step.context?.cost?.totalUsd ?? step.cost?.totalUsd));

  return (
    <section className={`plan-card is-${card.kind}${live ? ' is-live' : ''}`} aria-label={accessibleText(heading)} data-testid="plan-card">
      <header className="plan-head">
        <h3>{heading}</h3>
        {live ? <span className="plan-state"><Trans>Waiting for you</Trans></span> : <span className="plan-state">{auto ? t`Approved as shown` : card.approvable ? t`Ready` : t`Not ready`}</span>}
      </header>

      <ol className="plan-steps" aria-label={t`Steps`}>
        {card.steps.map((step) => (
          <StepRow
            key={step.origin}
            step={step}
            live={live && step.status !== 'done'}
            draft={drafts?.steps.find((entry) => entry.index === step.index)}
            project={project}
            session={session}
            transcriptionRoutes={transcriptionRoutes}
            pictureNames={pictureNames}
            onEdit={edit}
            last={card.steps.length - 1}
          />
        ))}
      </ol>

      {caution === undefined ? null : <CautionNotes caution={caution} />}
      {card.steps.some((step) => (step.contextOverrides?.include?.length ?? 0) + (step.contextOverrides?.exclude?.length ?? 0) > 0)
        ? <p className="plan-notice"><Trans>Pins and leave-outs stay with this request when it runs in the background.</Trans></p>
        : null}
      {card.notice !== undefined ? (
        <p className="plan-notice" role="status">
          {card.notice}
        </p>
      ) : null}
      {held !== null ? (
        <p className="plan-notice" role="status">
          {held}
        </p>
      ) : null}
      {windowWarnings.map((warning, index) => (
        <p key={`${index}:${warning}`} className="plan-notice is-warn" role="status">
          {warning}
        </p>
      ))}
      {replyCut ? (
        <p className="plan-notice is-warn" role="status">
          <Trans>The model’s reply was cut off, so this plan may be missing steps.</Trans>
        </p>
      ) : null}
      {planCost !== undefined ? <p className="plan-cost">{t`About ${{ cost: formatUsd(planCost) }} for the whole plan, at this profile’s prices.`}</p> : null}

      {/* A card the mode approved has nothing left to decide. In Modern's window a settled card shows none either (companion.css). */}
      <PlanActions
        auto={auto}
        card={card}
        pending={pending}
        live={live}
        held={held}
        approvable={approvable}
        refused={refused}
        needsSecond={needsSecond}
        armed={armed}
        replyCutOnly={replyCutOnly}
        retryable={retryable}
        showReview={showReview}
        reviewButtonRef={reviewButtonRef}
        onReview={() => setReviewOpen(true)}
        onApprove={approve}
        onDecide={onDecide}
      />
      {reviewOpen ? (
        <ReviewDialog
          card={card}
          reviewed={reviewedKeys}
          onReviewed={(stepIndex) => onReviewedInDialog?.(stepIndex)}
          onLeaveOut={leaveOut}
          onClose={closeReview}
        />
      ) : null}
    </section>
  );
}
