/**
 * The pinned-source index — sources-and-evidence.md §4.2. The same BM25 machinery over a pinned source's
 * projection units, page-addressed. Split from the document search's module so the retrieval worker can
 * lazy-import exactly this half: nothing of it is in the startup path (lazy-by-default).
 */

import { boundary, compare, fold, passages, type Token } from './internals.js';

/* ------------------------------------------------------------------ *
 * The source index — sources-and-evidence.md §4.2. The same BM25 machinery over a pinned
 * source's projection units: one unit per passage of a page's joined text, page-addressed,
 * so a hit names the exact span a later citation reads back. Nothing here knows the shelf;
 * the caller feeds page texts and asks by source id.
 * ------------------------------------------------------------------ */

/** The address one projection unit carries — the page as the reader counts it (1-based) for a PDF, the block's id for an imported kind — as the anchor addresses it (sources-and-evidence.md §4.2). */
export type SourceUnitAddress = { readonly page: number } | { readonly block: string };

/** One unit of a projection fed to the source index: its address and its joined projection text. */
export interface SourceIndexPage {
  readonly address: SourceUnitAddress;
  readonly text: string;
}

/** One source-search hit: the passage's exact span in the unit's joined text, its snippet, and the terms it matched. */
export type SourcePassageHit = {
  readonly sourceId: string;
  readonly from: number;
  readonly to: number;
  readonly snippet: string;
  readonly score: number;
  readonly matched: readonly string[];
} & SourceUnitAddress;

export interface SourceLexicalIndex {
  /** Index one source's units, replacing what the source had. The revision is the caller's freshness token: re-indexing with it unchanged is a no-op. */
  indexSource(sourceId: string, pages: readonly SourceIndexPage[], revision: number | string): void;
  removeSource(sourceId: string): void;
  /** The ranked passages over exactly the sources asked for, best first. */
  search(sourceIds: readonly string[], query: string, limit?: number): readonly SourcePassageHit[];
}

type SourceIndexedUnit = {
  readonly sourceId: string;
  readonly order: number;
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly tokens: readonly Token[];
  readonly counts: ReadonlyMap<string, number>;
} & SourceUnitAddress;

export function createSourceLexicalIndex(config: { readonly locale?: string; readonly k1?: number; readonly b?: number } = {}): SourceLexicalIndex {
  const k1 = config.k1 ?? 1.2;
  const b = config.b ?? 0.75;
  if (!Number.isFinite(k1) || k1 <= 0 || !Number.isFinite(b) || b < 0 || b > 1) throw new RangeError('Invalid BM25 parameters.');
  const sources = new Map<string, { readonly revision: number | string; readonly units: readonly SourceIndexedUnit[] }>();
  const tokenizeText = (text: string): Token[] => Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)).filter((segment) => segment.isWordLike).map((segment) => ({ term: fold(segment.segment), from: segment.index, to: segment.index + segment.segment.length }));
  return {
    indexSource(sourceId, pages, revision) {
      if (sources.get(sourceId)?.revision === revision) return;
      const units: SourceIndexedUnit[] = [];
      let order = 0;
      for (const { address, text } of pages) {
        order += 1;
        for (const [from, to] of passages(text)) {
          const slice = text.slice(from, to);
          const tokens = tokenizeText(slice);
          const counts = new Map<string, number>();
          for (const token of tokens) counts.set(token.term, (counts.get(token.term) ?? 0) + 1);
          units.push({ sourceId, order, ...address, from, to, text: slice, tokens, counts });
        }
      }
      sources.set(sourceId, { revision, units });
    },
    removeSource(sourceId) {
      sources.delete(sourceId);
    },
    search(sourceIds, query, limit = 8) {
      const corpus = sourceIds.flatMap((id) => sources.get(id)?.units ?? []).filter((unit) => unit.tokens.length > 0);
      const terms = [...new Set(tokenizeText(query).map((token) => token.term))].sort(compare);
      if (terms.length === 0 || corpus.length === 0) return [];
      const phrases = [...query.matchAll(/"([^"]+)"/g)].map((match) => tokenizeText(match[1]!).map((token) => token.term)).filter((phrase) => phrase.length > 0);
      const frequencies = new Map<string, number>();
      let totalLength = 0;
      for (const unit of corpus) {
        totalLength += unit.tokens.length;
        for (const term of unit.counts.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
      }
      const average = totalLength / corpus.length;
      const hits: SourcePassageHit[] = [];
      for (const unit of corpus) {
        if (phrases.some((phrase) => !unit.tokens.some((_, index) => phrase.every((term, offset) => unit.tokens[index + offset]?.term === term)))) continue;
        const matched = terms.filter((term) => unit.counts.has(term));
        if (matched.length === 0) continue;
        let score = 0;
        for (const term of matched) {
          const df = frequencies.get(term)!;
          const tf = unit.counts.get(term)!;
          score += Math.log(1 + (corpus.length - df + 0.5) / (df + 0.5)) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * unit.tokens.length / average));
        }
        const first = unit.tokens.find((token) => matched.includes(token.term))!.from;
        const start = boundary(unit.text, Math.max(0, first - 100));
        const end = boundary(unit.text, Math.min(unit.text.length, start + 300));
        hits.push({ sourceId: unit.sourceId, ...('page' in unit ? { page: unit.page } : { block: unit.block }), from: unit.from, to: unit.to, snippet: unit.text.slice(start, end), score, matched } as SourcePassageHit);
      }
      const orderOf = (hit: SourcePassageHit): number => {
        const units = sources.get(hit.sourceId)?.units ?? [];
        return units.find((unit) => unit.from === hit.from && ('page' in hit ? 'page' in unit && unit.page === hit.page : 'block' in unit && unit.block === hit.block))?.order ?? 0;
      };
      hits.sort((a, b) => b.score - a.score || compare(a.sourceId, b.sourceId) || orderOf(a) - orderOf(b) || a.from - b.from);
      return hits.slice(0, limit);
    },
  };
}
