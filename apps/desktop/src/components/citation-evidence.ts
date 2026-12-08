/**
 * The occurrence scan the Citation evidence picker shows (sources-and-evidence.md §5.3): every occurrence of
 * the citation's quote in the projection's joined text, in page order, each with the line it sits on and one
 * line of context before and after. The scan is the exact-quote scan in the joined form — the form the
 * citation's own span counts in — so what the picker lists is what the §3.2 ladder counted.
 *
 * Line attribution is exact whenever per-line whitespace collapsing composes with the join — in practice
 * always, since extraction lines carry no leading or trailing whitespace. When it does not (a whitespace-only
 * line, a boundary run), the join the lines produce and the projection's own joined form disagree, and the
 * occurrence simply carries no context lines rather than a wrong one.
 */

import { joined, type ReadingProjection } from '@caotang/sources';

/** How many occurrences the picker lists before it says "showing 20 of N occurrences" (§5.3). */
export const PICKER_SHOWN_CAP = 20;

export interface EvidenceOccurrence {
  /** The page as the reader counts it, 1-based. */
  readonly page: number;
  /** The occurrence's first character in the page's joined projection text. */
  readonly from: number;
  /** One past its last character. */
  readonly to: number;
  /** The line the occurrence starts on, whitespace collapsed, when attribution is exact. */
  readonly line?: string;
  /** The line before it, when there is one. */
  readonly before?: string;
  /** The line after it, when there is one. */
  readonly after?: string;
}

interface LineSpans {
  readonly text: string;
  readonly spans: readonly { readonly start: number; readonly end: number }[];
}

/**
 * The page's joined text with each line's span in it, or undefined when per-line collapsing does not compose
 * with the join — the boundary cases above. Composed incorrectly rather than not at all would put the wrong
 * line beside an occurrence, so the check is the projection's own `joined` against the reconstruction.
 */
function spansOfLines(lines: readonly string[]): LineSpans | undefined {
  const collapsed = lines.map((line) => line.replace(/\s+/gu, ' ').trim().normalize('NFC'));
  const text = collapsed.join(' ');
  // The projection's joined form collapses after the join and does not trim line ends; the reconstruction
  // must answer exactly it, or the attribution is unsafe.
  if (text !== joined(lines)) {
    const untrimmed = lines.map((line) => line.replace(/\s+/gu, ' ').normalize('NFC'));
    const rejoined = untrimmed.join(' ').replace(/\s+/gu, ' ').normalize('NFC');
    if (rejoined !== joined(lines)) return undefined;
    // Fall through with the untrimmed reconstruction: the join matched after a whole-string collapse,
    // so offsets are computed against the same single-pass collapse.
    return spansOfJoined(lines, rejoined);
  }
  const spans: { start: number; end: number }[] = [];
  let at = 0;
  for (const line of collapsed) {
    spans.push({ start: at, end: at + line.length });
    at += line.length + 1;
  }
  return { text, spans };
}

/** Single-pass reconstruction mirroring the projection's collapse, tracking line ownership exactly. */
function spansOfJoined(lines: readonly string[], text: string): LineSpans {
  const spans: { start: number; end: number }[] = [];
  let at = 0;
  for (const line of lines) {
    const collapsed = line.replace(/\s+/gu, ' ').normalize('NFC');
    spans.push({ start: at, end: at + collapsed.length });
    at += collapsed.length + 1;
  }
  return { text, spans };
}

function occurrencesOf(text: string, quote: string): number[] {
  const out: number[] = [];
  if (quote === '') return out;
  let at = text.indexOf(quote);
  while (at !== -1) {
    out.push(at);
    at = text.indexOf(quote, at + 1);
  }
  return out;
}

/** Every occurrence of the quote in the projection, in page order — the picker's list before its cap. */
export function occurrencesInProjection(projection: ReadingProjection, quote: string): readonly EvidenceOccurrence[] {
  const hits: EvidenceOccurrence[] = [];
  for (const [index, page] of (projection.pages ?? []).entries()) {
    const lines = page.lines;
    const spans = spansOfLines(lines);
    const text = spans?.text ?? joined(lines);
    for (const from of occurrencesOf(text, quote)) {
      if (spans === undefined) {
        hits.push({ page: index + 1, from, to: from + quote.length });
        continue;
      }
      // The occurrence sits on the line its first character belongs to; the join space counts as the line
      // before it, so a hit at a boundary still attributes somewhere.
      const chosen = spans.spans.findIndex((span, index) => from >= span.start && from < (index === spans.spans.length - 1 ? span.end : span.end + 1));
      const context = chosen === -1 ? {} : {
        line: lines[chosen],
        ...(chosen === 0 ? {} : { before: lines[chosen - 1] }),
        ...(chosen >= lines.length - 1 ? {} : { after: lines[chosen + 1] }),
      };
      hits.push({ page: index + 1, from, to: from + quote.length, ...context });
    }
  }
  return hits;
}
