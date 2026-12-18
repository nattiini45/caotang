/**
 * What a coherence review reads and what it may cost, before the writer approves it (coherence.md §5.3,
 * §7 tool 16): the documents with their token estimates, the calls each stage makes at most, the cap
 * on findings, and the first prompt. The review changes no text, so the card says only what it will read.
 * One of the plan card's step previews, chosen by `step-preview.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { plural, t } from '@lingui/core/macro';
import type { ReactNode } from 'react';

import { isolate } from '@caotang/i18n';

import { costLineOf, type ReviewPreviewView } from '../../../../app/plan-preview.js';
import { formatCount } from '../../../shared.js';
import { UserText } from '../../../../i18n/UserText.js';
import type { PlanStepCost } from '../types.js';

/**
 * What a coherence review reads and what it may cost, before the writer approves it (coherence.md §5.3, §7 tool 16): the
 * documents with their token estimates, the calls each stage makes at most, the cap on findings, and the first prompt. The
 * review changes no text, so the card says only what it will read.
 */
export function ReviewPreviewBlock({ view, cost }: { view: ReviewPreviewView; cost?: PlanStepCost }): ReactNode {
  useLingui();
  const documents = view.documents.length;
  const extractCalls = view.extractCalls;
  const verifyCalls = view.verifyCallsAtMost;
  const tokens = formatCount(view.totalTokensAtMost);
  const findings = formatCount(view.maxFindings);
  // Shown only when the profile has a price (coherence.md §5.3): the same line a prompt's cost gets, with the bound the plan states.
  const line = costLineOf(cost);
  return (
    <figure className="plan-draft" aria-label={t`What this review reads`}>
      <figcaption><Trans>What this review reads, shown before approval</Trans></figcaption>
      <p>
        {t({
          message: `${plural(documents, { one: '# document', other: '# documents' })}: ${plural(extractCalls, { one: '# extraction call', other: '# extraction calls' })}, and at most ${plural(verifyCalls, { one: '# verification call', other: '# verification calls' })}, about ${tokens} tokens at most. Up to ${findings} findings are recorded in the inbox.`,
          comment: 'A coherence review plan summary. tokens and findings are formatted counts; each count is pluralised.',
        })}
      </p>
      {line !== undefined ? <p className="context-cost">{line}</p> : null}
      {view.overGuard ? (
        <p className="status-line is-error" role="status">
          <Trans>This scope is over the document guard, so approve it only if you mean the whole of it.</Trans>
        </p>
      ) : null}
      <ul>
        {view.documents.map((doc, index) => (
          <li key={`${doc.title}:${index}`}>
            <strong><UserText value={doc.title} /></strong>{' '}
            {doc.truncated
              ? t({ message: `(about ${{ tokens: formatCount(doc.tokens) }} tokens, cut to fit the budget)`, comment: 'A document the review reads; the value is a formatted token count.' })
              : t({ message: `(about ${{ tokens: formatCount(doc.tokens) }} tokens)`, comment: 'A document the review reads; the value is a formatted token count.' })}
            {doc.left.length > 0 ? ` ${t({ message: `Left out of its prompt: ${{ names: isolate(doc.left.join(', ')) }}`, comment: 'Names of codex entries or blocks the prompt budget left out; the value is writer content.' })}` : ''}
          </li>
        ))}
      </ul>
      <details>
        <summary><Trans>The first prompt the review sends</Trans></summary>
        <pre className="plan-prompt">{view.prompt}</pre>
      </details>
    </figure>
  );
}
