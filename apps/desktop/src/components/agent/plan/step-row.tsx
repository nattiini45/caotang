/**
 * One step on the plan card: its number, tool, risk, status and badges, the controls that reorder or drop
 * it, its expected effect, its params, hook notes and rewrite, and its preview. The status words are a
 * table keyed by the step's status. Rendered by `components/PlanCard.tsx`, with fields from
 * `step-fields.tsx` and previews from `previews/step-preview.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import type { ReactNode } from 'react';

import { MODEL_BACKED_TOOLS, RESOLVE_BADGE, refusalSentence, wordDiff, type PlanEdit, type PlanStepView } from '@caotang/harness';
import type { ProjectState } from '@caotang/store';

import type { ProjectSession } from '../../../app/session.js';
import { proposedByWords, type DraftedStep } from '../../../app/agent-model.js';
import { chooseContext } from '../../../app/context-choices.js';
import { stepPreviewOf } from '../../../app/plan-preview.js';
import { UserText } from '../../../i18n/UserText.js';
import { formatCount, ModernFold } from '../../shared.js';
import { PromptPreview } from '../../PromptPreview.js';
import type { TranscriptionRouteChoice } from './types.js';
import { ExpectField, ParamFields } from './step-fields.js';
import { StepPreviewBlock } from './previews/step-preview.js';

const STEP_STATUS_WORDS: Readonly<Record<PlanStepView['status'], string>> = {
  get ready() { return t`Ready`; },
  get deferred() { return t`Waits for an earlier step`; },
  get refused() { return t`Refused`; },
  get done() { return t`Done`; },
};

export function StepRow({
  step,
  live,
  draft,
  project,
  session,
  transcriptionRoutes,
  pictureNames,
  onEdit,
  last,
}: {
  step: PlanStepView;
  live: boolean;
  draft: DraftedStep | undefined;
  project: ProjectState;
  session: ProjectSession | undefined;
  transcriptionRoutes: readonly TranscriptionRouteChoice[];
  pictureNames: ReadonlyMap<string, string>;
  onEdit: (edits: PlanEdit[]) => void;
  last: number;
}): ReactNode {
  useLingui();
  const number = step.index + 1;
  const done = step.status === 'done';
  const shownHere = draft?.draft ?? null;
  const draftWords = shownHere?.words ?? 0;
  const preview = stepPreviewOf(step.tool, step.preview, project, pictureNames);
  return (
    <li className={`plan-step is-${step.status}`} data-tool={step.tool} data-step={number}>
      <div className="plan-step-head">
        <span className="plan-step-number">{number}</span>
        <code className="plan-step-tool">{step.tool}</code>
        <span className={`badge is-risk-${step.risk.replace(/[^a-z]+/g, '-')}`} title={t`Risk`}>
          {step.risk}
        </span>
        <span className={`plan-step-status is-${step.status}`}>{STEP_STATUS_WORDS[step.status]}</span>
        {step.badges.includes(RESOLVE_BADGE) ? (
          <span className="badge is-warn" title={t`A step this one reads was changed; it is looked up again when this step runs`}>
            {t`will re-resolve at execution`}
          </span>
        ) : null}
        {step.stale ? (
          <span className="badge is-warn" title={t`The card cannot be approved until this step is checked again`}>
            {step.tool === 'timeline.edit' ? t`Proposed against earlier days or parts` : MODEL_BACKED_TOOLS.has(step.tool) ? t`Drafted against an earlier text` : t`Changed since it was checked`}
          </span>
        ) : null}
        {step.cut ? <span className="badge is-warn"><Trans>Cut at the output limit</Trans></span> : null}
        {proposedByWords(step) === undefined ? null : (
          <span className="badge" title={t`A delegated agent proposed this step as it stands. It is in your plan, and it only runs if you approve the plan.`}>
            {proposedByWords(step)}
          </span>
        )}
        {!done ? (
          <span className="plan-step-controls">
            <button
              type="button"
              className="button is-quiet"
              disabled={!live || step.index === 0}
              aria-label={t`Move step ${number} up`}
              onClick={() => onEdit([{ op: 'reorder', from: step.index, to: step.index - 1 }])}
            >
              ↑
            </button>
            <button
              type="button"
              className="button is-quiet"
              disabled={!live || step.index === last}
              aria-label={t`Move step ${number} down`}
              onClick={() => onEdit([{ op: 'reorder', from: step.index, to: step.index + 1 }])}
            >
              ↓
            </button>
            <button
              type="button"
              className="button is-quiet is-danger"
              disabled={!live}
              aria-label={t`Drop step ${number}`}
              onClick={() => onEdit([{ op: 'drop', index: step.index }])}
            >
              <Trans>Drop</Trans>
            </button>
          </span>
        ) : null}
      </div>

      <ExpectField step={step} live={live} onEdit={onEdit} />

      {step.error !== undefined ? <p className="plan-step-error">{refusalSentence(step.error.message, step.error.correctiveHint)}</p> : null}

      {/* A hook that warned about the step (hooks.md §3): the step can still be approved, and the hook's words are here. */}
      {(step.hooks ?? []).map((run) =>
        run.decision.action === 'warn' ? (
          <p key={`${run.hookId}:${run.event}`} className="plan-step-hook">
            <Trans>Hook “{{ name: run.name }}”:</Trans> {run.decision.reason}
          </p>
        ) : null,
      )}

      {step.hookRewrite === undefined ? null : <HookRewriteBlock rewrite={step.hookRewrite} awaitingApproval={live && !done} />}

      {/* Modern folds a step's raw parameters under "Arguments" (#363), as a tool call's are. */}
      {done ? null : (
        <ModernFold label={t`Arguments`} className="plan-step-edit">
          <ParamFields step={step} live={live} onEdit={onEdit} />
        </ModernFold>
      )}

      {preview !== undefined ? (
        <StepPreviewBlock
          view={preview}
          cost={step.cost}
          step={step}
          live={live}
          session={session}
          transcriptionRoutes={transcriptionRoutes}
          onEdit={onEdit}
        />
      ) : null}

      {shownHere !== null && draft !== undefined && !draft.onScreen ? (
        <figure className="plan-draft" aria-label={t`Draft for step ${number}`}>
          <figcaption>
            {shownHere.cut
              ? <Trans>Draft for “<UserText value={draft.title} />”, {draftWords} words, cut off at the output limit. It is not on screen in its scene now, so it is shown here.</Trans>
              : <Trans>Draft for “<UserText value={draft.title} />”, {draftWords} words. It is not on screen in its scene now, so it is shown here.</Trans>}
          </figcaption>
          <p>{shownHere.text}</p>
        </figure>
      ) : null}

      {step.modelHooks === undefined ? null : (
        <div className="context-preview">
          <p><Trans>These checks use your Background provider. They can send text from this step.</Trans></p>
          <ul className="context-reasons" aria-label={t`Model hook prompt estimates`}>
            {step.modelHooks.map((hook) => {
              const promptTokens = formatCount(hook.promptTokens);
              const outputTokens = formatCount(hook.outputTokens);
              return <li key={hook.id}>{hook.event === 'tool.before'
                ? <Trans><UserText value={hook.name} /> before this step: about {promptTokens} tokens in, up to {outputTokens} out.</Trans>
                : <Trans><UserText value={hook.name} /> after this step: about {promptTokens} tokens in, up to {outputTokens} out.</Trans>}</li>;
            })}
          </ul>
        </div>
      )}
      {step.context !== undefined ? <PromptPreview context={step.context} pinned={step.contextOverrides?.include}
        onExclude={!live ? undefined : (ref) => onEdit([{ op: 'context', index: step.index, overrides: chooseContext(step.contextOverrides ?? {}, ref, 'exclude') }])}
        onRestore={!live ? undefined : (ref) => onEdit([{ op: 'context', index: step.index, overrides: chooseContext(step.contextOverrides ?? {}, ref, 'remove') }])} /> : null}
    </li>
  );
}

