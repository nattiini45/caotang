/**
 * The document pass (csl.md §12): every citation in a document rendered against one style, which is where CSL's
 * document-level rules live — `citation-number` for a numeric style, `position` (`ibid`, `subsequent`) for a note style,
 * `year-suffix` disambiguation, the bibliography's sort, and `subsequent-author-substitute`.
 */

import { textOf, type Piece } from './run.js';
import { namesKey } from './names.js';
import type { LocaleSources } from './locale-set.js';
import { clusterQuotes, decorateCluster, renderBibliographyEntry, renderCitation, renderCitationBody, renderContextFor, sortItems, type CitationOf, type Position, type RenderContext } from './processor.js';
import type { CslItem } from './item.js';
import type { Style } from './style.js';

/** One citation the document makes, in reading order. */
export interface CitationRequest {
  readonly item: CslItem;
  readonly locator?: string;
  readonly locatorLabel?: string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly suppressAuthor?: boolean;
  /** The note this citation sits in, for a note style. Absent for an in-text style. */
  readonly note?: number;
  /** Which bracket holds this citation: consecutive requests with the same value are one cluster (`[@a; @b]`). Defaults to one each. */
  readonly cluster?: number;
}

export interface RenderedCitation {
  readonly pieces: readonly Piece[];
  /** The position the document pass worked out, so a caller can show or log it. */
  readonly position: Position;
  readonly number?: number;
  readonly yearSuffix?: string;
}

export interface RenderedEntry {
  readonly item: CslItem;
  readonly pieces: readonly Piece[];
}

export interface DocumentRender {
  readonly citations: readonly RenderedCitation[];
  readonly bibliography: readonly RenderedEntry[];
  /** The locale the document rendered in, and whether the language asked for was shipped. */
  readonly locale: string;
  readonly fellBack: boolean;
  /** Citation options the style sets that this engine does not apply, so a compile log can name them (csl.md §12). */
  readonly unsupported: readonly string[];
}

export interface DocumentOptions {
  readonly locales?: LocaleSources;
  readonly locale?: string;
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** CSL's `year-suffix` sequence: a…z, then aa, ab, … */
function suffixFor(index: number): string {
  let n = index;
  let out = '';
  for (;;) {
    out = (LETTERS[n % 26] ?? 'a') + out;
    n = Math.floor(n / 26) - 1;
    if (n < 0) break;
  }
  return out;
}

/**
 * The `position` of a citation, from the ones before it: `ibid` when the same item follows itself with the same locator,
 * `ibid-with-locator` when the locator differs, `near-note` when the item was cited within the style's `near-note-distance`
 * notes (CSL's default 5), and `subsequent` for any other repeat. `first` otherwise.
 */
function positionOf(citation: CitationRequest, previous: CitationRequest | undefined, lastNote: ReadonlyMap<string, number>, nearNoteDistance: number): Position {
  if (previous !== undefined && previous.item.id === citation.item.id) {
    return previous.locator === citation.locator ? 'ibid' : 'ibid-with-locator';
  }
  const earlier = lastNote.get(citation.item.id);
  if (earlier === undefined) return 'first';
  if (citation.note !== undefined && citation.note - earlier <= nearNoteDistance) return 'near-note';
  return 'subsequent';
}

/** Every item the requests cite, once each, in first-cited order. */
function uniqueItems(requests: readonly CitationRequest[]): CslItem[] {
  const unique = new Map<string, CslItem>();
  for (const request of requests) if (!unique.has(request.item.id)) unique.set(request.item.id, request.item);
  return [...unique.values()];
}

/** Render a document: every citation, then its bibliography. */
export function renderDocument(style: Style, requests: readonly CitationRequest[], options: DocumentOptions = {}): DocumentRender {
  const render = renderContextFor(style, options.locale, options.locales);
  const items = uniqueItems(requests);
  const numbers = citationNumbers(style, requests, render);
  const yearSuffixes = disambiguate(style, items, numbers, render);

  const citations: RenderedCitation[] = [];
  const firstNotes = new Map<string, number>();
  const lastNotes = new Map<string, number>();
  const nearNoteDistance = Number(style.citation.options['near-note-distance'] ?? '5');
  let previous: CitationRequest | undefined;
  for (const request of requests) {
    const id = request.item.id;
    const position: Position = style.class === 'note' ? positionOf(request, previous, lastNotes, nearNoteDistance) : 'first';
    if (request.note !== undefined && !firstNotes.has(id)) firstNotes.set(id, request.note);
    const citation: CitationOf = {
      item: request.item,
      position,
      locator: request.locator,
      locatorLabel: request.locatorLabel,
      prefix: request.prefix,
      suffix: request.suffix,
      suppressAuthor: request.suppressAuthor,
      number: numbers.get(id),
      yearSuffix: yearSuffixes.get(id),
      // A citation the pass disambiguated is the one `disambiguate="true"` branches render for.
      disambiguate: yearSuffixes.has(id),
      firstNoteNumber: firstNotes.get(id),
    };
    citations.push({
      pieces: renderCitationBody(citation, render),
      position,
      ...(citation.number !== undefined ? { number: citation.number } : {}),
      ...(citation.yearSuffix !== undefined ? { yearSuffix: citation.yearSuffix } : {}),
    });
    if (request.note !== undefined) lastNotes.set(id, request.note);
    previous = request;
  }

  return {
    citations: asClusters(render, requests, citations),
    bibliography: renderBibliography(style, items, render, numbers),
    locale: render.locales.tag,
    fellBack: render.locales.fellBack,
    unsupported: unsupportedOptions(style),
  };
}

/** The citation options CSL 1.0.2 defines that this engine reads but does not apply, refused by name elsewhere. */
const UNAPPLIED = ['disambiguate-add-names', 'disambiguate-add-givenname', 'collapse'] as const;

function unsupportedOptions(style: Style): string[] {
  const out: string[] = [];
  for (const option of UNAPPLIED) {
    const value = style.citation.options[option];
    if (value === undefined || value === 'false') continue;
    out.push(`${option}="${value}"`);
  }
  return out;
}

/**
 * The citations grouped into the brackets they came from: consecutive requests sharing a `cluster` are one cluster, joined
 * by the layout's delimiter and wrapped in the layout's affixes, as CSL renders `(Author, 2020; Other, 2021)`.
 */
function asClusters(render: RenderContext, requests: readonly CitationRequest[], citations: readonly RenderedCitation[]): RenderedCitation[] {
  const out: RenderedCitation[] = [];
  const quotes = clusterQuotes(render.locales);
  let start = 0;
  while (start < citations.length) {
    const cluster = requests[start]?.cluster;
    let end = start + 1;
    while (cluster !== undefined && end < citations.length && requests[end]?.cluster === cluster) end += 1;
    const group = citations.slice(start, end);
    const pieces = decorateCluster(render.style, group.map((member) => [...member.pieces]), quotes);
    group.forEach((member, index) => out.push({ ...member, pieces: index === 0 ? pieces : [] }));
    start = end;
  }
  return out;
}

/**
 * The `citation-number` of every item. A style whose `cs:citation` sorts draws the numbers from that order; a style that
 * does not numbers items in the order they are first cited. CSL assigns numbers per entry, not per citation.
 */
function citationNumbers(style: Style, requests: readonly CitationRequest[], render: RenderContext): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const item of sortItems(requests.map((request) => request.item), style.citation, render)) {
    if (!numbers.has(item.id)) numbers.set(item.id, numbers.size + 1);
  }
  return numbers;
}

