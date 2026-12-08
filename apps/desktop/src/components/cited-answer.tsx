/* lingui-set comment="Interpolated values: number is a citation chip number, title a source title, page a source page." */
/**
 * The cited answer of sources-and-evidence.md §5.2: the panel renders a turn's citations from the records its report
 * carries, never by parsing the answer's prose for evidence. A `c_…` token the prose carries becomes a numbered chip
 * only when a record of that id exists — a token the prose invented stays plain text, so the claim and the evidence
 * cannot drift apart: the evidence is a record the tool wrote, not a pattern in the answer.
 *
 * The chip replaces the id where the model put it; the model is told to cite at the end of a sentence or a paragraph,
 * so the chip lands there. Hovering or focusing the chip shows the passage, and activating it opens the reader at the
 * page. Under the answer, the Sources strip lists every citation of the turn with its source, page and first line —
 * including one the answer never referenced, since the record exists either way.
 *
 * Nothing here reads the artifact filesystem: the passage the chip shows is the record's own quote, stored verbatim
 * when the citation was written. Re-verification against a moved projection (the `drifted` and `missing` states of
 * §5.2) is the retext ladder's slice; no mutation path moves a citation's text yet.
 */

import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import './cited-answer.css';
import { Trans } from '@lingui/react/macro';
import { UserText } from '../i18n/UserText.js';
import { formatCount } from '../i18n/locale.js';

/** The citation shape a turn's report carries — the harness's CitationRecord, redeclared so the component tree needs no harness import. */
export interface ReportCitation {
  readonly id: string;
  readonly sourceId: string;
  readonly page: number;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly status: 'verified';
}

export type AnswerSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'citation'; readonly citation: ReportCitation };

/**
 * The answer split into plain text and citation references. A `c_N` token becomes a citation segment only when a
 * record of exactly that id exists; anything else — an invented id, a mention in prose — stays text untouched.
 */
export function splitCitedAnswer(text: string, citations: readonly ReportCitation[]): AnswerSegment[] {
  const byId = new Map(citations.map((citation) => [citation.id, citation]));
  const segments: AnswerSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(/\bc_\d+\b/gu)) {
    const citation = byId.get(match[0]);
    if (citation === undefined) continue;
    if (match.index > last) segments.push({ kind: 'text', text: text.slice(last, match.index) });
    segments.push({ kind: 'citation', citation });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: 'text', text: text.slice(last) });
  return segments;
}

/**
 * The chip numbers of one answer: order of first appearance in the text, so the writer reads [1], [2], … as they
 * read. A citation the answer never references follows in the order the turn recorded it, so the strip can list it.
 */
export function citationNumbering(text: string, citations: readonly ReportCitation[]): ReadonlyMap<string, number> {
  const numbering = new Map<string, number>();
  const byId = new Map(citations.map((citation) => [citation.id, citation]));
  let next = 1;
  for (const match of text.matchAll(/\bc_\d+\b/gu)) {
    const id = match[0];
    if (!byId.has(id) || numbering.has(id)) continue;
    numbering.set(id, next);
    next += 1;
  }
  for (const citation of citations) {
    if (!numbering.has(citation.id)) {
      numbering.set(citation.id, next);
      next += 1;
    }
  }
  return numbering;
}

/** The quote's first line as the strip shows it, whitespace collapsed. */
export function firstLineOf(quote: string): string {
  return (quote.split('\n', 1)[0] ?? '').replace(/\s+/gu, ' ').trim();
}

function CitationChip({ citation, number, title, onOpen }: {
  readonly citation: ReportCitation;
  readonly number: number;
  readonly title: string;
  readonly onOpen?: (citation: ReportCitation) => void;
}): ReactNode {
  useLingui();
  const label = t`Citation ${{ number }}: ${{ title }}, page ${{ page: formatCount(citation.page) }}`;
  return (
    <span className="citation-chip-wrap">
      <button
        type="button"
        className="citation-chip"
        data-testid={`citation-chip-${citation.id}`}
        aria-label={label}
        {...(onOpen === undefined ? {} : { onClick: () => onOpen(citation) })}
      >
        [{number}]
      </button>
      <span className="citation-passage" role="note">
        <UserText value={citation.quote} />
      </span>
    </span>
  );
}

/**
 * The answer's text with its citations rendered as chips, and the Sources strip under it. `titleOf` names a source
 * by its shelf id; an unknown id renders as the id itself, since a citation of a source no longer on the shelf is
 * still what the turn wrote. The strip is a list, one tab stop per row, and choosing a row opens the passage.
 */
export function CitedAnswer({ text, citations, titleOf, onOpen }: {
  readonly text: string;
  readonly citations: readonly ReportCitation[];
  readonly titleOf: (sourceId: string) => string;
  readonly onOpen?: (citation: ReportCitation) => void;
}): ReactNode {
  useLingui();
  const numbering = citationNumbering(text, citations);
  const segments = splitCitedAnswer(text, citations);
  return (
    <>
      <p className="agent-report-text">
        {segments.map((segment, index) => segment.kind === 'text'
          ? <span key={index}>{segment.text}</span>
          : <CitationChip key={segment.citation.id} citation={segment.citation} number={numbering.get(segment.citation.id) ?? 0} title={titleOf(segment.citation.sourceId)} onOpen={onOpen} />)}
      </p>
      <ol className="citation-strip" aria-label={t`Sources cited in this answer`} data-testid="citation-strip">
        {citations.map((citation) => {
          const firstLine = firstLineOf(citation.quote);
          return (
            <li key={citation.id}>
              <button
                type="button"
                className="button is-quiet citation-strip-row"
                data-testid={`citation-strip-${citation.id}`}
                {...(onOpen === undefined ? {} : { onClick: () => onOpen(citation) })}
              >
                [{numbering.get(citation.id) ?? 0}] <UserText value={titleOf(citation.sourceId)} /> · {t`page ${{ page: formatCount(citation.page) }}`}{firstLine === '' ? null : <> · <UserText value={`“${firstLine.length > 60 ? `${firstLine.slice(0, 59)}…` : firstLine}”`} /></>}
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** The line a citationless answer carries (§5.2): a result, not an error. Rendered only when the shelf has sources at all. */
export function CitesNothingLine(): ReactNode {
  useLingui();
  return (
    <p className="muted agent-report-meta" data-testid="cites-nothing">
      <Trans>This answer cites nothing on the shelf.</Trans>
    </p>
  );
}