function HookRewriteBlock({ rewrite, awaitingApproval }: { rewrite: NonNullable<PlanStepView['hookRewrite']>; awaitingApproval: boolean }): ReactNode {
  const { after } = rewrite;
  const segments = wordDiff(rewrite.before, after);
  return (
    <figure className="plan-draft plan-hook-rewrite" aria-label={t`Model hook rewrite`} data-field={rewrite.field}>
      <figcaption>{rewrite.edited === true
        ? <Trans>You edited the text after the model hook “<UserText value={rewrite.name} />” proposed a rewrite.</Trans>
        : <Trans>The model hook “<UserText value={rewrite.name} />” proposed a rewrite.</Trans>}
        {awaitingApproval ? <> <Trans>You need to approve the rewrite yourself, even in Auto mode.</Trans></> : null}
      </figcaption>
      <dl className="notes-diff">
        <dt><Trans>Original text</Trans></dt>
        <dd dir="auto">{segments.map((segment, index) => segment.kind === 'removed' ? <del key={index}>{segment.text}</del> : segment.kind === 'same' ? segment.text : null)}</dd>
        <dt><Trans>Text to apply</Trans></dt>
        <dd dir="auto">{after === '' ? <Trans>No text. This clears the field.</Trans> : segments.map((segment, index) => segment.kind === 'added' ? <ins key={index}>{segment.text}</ins> : segment.kind === 'same' ? segment.text : null)}</dd>
      </dl>
    </figure>
  );
}
