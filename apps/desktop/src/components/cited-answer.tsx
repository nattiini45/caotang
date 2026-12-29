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
 * when the citation was written. Whether the citation still verifies against the projection the shelf holds now is
 * derived outside this file (`citation-status.ts`) and passed in as `statusOf`: a chip whose citation no longer
 * verifies carries the state as a word and a warning glyph, never colour alone, and a drifted quote the writer asks
 * to see is shown beside the current text's nearest match, so the difference is visible rather than asserted.
 */

import { useRef, useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import './cited-answer.css';
import { Trans } from '@lingui/react/macro';
import { UserText } from '../i18n/UserText.js';
import { formatCount } from '../i18n/locale.js';
import type { CitationStatus } from '@caotang/sources';
import type { CitationDisplay } from './citation-status.js';

/** The citation shape a turn's report carries — the harness's CitationRecord, redeclared so the component tree needs no harness import. */
export type ReportCitation = {
  readonly id: string;
  readonly sourceId: string;
  readonly start: number;
  readonly end: number;
  readonly quote: string;
  readonly status: CitationStatus;
} & ({ readonly page: number } | { readonly block: string });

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

/** The citation's unverified state as the chip's word for it, or undefined when it still verifies (§5.2: the word, never colour alone). */
export function citationStateWord(display: CitationDisplay | undefined): 'drifted' | 'missing' | 'moved' | 'ambiguous' | undefined {
  return display === undefined || display.state === 'verified' ? undefined : display.state;
}

function CitationChip({ citation, number, title, onOpen, display, onCardShow, onCardHide }: {
  readonly citation: ReportCitation;
  readonly number: number;
  readonly title: string;
  readonly onOpen?: (citation: ReportCitation) => void;
  readonly display?: CitationDisplay;
  readonly onCardShow: (id: string) => void;
  readonly onCardHide: () => void;
}): ReactNode {
  useLingui();
  const word = citationStateWord(display);
  const stateText = word === 'drifted' ? t`drifted` : word === 'missing' ? t`missing` : word === 'moved' ? t`moved` : word === 'ambiguous' ? t`ambiguous` : undefined;
  const position = 'page' in citation
    ? t`Citation ${{ number }}: ${{ title }}, page ${{ page: formatCount(citation.page) }}`
    : t`Citation ${{ number }}: ${{ title }}, block ${{ block: citation.block.replace(/^b_/u, '') }}`;
  const label = stateText === undefined
    ? position
    : t`${{ position }} — ${{ state: stateText }}`;
  return (
    <span className="citation-chip-wrap">
      <button
        type="button"
        className="citation-chip"
        data-testid={`citation-chip-${citation.id}`}
        aria-label={label}
        {...(word === undefined ? {} : { 'data-citation-state': word })}
        {...(onOpen === undefined ? {} : { onClick: () => onOpen(citation) })}
        onMouseEnter={() => onCardShow(citation.id)}
        onMouseLeave={onCardHide}
        onFocus={() => onCardShow(citation.id)}
        onBlur={onCardHide}
      >
        [{number}]{stateText === undefined ? null : <> ⚠ {stateText}</>}
      </button>
    </span>
  );
}

function CitationPassageCard({ citation, display, onCardShow, onCardHide }: {
  readonly citation: ReportCitation;
  readonly display?: CitationDisplay;
  readonly onCardShow: (id: string) => void;
  readonly onCardHide: () => void;
}): ReactNode {
  return (
    <span className="citation-passage" role="note" data-no-scroll-follow data-testid={`citation-passage-${citation.id}`} onMouseEnter={() => onCardShow(citation.id)} onMouseLeave={onCardHide}>
      <UserText value={citation.quote} />
      {display?.state !== 'drifted' || display.nearest === undefined ? null : (
        <span className="citation-nearest">
          <Trans>Nearest match in the current text:</Trans>{' '}<UserText value={display.nearest} />
        </span>
      )}
    </span>
  );
}

/**
 * The answer's text with its citations rendered as chips, and the Sources strip under it. `titleOf` names a source
 * by its shelf id; an unknown id renders as the id itself, since a citation of a source no longer on the shelf is
 * still what the turn wrote. The strip is a list, one tab stop per row, and choosing a row opens the passage.
 */
export function CitedAnswer({ text, citations, titleOf, onOpen, statusOf }: {
  readonly text: string;
  readonly citations: readonly ReportCitation[];
  readonly titleOf: (sourceId: string) => string;
  readonly onOpen?: (citation: ReportCitation) => void;
  /** The citation's derived state against the projection the shelf holds now; absent until the derivation lands. */
  readonly statusOf?: (citation: ReportCitation) => CitationDisplay | undefined;
}): ReactNode {
  useLingui();
  const numbering = citationNumbering(text, citations);
  const segments = splitCitedAnswer(text, citations);
  // The passage card renders in normal flow between the prose and the strip, so an open card pushes the strip
  // down and can never cover it — wherever the chip sits in the answer. A short close delay lets the pointer
  // travel from the chip to the card; focus moves cleanly because the card carries nothing focusable.
  const [openCard, setOpenCard] = useState<string | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showCard = (id: string): void => {
    clearTimeout(closeTimer.current);
    setOpenCard(id);
  };
  const hideCard = (): void => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpenCard(null), 120);
  };
  const openCitation = openCard === null ? undefined : citations.find((citation) => citation.id === openCard);
  return (
    <>
      <p className="agent-report-text cited-answer-text">
        {segments.map((segment, index) => segment.kind === 'text'
          ? <span key={index}>{segment.text}</span>
          : <CitationChip key={segment.citation.id} citation={segment.citation} number={numbering.get(segment.citation.id) ?? 0} title={titleOf(segment.citation.sourceId)} onOpen={onOpen} onCardShow={showCard} onCardHide={hideCard} {...(statusOf === undefined ? {} : { display: statusOf(segment.citation) })} />)}
      </p>
      {openCitation === undefined ? null : (
        <CitationPassageCard
          citation={openCitation}
          {...(statusOf === undefined ? {} : { display: statusOf(openCitation) })}
          onCardShow={showCard}
          onCardHide={hideCard}
        />
      )}
      <ol className="citation-strip" aria-label={t`Sources cited in this answer`} data-testid="citation-strip">
        {citations.map((citation) => {
          const firstLine = firstLineOf(citation.quote);
          const word = citationStateWord(statusOf?.(citation));
          return (
            <li key={citation.id}>
              <button
                type="button"
                className="button is-quiet citation-strip-row"
                data-testid={`citation-strip-${citation.id}`}
                {...(word === undefined ? {} : { 'data-citation-state': word })}
                {...(onOpen === undefined ? {} : { onClick: () => onOpen(citation) })}
              >
                [{numbering.get(citation.id) ?? 0}] <UserText value={titleOf(citation.sourceId)} /> · {'page' in citation ? t`page ${{ page: formatCount(citation.page) }}` : t`block ${{ block: citation.block.replace(/^b_/u, '') }}`}{firstLine === '' ? null : <> · <UserText value={`“${firstLine.length > 60 ? `${firstLine.slice(0, 59)}…` : firstLine}”`} /></>}
                {word === undefined ? null : <> · ⚠ {word === 'drifted' ? t`drifted` : word === 'missing' ? t`missing` : word === 'moved' ? t`moved` : t`ambiguous`}</>}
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
