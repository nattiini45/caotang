/**
 * The export seam (csl.md §14): turning the codex's `source` entries into CSL-JSON items, resolving a body's `[@key]`s, and
 * rendering the citations and the bibliography a compile writes. A key that no entry answers is a finding, not a silent
 * omission — a thesis with an unresolved citation is a refused compile, and the writer has to be told which key it was.
 */

import { readItems, type CslItem, type CslName } from './item.js';
import type { Refusal } from './refusal.js';
import { findCitations, type CitationMark } from './citations.js';
import { renderDocument, type CitationRequest, type DocumentRender } from './document.js';
import type { LocaleSources } from './locale-set.js';
import type { Style } from './style.js';
import { ITEM_TYPES } from './vocabulary.js';

/** One codex `source` entry as the citation engine sees it. */
export interface CitationSource {
  /** The codex entry's id, which a finding names so the writer can open it. */
  readonly entryId: string;
  readonly name: string;
  /** The `bibliographyKey` a `[@key]` resolves to. Absent: the entry is not cited by key. */
  readonly bibliographyKey?: string;
  readonly type?: string;
  readonly authors?: readonly string[];
  readonly year?: number;
  readonly title?: string;
  readonly publisher?: string;
  readonly [field: string]: unknown;
}

/** A citation's key answered by no source entry. */
export interface MissingCitation {
  readonly key: string;
  readonly docId: string;
  /** The offset in the body the citation starts at, so a writer can go to it. */
  readonly at: number;
}

const CSL_TYPE_FOR_CODEX: Readonly<Record<string, string>> = {
  book: 'book',
  article: 'article-journal',
  chapter: 'chapter',
  report: 'report',
  thesis: 'thesis',
  webpage: 'webpage',
  case: 'legal_case',
  statute: 'legislation',
  // The bus accepts these two CSL-native ids as they are, so a source stored with one keeps its type rather than becoming a book.
  legal_case: 'legal_case',
  legislation: 'legislation',
};

/**
 * An author as the codex holds it (`"Ada Example"`, `"Example, Ada"`) read as CSL's family and given parts. A name in braces
 * — `"{Office of Invented Things}"` — and a single word are literals, which CSL prints whole, so an organisation survives;
 * a word split blindly on its last space would be printed `Things, Office of Invented`.
 */
function nameOf(text: string): CslName {
  const trimmed = text.trim();
  if (trimmed === '') return { literal: '' };
  const literal = /^\{(.*)\}$/u.exec(trimmed);
  if (literal !== null) return { literal: (literal[1] ?? '').trim() };
  const comma = trimmed.indexOf(',');
  if (comma > 0) {
    const family = trimmed.slice(0, comma).trim();
    const given = trimmed.slice(comma + 1).trim();
    if (family !== '' && given !== '') return { family, given };
  }
  const words = trimmed.split(/\s+/);
  if (words.length === 1) return { literal: trimmed };
  // A single word after the last space is the family name; everything before it is the given name. An organisation's name
  // reads wrong that way, which is why a source may set `literal` itself.
  const family = words[words.length - 1] ?? trimmed;
  return { family, given: words.slice(0, -1).join(' ') };
}

/**
 * The CSL type a source's own type becomes. A name the codex table maps is mapped; a CSL type the codex offers as it stands
 * is kept, so a legal source's branch in a style can fire; anything else is a book, which is what the codex's default is.
 */
function cslTypeOf(source: CitationSource): string {
  const written = String(source['genre'] ?? source.type ?? 'book');
  return CSL_TYPE_FOR_CODEX[written] ?? (ITEM_TYPES.has(written) ? written : 'book');
}

/** The CSL-JSON one entry becomes; the item model reads it back, so one refusal path covers both a file and the codex. */
function itemJsonOf(source: CitationSource): Record<string, unknown> {
  const item: Record<string, unknown> = {
    id: source.bibliographyKey ?? source.entryId,
    type: cslTypeOf(source),
    title: source.title ?? source.name,
  };
  const authors = (source.authors ?? []).filter((author) => author.trim() !== '').map(nameOf);
  if (authors.length > 0) item['author'] = authors;
  if (source.year !== undefined) item['issued'] = { 'date-parts': [[source.year]] };
  if (source.publisher !== undefined) item['publisher'] = source.publisher;
  for (const key of ['container-title', 'volume', 'issue', 'page', 'edition', 'DOI', 'URL', 'genre', 'publisher-place'] as const) {
    const value = source[key];
    if (typeof value === 'string' && value !== '') item[key] = value;
  }
  return item;
}

export interface SourceIndex {
  /** The items, keyed by `bibliographyKey`. */
  readonly byKey: ReadonlyMap<string, CslItem>;
  /** Entries the item model refused, so a compile can say which source it could not read. */
  readonly refusals: readonly Refusal[];
  /** Entries with a key that two entries claim, refused rather than resolved arbitrarily. */
  readonly duplicateKeys: readonly string[];
}

