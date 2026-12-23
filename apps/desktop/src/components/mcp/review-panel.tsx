/**
 * The review of a changed tool list (server-card.tsx): the full descriptions of the tools, what was removed since the last
 * review, the catalog review and the approve button. An approval records the list's fingerprint; a refusal is shown beside the
 * button.
 */
/* lingui-set comment="MCP servers. Interpolated values: name and names are text the writer or a server supplied; reason is a failure message; count is a number." */
import { accessibleText } from '../../i18n/accessible-text.js';
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';
import type { McpServerConfig, ReviewCard } from '@caotang/mcp-client';

import type { McpApp } from '../../app/mcp.js';
import { reviewHeading, reviewSummary, toolStatusLabel } from '../../app/mcp-model.js';
import { CatalogReview } from '../McpCatalog.js';
import { FormMessage } from './form-message.js';

export function ReviewPanel({
  mcp,
  server,
  review,
  onChanged,
}: {
  mcp: McpApp;
  server: McpServerConfig;
  review: ReviewCard;
  onChanged: () => void;
}): ReactNode {
  useLingui();
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [busy, setBusy] = useState(false);
  const approve = async (): Promise<void> => {
    setBusy(true);
    const outcome = await mcp.client.approveReview(server.key, review.fingerprint);
    if (outcome.ok) setMessage({ text: reviewHeading(review).approved, tone: 'info' });
    else setMessage({ text: outcome.error, tone: 'error' });
    setBusy(false);
    onChanged();
  };
  return (
    <section className="mcp-review" aria-label={accessibleText(t`Review of ${{ name: isolate(server.name) }}`)} data-testid="mcp-review">
      <h5>{reviewHeading(review).title}</h5>
      <p className="field-note">{reviewSummary(review)}</p>
      <ul className="mcp-review-tools">
        {review.tools.map((tool) => (
          <li key={tool.qualifiedName} data-tool-review={tool.toolName}>
            <p>
              <code>{tool.toolName}</code> <span className={`mcp-pin is-${tool.status}`}>{toolStatusLabel(tool.status, true)}</span>
            </p>
            <pre className="mcp-description" aria-label={accessibleText(t`Full description of ${{ name: isolate(tool.toolName) }}`)}>
              {tool.description === '' ? t`(no description from the server)` : tool.description}
            </pre>
          </li>
        ))}
      </ul>
      {review.removed.length > 0 ? (
        <p className="field-note">
          {t`Removed since the last review: ${{ names: isolate(review.removed.map((removed) => removed.toolName).join(', ')) }}.`}
        </p>
      ) : null}
      <CatalogReview review={review} />
      <button type="button" className="button is-primary" disabled={busy} onClick={() => void approve()}>
        {reviewHeading(review).approve}
      </button>
      <FormMessage message={message} />
    </section>
  );
}