function renderBibliography(style: Style, items: readonly CslItem[], render: RenderContext, numbers: ReadonlyMap<string, number>): RenderedEntry[] {
  const bibliography = style.bibliography;
  if (bibliography === undefined) return [];
  const substitute = bibliography.options['subsequent-author-substitute'];
  let previousAuthors = '';
  return sortItems(items, bibliography, render, numbers).map((item) => {
    // Two different authors can render the same short form (`Example`), so the comparison is of the names themselves.
    const authors = namesKey(item.names['author']);
    const repeated = substitute !== undefined && substitute !== '' && authors !== '[]' && authors !== '' && authors === previousAuthors;
    previousAuthors = authors;
    // The dash stands where the author names would, not in front of the whole entry.
    return { item, pieces: renderBibliographyEntry(item, render, repeated ? substitute : undefined) };
  });
}

/**
 * `year-suffix` disambiguation for `disambiguate-add-year-suffix`: items whose rendered citation is identical without a
 * suffix take `a`, `b`, … in the order the bibliography lists them. A style that also asks for names or given names to be
 * added still gets the suffix, which is what makes the common case distinct.
 */
function disambiguate(style: Style, items: readonly CslItem[], numbers: ReadonlyMap<string, number>, render: RenderContext): Map<string, string> {
  const out = new Map<string, string>();
  if (style.citation.options['disambiguate-add-year-suffix'] !== 'true') return out;
  const keys = new Map<string, string[]>();
  for (const item of items) {
    const key = textOf(renderCitation({ item, position: 'first', number: numbers.get(item.id) }, render));
    keys.set(key, [...(keys.get(key) ?? []), item.id]);
  }
  const order = style.bibliography === undefined ? items : sortItems(items, style.bibliography, render, numbers);
  const place = new Map(order.map((item, index) => [item.id, index]));
  for (const group of keys.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => (place.get(a) ?? 0) - (place.get(b) ?? 0));
    sorted.forEach((id, index) => out.set(id, suffixFor(index)));
  }
  return out;
}
