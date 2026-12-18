/**
 * The transcription schedule and both provider routes, shown before any image is sent (pictures.md §8.4):
 * the page thumbnails, the batch plan, the two routes and their prices, the optional second route picker
 * and the warnings. One of the plan card's step previews, chosen by `step-preview.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { plural, t } from '@lingui/core/macro';
import type { ReactNode } from 'react';

import type { PlanEdit, PlanStepView } from '@caotang/harness';

import type { ProjectSession } from '../../../../app/session.js';
import { usePictureThumb } from '../../../../media/picture-hooks.js';
import { accessibleText } from '../../../../i18n/accessible-text.js';
import { formatCount } from '../../../shared.js';
import { costLineOf, type TranscriptionPreviewView } from '../../../../app/plan-preview.js';
import { UserText } from '../../../../i18n/UserText.js';
import type { TranscriptionRouteChoice } from '../types.js';

function TranscriptionThumbnail({ session, assetId, title }: { session: ProjectSession | undefined; assetId: string; title: string }): ReactNode {
  if (session === undefined) return <span className="transcription-thumb-name"><UserText value={title} /></span>;
  return <TranscriptionThumbnailImage session={session} assetId={assetId} title={title} />;
}

function TranscriptionThumbnailImage({ session, assetId, title }: { session: ProjectSession; assetId: string; title: string }): ReactNode {
  const record = (session.state.manifest.assets ?? []).find((candidate) => candidate.id === assetId);
  const image = usePictureThumb(session, record, record !== undefined, session.assetsVersion());
  return (
    <figure className="transcription-thumb">
      {image.url === null ? <span className="transcription-thumb-placeholder" aria-hidden="true" /> : <img src={image.url} alt={accessibleText(title)} />}
      <figcaption><UserText value={title} lang={session.state.manifest.project.language} /></figcaption>
    </figure>
  );
}

/** The transcription schedule and both provider routes, shown before any image is sent (pictures.md §8.4). */
export function TranscriptionPreviewBlock({
  view,
  step,
  live,
  session,
  transcriptionRoutes,
  onEdit,
}: {
  view: TranscriptionPreviewView;
  step: PlanStepView;
  live: boolean;
  session: ProjectSession | undefined;
  transcriptionRoutes: readonly TranscriptionRouteChoice[];
  onEdit: (edits: PlanEdit[]) => void;
}): ReactNode {
  useLingui();
  const selectedRoute = transcriptionRoutes.findIndex(
    (choice) => choice.profileId === view.secondRead?.profileId && (choice.model ?? '') === (view.secondRead.model ?? ''),
  );
  const primaryCost = costLineOf(view.routeCosts.primary);
  const secondCost = costLineOf(view.routeCosts.second);
  const batches = view.batchSizes.join(' + ');
  return (
    <figure className="plan-draft transcription-plan" aria-label={t`Transcription plan`}>
      <figcaption><Trans>Pages and model routes, shown before anything is sent</Trans></figcaption>
      <div className="transcription-thumbs">
        {view.pages.map((page) => <TranscriptionThumbnail key={page.assetId} session={session} assetId={page.assetId} title={page.title} />)}
      </div>
      <p>
        {t({
          message: `${plural({ pageCount: view.pages.length }, { one: '# page', other: '# pages' })} in ${plural({ requestCount: view.batchSizes.length }, { one: '# request', other: '# requests' })} per read (${batches}). Up to ${plural({ maxRequestCount: view.maxRequests }, { one: '# request', other: '# requests' })} if every batch needs single-page retries.`,
          comment: 'A transcription request schedule. batchSizes is a list such as 6 + 1; maxRequests includes second reads and fallback.',
        })}
      </p>
      <p>
        {view.into === 'new-document' ? <Trans>Approved pages become one Research document with source links.</Trans> : <Trans>Approved pages become searchable text on the picture records, with no new document.</Trans>}
        {' '}{t`Language hint: ${{ language: view.language }}.`}
      </p>
      <p><Trans>First read:</Trans> <UserText value={view.routes.primary.label} />{' '}{primaryCost ?? t`No price is listed for this route.`}</p>
      {view.routes.second !== undefined ? <p><Trans>Second read:</Trans> <UserText value={view.routes.second.label} />{' '}{secondCost ?? t`No price is listed for this route.`}</p> : null}
      {live && transcriptionRoutes.length > 0 ? (
        <label className="transcription-second-route">
          <span><Trans>Second read on another vision route</Trans></span>
          <select
            value={selectedRoute < 0 ? (view.secondRead === undefined ? '' : 'missing') : String(selectedRoute)}
            onChange={(event) => {
              const raw = event.target.value;
              if (raw === 'missing') return;
              const index = raw === '' ? -1 : Number(raw);
              const choice = index < 0 ? undefined : transcriptionRoutes[index];
              onEdit([{
                op: 'set',
                index: step.index,
                path: ['params', 'secondRead'],
                value: choice === undefined ? undefined : { profileId: choice.profileId, ...(choice.model === undefined ? {} : { model: choice.model }) },
              }]);
            }}
          >
            {view.secondRead !== undefined && selectedRoute < 0 ? <option value="missing" disabled><Trans>The selected route is no longer configured</Trans></option> : null}
            <option value=""><Trans>No second read</Trans></option>
            {transcriptionRoutes.map((choice, index) => (
              <option key={`${choice.profileId}:${choice.model ?? ''}`} value={String(index)} disabled={!choice.vision}>
                {choice.label}{choice.vision ? '' : ` (${t`no vision`})`}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {view.warnings.includes('large-batch') ? <p className="status-line is-warn" role="status"><Trans>More than 20 pages are selected. Review them in smaller batches if the request budget is tight.</Trans></p> : null}
      {view.warnings.includes('non-english') ? <p className="status-line is-warn" role="status"><Trans>The language hint is not English. Check names and uncertain words carefully; the hint is not a claim about the handwriting.</Trans></p> : null}
      {view.warnings.includes('new-document') ? <p className="status-line is-warn" role="status"><Trans>Some pages already point to an approved transcription document. This run is a new ghost and will not rewrite that document.</Trans></p> : null}
      {view.warnings.includes('searchable') ? <p className="status-line is-warn" role="status"><Trans>Some pages already have searchable transcription text. The previous value is guarded until you approve this review.</Trans></p> : null}
      <p className="context-cost">
        {t`Estimated input ${{ input: formatCount(view.promptTokens) }} tokens and output ${{ output: formatCount(view.outputTokens) }} tokens across the planned reads. Actual provider use may differ.`}
      </p>
    </figure>
  );
}
