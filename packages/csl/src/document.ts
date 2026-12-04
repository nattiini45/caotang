/**
 * The document pass (csl.md §12): every citation in a document rendered against one style, which is where CSL's
 * document-level rules live — `citation-number` for a numeric style, `position` (`ibid`, `subsequent`) for a note style,
 * `year-suffix` disambiguation, the bibliography's sort, and `subsequent-author-substitute`.
 */

import { textOf, type Piece } from './run.js';
import { namesKey } from './names.js';
import { localeSetFor, type LocaleSet, type LocaleSources } from './locale-set.js';
import { decorateCluster, renderBibliographyEntry, renderCitation, renderCitationBody, sortEntries, type CitationOf, type Position } from './processor.js';
import { termOf } from './locale-set.js';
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

function renderOptions(style: Style, locale: string | undefined, locales: LocaleSources | undefined) {
  return { style, ...(locales !== undefined ? { locales } : {}), ...(locale !== undefined ? { locale } : {}) };
}

/** Render a document: every citation, then its bibliography. */
export function renderDocument(style: Style, requests: readonly CitationRequest[], options: DocumentOptions = {}): DocumentRender {
  const locale = options.locale ?? style.defaultLocale;
  const set: LocaleSet = localeSetFor(locale, style.locales, options.locales);
  const render = renderOptions(style, locale, options.locales);

  const numbers = citationNumbers(style, requests, locale, options.locales);
  const yearSuffixes = disambiguate(style, requests, numbers, render);

  const citations: RenderedCitation[] = [];
  const firstNotes = new Map<string, number>();
  const lastNotes = new Map<string, number>();
  const nearNoteDistance = Number(style.citation.options['near-note-distance'] ?? '5');
  let previous: CitationRequest | undefined;
  for (const request of requests) {
    const position: Position = style.class === 'note' ? positionOf(request, previous, lastNotes, nearNoteDistance) : 'first';
    if (request.note !== undefined && !firstNotes.has(request.item.id)) firstNotes.set(request.item.id, request.note);
    const citation: CitationOf = {
      item: request.item,
      position,
      ...(request.locator !== undefined ? { locator: request.locator } : {}),
      ...(request.locatorLabel !== undefined ? { locatorLabel: request.locatorLabel } : {}),
      ...(request.prefix !== undefined ? { prefix: request.prefix } : {}),
      ...(request.suffix !== undefined ? { suffix: request.suffix } : {}),
      ...(request.suppressAuthor === true ? { suppressAuthor: true } : {}),
      ...(numbers.has(request.item.id) ? { number: numbers.get(request.item.id) } : {}),
      ...(yearSuffixes.has(request.item.id) ? { yearSuffix: yearSuffixes.get(request.item.id) } : {}),
      // A citation the pass disambiguated is the one `disambiguate="true"` branches render for.
      ...(yearSuffixes.has(request.item.id) ? { disambiguate: true } : {}),
      ...(firstNotes.has(request.item.id) ? { firstNoteNumber: firstNotes.get(request.item.id) } : {}),
    };
    citations.push({
      pieces: renderCitationBody(citation, render),
      position,
      ...(citation.number !== undefined ? { number: citation.number } : {}),
      ...(citation.yearSuffix !== undefined ? { yearSuffix: citation.yearSuffix } : {}),
    });
    if (request.note !== undefined) lastNotes.set(request.item.id, request.note);
    previous = request;
  }

  return {
    citations: asClusters(style, requests, citations, set),
    bibliography: renderBibliography(style, requests, render, numbers),
    locale: set.tag,
    fellBack: set.fellBack,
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
function asClusters(style: Style, requests: readonly CitationRequest[], citations: readonly RenderedCitation[], set: LocaleSet): RenderedCitation[] {
  const out: RenderedCitation[] = [];
  const quotes = { open: termOf(set, 'open-quote')?.single ?? '\u201c', close: termOf(set, 'close-quote')?.single ?? '\u201d' };
  for (let i = 0; i < requests.length; i += 1) {
    const request = requests[i];
    const citation = citations[i];
    if (request === undefined || citation === undefined) continue;
    const cluster = request.cluster;
    const group = [citation];
    let j = i + 1;
    if (cluster !== undefined) {
      while (j < requests.length && requests[j]?.cluster === cluster) {
        const next = citations[j];
        if (next !== undefined) group.push(next);
        j += 1;
      }
    }
    const pieces = decorateCluster(style, group.map((member) => [...member.pieces]), quotes);
    group.forEach((member, index) => {
      out.push(index === 0 ? { ...member, pieces } : { ...member, pieces: [] });
    });
    i = j - 1;
  }
  return out;
}

/**
 * The `citation-number` of every item. A style whose `cs:citation` sorts draws the numbers from that order; a style that
 * does not numbers items in the order they are first cited. CSL assigns numbers per entry, not per citation.
 */
function citationNumbers(style: Style, requests: readonly CitationRequest[], locale: string | undefined, locales: LocaleSources | undefined): Map<string, number> {
  const numbers = new Map<string, number>();
  if (style.citation.sort.length > 0) {
    const sorted = sortEntries(requests.map((request) => ({ item: request.item, value: request.item.id })), style.citation, style, locale, locales ?? {});
    for (const entry of sorted) if (!numbers.has(entry.item.id)) numbers.set(entry.item.id, numbers.size + 1);
    return numbers;
  }
  for (const request of requests) if (!numbers.has(request.item.id)) numbers.set(request.item.id, numbers.size + 1);
  return numbers;
}

function renderBibliography(style: Style, requests: readonly CitationRequest[], render: ReturnType<typeof renderOptions>, numbers: ReadonlyMap<string, number>): RenderedEntry[] {
  const bibliography = style.bibliography;
  if (bibliography === undefined) return [];
  const unique = new Map<string, CslItem>();
  for (const request of requests) if (!unique.has(request.item.id)) unique.set(request.item.id, request.item);
  const sorted = sortEntries([...unique.values()].map((item) => ({ item, value: item })), bibliography, style, render.locale, render.locales ?? {}, numbers);
  const substitute = bibliography.options['subsequent-author-substitute'];
  const out: RenderedEntry[] = [];
  let previousAuthors = '';
  for (const entry of sorted) {
    // Two different authors can render the same short form (`Example`), so the comparison is of the names themselves.
    const authors = namesKey(entry.item.names['author']);
    let pieces = renderBibliographyEntry(entry.item, { ...render }).pieces;
    if (substitute !== undefined && substitute !== '' && authors !== '[]' && authors !== '' && authors === previousAuthors) {
      // The dash stands where the author names would, not in front of the whole entry.
      pieces = renderBibliographyEntry(entry.item, { ...render, authorSubstitute: substitute }).pieces;
    }
    previousAuthors = authors;
    out.push({ item: entry.item, pieces });
  }
  return out;
}

/**
 * `year-suffix` disambiguation for `disambiguate-add-year-suffix`: items whose rendered citation is identical without a
 * suffix take `a`, `b`, … in the order the bibliography lists them. A style that also asks for names or given names to be
 * added still gets the suffix, which is what makes the common case distinct.
 */
function disambiguate(style: Style, requests: readonly CitationRequest[], numbers: ReadonlyMap<string, number>, render: ReturnType<typeof renderOptions>): Map<string, string> {
  const out = new Map<string, string>();
  if (style.citation.options['disambiguate-add-year-suffix'] !== 'true') return out;
  const unique = new Map<string, CslItem>();
  for (const request of requests) if (!unique.has(request.item.id)) unique.set(request.item.id, request.item);
  const keys = new Map<string, string[]>();
  for (const item of unique.values()) {
    const citation: CitationOf = { item, position: 'first', ...(numbers.has(item.id) ? { number: numbers.get(item.id) } : {}) };
    const key = textOf(renderCitation(citation, render).pieces);
    const group = keys.get(key);
    if (group === undefined) keys.set(key, [item.id]);
    else group.push(item.id);
  }
  const order = style.bibliography === undefined
    ? [...unique.keys()]
    : sortEntries([...unique.values()].map((item) => ({ item, value: item.id })), style.bibliography, style, render.locale, render.locales ?? {}, numbers).map((e) => e.item.id);
  const place = new Map(order.map((id, index) => [id, index]));
  for (const group of keys.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => (place.get(a) ?? 0) - (place.get(b) ?? 0));
    sorted.forEach((id, index) => out.set(id, suffixFor(index)));
  }
  return out;
}