/** Index the project's source entries by the key a `[@key]` names. */
export function sourceIndex(sources: readonly CitationSource[]): SourceIndex {
  const byKey = new Map<string, CslItem>();
  const refusals: Refusal[] = [];
  const duplicateKeys: string[] = [];
  // Every key an entry claims, whether or not its line could be read: two entries claiming one key are refused as a duplicate
  // rather than silently resolved to whichever happened to be readable.
  const claimed = new Set<string>();
  for (const source of sources) {
    const key = source.bibliographyKey;
    if (key === undefined || key.trim() === '') continue;
    if (claimed.has(key)) {
      if (!duplicateKeys.includes(key)) duplicateKeys.push(key);
      continue;
    }
    claimed.add(key);
    const read = readItems([itemJsonOf(source)]);
    refusals.push(...read.refusals.map((refusal) => ({ ...refusal, at: `source[${source.entryId}]` })));
    const item = read.items[0];
    if (item === undefined) continue;
    byKey.set(key, { ...item, id: key });
  }
  return { byKey, refusals, duplicateKeys };
}

/** One document's citations, in the order the body writes them. */
export interface DocumentCitations {
  readonly docId: string;
  readonly marks: readonly { readonly mark: CitationMark; readonly item: CslItem }[];
  readonly missing: readonly MissingCitation[];
}

/** The citations of every body, resolved against the index. */
export function resolveBodies(bodies: readonly { readonly docId: string; readonly body: string }[], index: SourceIndex): DocumentCitations[] {
  return bodies.map(({ docId, body }) => {
    const marks: { mark: CitationMark; item: CslItem }[] = [];
    const missing: MissingCitation[] = [];
    for (const mark of findCitations(body)) {
      const item = index.byKey.get(mark.key);
      if (item === undefined) missing.push({ key: mark.key, docId, at: mark.start });
      else marks.push({ mark, item });
    }
    return { docId, marks, missing };
  });
}

export interface RenderCitationsOptions {
  readonly style: Style;
  readonly locales?: LocaleSources;
  readonly locale?: string;
}

export interface RenderedCitations {
  /** Every cluster, in reading order, each with the doc it belongs to and the range it replaces. */
  readonly citations: readonly {
    readonly docId: string;
    readonly start: number;
    readonly end: number;
    readonly pieces: DocumentRender['citations'][number]['pieces'];
  }[];
  /** The entries a bibliography carries, in the style's sort order, once for the whole compile. */
  readonly bibliography: DocumentRender['bibliography'];
  readonly missing: readonly MissingCitation[];
  /** Options the style asks for that the engine did not apply (csl.md §12). */
  readonly unsupported: readonly string[];
  readonly locale: string;
  readonly fellBack: boolean;
}

/**
 * Render every citation of every body, then the bibliography. Each mark is a cluster of its own, because the scanner reads one
 * citation per bracket: two citations in one bracket (`[@a; @b]`) would share a cluster, which no reader produces today, and a
 * mark that merely follows another still gets its own parentheses.
 */
export function renderBodyCitations(bodies: readonly DocumentCitations[], options: RenderCitationsOptions): RenderedCitations {
  const requests: CitationRequest[] = [];
  const at: { docId: string; mark: CitationMark; cluster: number }[] = [];
  let cluster = 0;
  for (const doc of bodies) {
    for (const { mark, item } of doc.marks) {
      cluster += 1;
      requests.push({
        item,
        cluster,
        ...(mark.locator !== undefined ? { locator: mark.locator } : {}),
        ...(mark.locatorLabel !== undefined ? { locatorLabel: mark.locatorLabel } : {}),
        ...(mark.prefix !== undefined ? { prefix: `${mark.prefix} ` } : {}),
        ...(mark.suppressAuthor ? { suppressAuthor: true } : {}),
      });
      at.push({ docId: doc.docId, mark, cluster });
    }
  }
  const missing = bodies.flatMap((doc) => doc.missing);
  if (requests.length === 0) {
    return { citations: [], bibliography: [], missing, unsupported: [], locale: options.locale ?? options.style.defaultLocale ?? 'en-US', fellBack: false };
  }
  const document = renderDocument(options.style, requests, {
    ...(options.locales !== undefined ? { locales: options.locales } : {}),
    ...(options.locale !== undefined ? { locale: options.locale } : {}),
  });
  const citations = at
    .map((entry, index) => {
      const rendered = document.citations[index];
      if (rendered === undefined || rendered.pieces.length === 0) return undefined;
      return { docId: entry.docId, start: entry.mark.start, end: entry.mark.end, requestIndex: index, pieces: rendered.pieces };
    })
    .filter((entry): entry is { docId: string; start: number; end: number; requestIndex: number; pieces: DocumentRender['citations'][number]['pieces'] } => entry !== undefined);
  return {
    citations: citations.map(({ requestIndex: _requestIndex, ...rest }) => rest),
    bibliography: document.bibliography,
    missing,
    unsupported: document.unsupported,
    locale: document.locale,
    fellBack: document.fellBack,
  };
}
