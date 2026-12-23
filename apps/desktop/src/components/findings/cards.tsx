/**
 * The Findings tab's cards: a group of citations of one fact and the finding card itself, with its
 * quotes, dismissed reason, note and Dismiss/Fix/Mark fixed actions. Composed by
 * `components/FindingsPanel.tsx`.
 */
/* lingui-set comment="Counts describe findings, citations, documents or model calls. Dates are formatted timestamps. Titles, evidence, errors and model notes are supplied values, not translated prose." */

import { useId, useState, type ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { agentFor } from '../../app/agent-registry.js';
import { FILTER_LABELS, dismissalLabelOf, findingMessageText, quoteIsCurrent, type FindingGroupView, type FindingView, type QuoteView } from '../../app/findings-model.js';
import type { ProjectSession } from '../../app/session.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { renderRef, titleValues } from '../../i18n/render-ref.js';
import { UserText } from '../../i18n/UserText.js';

/** The key a quote is remembered by for its "changed since the scan" note. */
function quoteKey(quote: QuoteView): string {
  return `${quote.docId}:${quote.from}:${quote.to}`;
}

export function FindingGroupCard({ group, stale, setStale, session, onReveal, onDismiss, onStatus, onOpenAgent, onShowOnTimeline }: {
  group: FindingGroupView;
  stale: string | null;
  setStale: (key: string | null) => void;
  session: ProjectSession;
  onReveal: (docId: string, from: number, to: number) => void;
  onDismiss: (finding: FindingView) => void;
  onStatus: (findingId: string, next: 'open' | 'fixed') => void;
  onOpenAgent?: () => void;
  onShowOnTimeline?: (docIds: readonly string[], findingId: string) => void;
}): ReactNode {
  useLingui();
  const heading = group.headingRef === undefined ? group.heading : renderRef(group.headingRef, { userValues: titleValues(group.headingRef) });
  const citations = group.findings.length;
  const docIds = [...new Set(group.findings.flatMap((finding) => finding.quotes.map((quote) => quote.docId)))];
  const firstId = group.findings[0]?.id;
  return (
    <div className="finding-group" role="group" aria-label={accessibleText(heading)} data-group={group.factGroup} tabIndex={-1}>
      <header className="finding-group-head">
        <span className="finding-group-heading">{heading}</span>
        {citations > 1 ? <span className="finding-group-count">{plural(citations, { one: '# citation', other: '# citations' })}</span> : null}
        {onShowOnTimeline !== undefined && firstId !== undefined && docIds.length > 0 ? (
          <button type="button" className="button is-quiet" data-show-on-timeline onClick={() => onShowOnTimeline(docIds, firstId)}>
            <Trans>Show on timeline</Trans>
          </button>
        ) : null}
      </header>
      {group.findings.map((finding) => <FindingCard key={finding.id} finding={finding} stale={stale} setStale={setStale} session={session} onReveal={onReveal} onDismiss={onDismiss} onStatus={onStatus} onOpenAgent={onOpenAgent} />)}
    </div>
  );
}

function startFixWithAgent(session: ProjectSession, findingId: string, onOpenAgent: (() => void) | undefined): string {
  onOpenAgent?.();
  const agent = agentFor(session);
  if (agent === undefined) return t`The agent is not ready for this project yet. Open the agent panel, then try again.`;
  if (agent.snapshot().busy) return t`The agent is busy with another turn. Let it finish, then fix the finding.`;
  void agent.fixFinding(findingId);
  return agent.snapshot().message ?? t`The fix has started in the agent panel. Its outcome shows there.`;
}

function FindingCard({ finding, stale, setStale, session, onReveal, onDismiss, onStatus, onOpenAgent }: {
  finding: FindingView;
  stale: string | null;
  setStale: (key: string | null) => void;
  session: ProjectSession;
  onReveal: (docId: string, from: number, to: number) => void;
  onDismiss: (finding: FindingView) => void;
  onStatus: (findingId: string, next: 'open' | 'fixed') => void;
  onOpenAgent?: () => void;
}): ReactNode {
  useLingui();
  const [fixNote, setFixNote] = useState<string | null>(null);
  const message = findingMessageText(finding);
  const baseId = useId();
  const lang = session.state.manifest.project.language;
  const redetected = finding.redetected;
  return (
    <article className="finding" data-finding={finding.id} data-status={finding.status}>
      <header className="finding-head">
        <span className="finding-type">{finding.typeLabel}</span>
        <span className={`status-chip is-${finding.status}`}>{FILTER_LABELS[finding.status]}</span>
      </header>
      <p className="finding-message">{message}</p>
      {finding.expected !== undefined ? <p className="finding-expected"><Trans>Expected: <UserText value={finding.expected} lang={lang} /></Trans></p> : null}
      {finding.quotes.length > 0 ? (
        <ul className="finding-quotes" aria-label={t`Quoted passages`}>
          {finding.quotes.map((quote, index) => {
            const key = `${finding.id}/${quoteKey(quote)}`;
            const sourceId = `${baseId}-source-${index}`;
            return (
              <li key={key}>
                <button type="button" className="finding-quote" aria-describedby={sourceId} onClick={() => {
                  if (!quoteIsCurrent(session.state, quote)) {
                    setStale(key);
                    return;
                  }
                  setStale(null);
                  onReveal(quote.docId, quote.from, quote.to);
                }}>“<UserText value={quote.quote} lang={lang} />”</button>
                <span className="finding-source" id={sourceId}><UserText value={quote.docTitle} lang={lang} /></span>
                {stale === key ? <p className="field-note" role="status"><Trans>This passage has changed since the scan. Scan again to find it.</Trans></p> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {finding.dismissedReason !== undefined ? <p className="field-note"><Trans>Dismissed as:</Trans> {dismissalLabelOf(finding.dismissedReason)}</p> : null}
      {finding.note !== undefined ? <p className="field-note"><Trans>Note: <UserText value={finding.note} lang={lang} /></Trans></p> : null}
      {redetected > 0 ? <p className="field-note">{t`Found again in ${plural(redetected, { one: '# later run', other: '# later runs' })}.`}</p> : null}
      {fixNote !== null ? <p className="field-note" role="status">{fixNote}</p> : null}
      <footer className="finding-actions">
        {finding.status === 'open' ? <>
          <button type="button" className="button" data-dismiss onClick={() => onDismiss(finding)}><Trans>Dismiss…</Trans></button>
          {finding.fixable ? <button type="button" className="button" onClick={() => setFixNote(startFixWithAgent(session, finding.id, onOpenAgent))}><Trans>Fix with agent</Trans></button> : null}
          <button type="button" className="button is-quiet" onClick={() => onStatus(finding.id, 'fixed')}><Trans>Mark fixed</Trans></button>
        </> : <button type="button" className="button is-quiet" onClick={() => onStatus(finding.id, 'open')}><Trans>Re-open</Trans></button>}
      </footer>
    </article>
  );
}
