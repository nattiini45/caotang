/**
 * The pinned-source index — sources-and-evidence.md §4.2. The same BM25 machinery over a pinned source's
 * projection units: one unit per passage of a page's joined text, page-addressed, so a hit names the exact
 * span a later citation reads back. Nothing here knows the shelf. Split from the document search's module
 * so the retrieval worker can lazy-import exactly this half (lazy-by-default).
 */

import { bm25Matches, bm25Params, compare, corpusStats, counted, parseQuery, passages, wordTokens, type Counted, type Token } from './internals.js';

/** One page of a projection fed to the source index: the page as the reader counts it (1-based) and its joined projection text. */
export interface SourceIndexPage {
  readonly page: number;
  readonly text: string;
}

/** One source-search hit: the passage's exact span in the page's joined text, its snippet, and the terms it matched. */
export interface SourcePassageHit {
  readonly sourceId: string;
  readonly page: number;
  readonly from: number;
  readonly to: number;
  readonly snippet: string;
  readonly score: number;
  readonly matched: readonly string[];
}

export interface SourceLexicalIndex {
  /** Index one source's pages, replacing what the source had. The revision is the caller's freshness token: re-indexing with it unchanged is a no-op. */
  indexSource(sourceId: string, pages: readonly SourceIndexPage[], revision: number | string): void;
  removeSource(sourceId: string): void;
  /** The ranked passages over exactly the sources asked for, best first. */
  search(sourceIds: readonly string[], query: string, limit?: number): readonly SourcePassageHit[];
}

interface SourceIndexedUnit extends Counted {
  readonly sourceId: string;
  readonly page: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

export function createSourceLexicalIndex(config: { readonly locale?: string; readonly k1?: number; readonly b?: number } = {}): SourceLexicalIndex {
  const params = bm25Params(config);
  const sources = new Map<string, { readonly revision: number | string; readonly units: readonly SourceIndexedUnit[] }>();
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  const tokenizeText = (text: string): Token[] => wordTokens(segmenter, text);
  return {
    indexSource(sourceId, pages, revision) {
      if (sources.get(sourceId)?.revision === revision) return;
      const units: SourceIndexedUnit[] = [];
      for (const { page, text } of pages) {
        for (const [from, to] of passages(text)) {
          const slice = text.slice(from, to);
          units.push({ sourceId, page, from, to, text: slice, ...counted(tokenizeText(slice)) });
        }
      }
      sources.set(sourceId, { revision, units });
    },
    removeSource(sourceId) {
      sources.delete(sourceId);
    },
    search(sourceIds, query, limit = 8) {
      const corpus = sourceIds.flatMap((id) => sources.get(id)?.units ?? []).filter((unit) => unit.tokens.length > 0);
      const parsed = parseQuery(query, tokenizeText);
      if (parsed.terms.length === 0 || corpus.length === 0) return [];
      const hits: SourcePassageHit[] = bm25Matches(corpus, (unit) => unit.text, parsed, corpusStats(corpus), params).map(({ unit, matched, score, start, end }) => ({ sourceId: unit.sourceId, page: unit.page, from: unit.from, to: unit.to, snippet: unit.text.slice(start, end), score, matched }));
      hits.sort((a, b) => b.score - a.score || compare(a.sourceId, b.sourceId) || a.page - b.page || a.from - b.from);
      return hits.slice(0, limit);
    },
  };
}
