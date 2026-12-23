/**
 * The plan card's words about the turn and its external steps (issue #54): what the agent read before
 * the plan, what an external step would send of the project, and what the scan found in its arguments.
 * Information only: nothing here stops a step. Rendered by `components/PlanCard.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import type { ReactNode } from 'react';

import type { PlanCardView } from '@caotang/harness';

/** The card's words about the turn and its external steps (issue #54). Information only: nothing here stops a step. */
export function CautionNotes({ caution }: { caution: NonNullable<PlanCardView['caution']> }): ReactNode {
  useLingui();
  return (
    <div className="plan-caution" data-testid="plan-caution">
      {caution.lead === undefined ? null : (
        <p className="plan-notice is-warn" role="status" data-testid="plan-caution-lead">
          {caution.lead}
        </p>
      )}
      {caution.followsUntrusted.length === 0 ? null : (
        <p className="plan-notice is-warn" role="status" data-testid="plan-caution-taint">
          <Trans>This comes after the agent read text from {{ sources: caution.followsUntrusted.join(', ') }}. Check that it is what you asked for.</Trans>
        </p>
      )}
      {caution.quotes.map((quote) => (
        <p key={`${quote.nodeId}:${quote.argPath}:${quote.step ?? 0}`} className="plan-notice is-warn" role="status" data-testid="plan-caution-quote">
          {quote.step === undefined ? t`The call` : t`Step ${{ step: quote.step }}`} <Trans>sends</Trans> {quote.words} <Trans>words in a row from</Trans> “{quote.title}” ({quote.argPath}). <Trans>Approve asks twice.</Trans>
        </p>
      ))}
      {caution.hits.length === 0 ? null : (
        <p className="plan-notice is-warn" role="status" data-testid="plan-caution-hits">
          <Trans>Text in a step reads like instructions to an AI: {{ hits: caution.hits.map((hit) => `“${hit.excerpt}”`).join(', ') }}</Trans>
        </p>
      )}
    </div>
  );
}
