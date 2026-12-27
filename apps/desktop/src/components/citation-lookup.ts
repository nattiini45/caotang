/**
 * The manuscript citation lookup (sources-and-evidence.md §5.6): an inline `[@key, S. 42]` resolves its key to the
 * shelf source and its locator to the annotations on that page. The resolution is a *lookup*, not a check — nothing
 * here verifies a quote, and the printed-page question stays the writer's text exactly as the spec says: the number
 * reads as the 1-based page the reader counts, and what answers is what the writer highlighted there.
 */
import { findCitations, type CitationMark } from '@caotang/csl';
import type { Source, SourceAnnotation, SourceKind } from '@caotang/sources';

/** The kinds the shelf reads as blocks (sources-and-evidence.md §2.5): they have no pages for a locator to count. */
const BLOCK_KINDS: ReadonlySet<SourceKind> = new Set(['html', 'epub', 'rtf', 'text', 'docx', 'odt']);

/** Where the manuscript lookup navigates: the shelf opens the source at the page, focusing the `[start, end)` span when the passage carries one (sources-and-evidence.md §5.6). */
export interface ManuscriptPassageTarget {
  readonly sourceId: string;
  readonly page: number;
  /** The passage's first character in the page's joined projection text, when the lookup found one. */
  readonly start?: number;
  /** One past its last character. */
  readonly end?: number;
  /** The projection hash the offsets were measured in: the reader marks them only while the source's projection carries this hash (sources-and-evidence.md §5.6). */
  readonly textSha?: string;
  /** The page carries no annotation at all: the reader opens it and says nothing is highlighted there yet. */
  readonly emptyNote?: boolean;
  /** The passage's text has changed under its highlight: the reader opens the page, marks nothing and says so. */
  readonly staleNote?: boolean;
}

/**
 * Where an annotation opens. A re-extraction stamps the new text's hash on every annotation it can still place (§5.4), so
 * one carrying another hash has offsets into text that is gone, and marking them would show words the writer never chose.
 */
export function annotationTarget(source: Source | undefined, annotation: SourceAnnotation, page: number): ManuscriptPassageTarget {
  return annotation.anchor.textSha === source?.text?.sha256
    ? { sourceId: annotation.sourceId, page, start: annotation.anchor.from, end: annotation.anchor.to, textSha: annotation.anchor.textSha }
    : { sourceId: annotation.sourceId, page, staleNote: true };
}

/** The outcome of looking one inline citation up, every failure named so the panel can say why nothing opened. */
export type ManuscriptCitationLookup =
  | { readonly kind: 'open'; readonly sourceId: string; readonly page: number; readonly annotationId: string }
  | { readonly kind: 'pick'; readonly sourceId: string; readonly page: number; readonly annotations: readonly SourceAnnotation[] }
  | { readonly kind: 'none'; readonly sourceId: string; readonly page: number }
  | { readonly kind: 'no-projection'; readonly sourceId: string }
  | { readonly kind: 'no-pages'; readonly sourceId: string }
  | { readonly kind: 'out-of-range'; readonly sourceId: string }
  | { readonly kind: 'no-locator'; readonly sourceId: string }
  | { readonly kind: 'ambiguous-key' }
  | { readonly kind: 'unknown-key' };

/** The 1-based page a locator names: its first number, however the writer labelled it (`42`, `p. 42`, `S. 42`). */
export function pageNumberOfLocator(locator: string | undefined): number | undefined {
  if (locator === undefined) return undefined;
  const digits = /\d+/.exec(locator)?.[0];
  if (digits === undefined) return undefined;
  const page = Number.parseInt(digits, 10);
  return page >= 1 ? page : undefined;
}

/**
 * The citation mark a caret or selection sits in, or undefined. A collapsed caret counts inside the brackets; a
 * selection counts when it overlaps the mark at all, so selecting part of the citation is enough, and names none when it
 * overlaps two. Code spans and fences hold no citations because `findCitations` already skips them.
 */
export function citationMarkAt(body: string, selection: { readonly from: number; readonly to: number }): CitationMark | undefined {
  const [mark, other] = findCitations(body).filter((found) =>
    selection.from === selection.to
      ? found.start <= selection.from && selection.from < found.end
      : selection.from < found.end && selection.to > found.start,
  );
  return other === undefined ? mark : undefined;
}

/**
 * The lookup, for a shelf whose record may lack a page count: the count then comes from the stored projection before anything
 * navigates, so a page past the end is still refused. A count that cannot be read opens nothing, as a missing projection does.
 */
export async function resolveManuscriptCitation(
  mark: { readonly key: string; readonly locator?: string },
  sources: readonly Source[],
  annotations: readonly SourceAnnotation[],
  readPageCount: (source: Source) => Promise<number | undefined>,
): Promise<ManuscriptCitationLookup> {
  const [source, other] = sources.filter((entry) => entry.bibliographyKey === mark.key);
  if (source?.text === undefined || source.text.pages !== undefined || BLOCK_KINDS.has(source.kind) || other !== undefined) return lookupManuscriptCitation(mark, sources, annotations);
  const pages = await readPageCount(source);
  if (pages === undefined) return { kind: 'no-projection', sourceId: source.id };
  return lookupManuscriptCitation(mark, [{ ...source, text: { ...source.text, pages } }], annotations);
}

/**
 * The lookup itself: key to source by `bibliographyKey` — a key two sources share is ambiguous and opens nothing —
 * locator number to the 1-based page, the page to its annotations in reading order — one opens the reader at it,
 * several go to the picker (§5.3's one surface), none opens the page with its "nothing highlighted" note. A page number
 * that is not a safe integer or lies past the source's page count is out of range and opens nothing. Annotations count
 * whatever their kind, because the note speaks of what is highlighted, and a citation-kind annotation is a highlight
 * the picker wrote.
 */
export function lookupManuscriptCitation(
  mark: { readonly key: string; readonly locator?: string },
  sources: readonly Source[],
  annotations: readonly SourceAnnotation[],
): ManuscriptCitationLookup {
  const matches = sources.filter((entry) => entry.bibliographyKey === mark.key);
  if (matches.length === 0) return { kind: 'unknown-key' };
  if (matches.length > 1) return { kind: 'ambiguous-key' };
  const source = matches[0];
  if (source === undefined) return { kind: 'unknown-key' };
  if (source.text === undefined) return { kind: 'no-projection', sourceId: source.id };
  if (BLOCK_KINDS.has(source.kind)) return { kind: 'no-pages', sourceId: source.id };
  const page = pageNumberOfLocator(mark.locator);
  if (page === undefined) return { kind: 'no-locator', sourceId: source.id };
  if (!Number.isSafeInteger(page) || (source.text.pages !== undefined && page > source.text.pages)) return { kind: 'out-of-range', sourceId: source.id };
  const onPage = annotations
    .filter((entry) => entry.sourceId === source.id && 'page' in entry.anchor.address && entry.anchor.address.page === page - 1)
    .sort((left, right) => left.anchor.from - right.anchor.from);
  const only = onPage[0];
  if (only === undefined) return { kind: 'none', sourceId: source.id, page };
  if (onPage.length === 1) return { kind: 'open', sourceId: source.id, page, annotationId: only.id };
  return { kind: 'pick', sourceId: source.id, page, annotations: onPage };
}
