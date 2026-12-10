/** The lexical internals the document index and the source index share — the machinery of retrieval.md, no DOM. */

import * as codexText from '@caotang/codex';

export interface Token { readonly term: string; readonly from: number; readonly to: number }
/** A unit's word tokens and how often each term occurs in it. */
export interface Counted { readonly tokens: readonly Token[]; readonly counts: ReadonlyMap<string, number> }
export interface Bm25Params { readonly k1: number; readonly b: number }
/** One unit that matched: the query terms it holds, its BM25 score, and the span of its snippet in its own text. */
export interface Bm25Match<U> { readonly unit: U; readonly matched: readonly string[]; readonly score: number; readonly start: number; readonly end: number }
const { canonical, caseFold } = codexText;
export const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export const fold = (text: string): string => caseFold(canonical(text));
export const boundary = (text: string, at: number): number => at > 0 && /[\uDC00-\uDFFF]/.test(text[at] ?? '') ? at - 1 : at;

export function bm25Params(config: { readonly k1?: number; readonly b?: number }): Bm25Params {
  const k1 = config.k1 ?? 1.2;
  const b = config.b ?? 0.75;
  if (!Number.isFinite(k1) || k1 <= 0 || !Number.isFinite(b) || b < 0 || b > 1) throw new RangeError('Invalid BM25 parameters.');
  return { k1, b };
}

export const wordTokens = (segmenter: Intl.Segmenter, text: string): Token[] => Array.from(segmenter.segment(text)).filter((segment) => segment.isWordLike).map((segment) => ({ term: fold(segment.segment), from: segment.index, to: segment.index + segment.segment.length }));

export function counted(tokens: Token[]): { readonly tokens: Token[]; readonly counts: Map<string, number> } {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token.term, (counts.get(token.term) ?? 0) + 1);
  return { tokens, counts };
}

/** The distinct query terms, sorted, and the quoted phrases a unit must hold word for word. */
export function parseQuery(query: string, tokenize: (text: string) => Token[]): { readonly terms: readonly string[]; readonly phrases: readonly string[][] } {
  const phrases = [...query.matchAll(/"([^"]+)"/g)].map((match) => tokenize(match[1]!).map((token) => token.term)).filter((phrase) => phrase.length > 0);
  return { terms: [...new Set(tokenize(query).map((token) => token.term))].sort(compare), phrases };
}

/** How many units hold each term, and the units' mean length in tokens. */
export function corpusStats(units: readonly Counted[]): { readonly frequencies: Map<string, number>; readonly average: number } {
  const frequencies = new Map<string, number>();
  let totalLength = 0;
  for (const unit of units) {
    totalLength += unit.tokens.length;
    for (const term of unit.counts.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  }
  return { frequencies, average: totalLength / units.length };
}

/** The units that hold every phrase and at least one term, scored by BM25, in corpus order. */
export function bm25Matches<U extends Counted>(units: readonly U[], textOf: (unit: U) => string, query: { readonly terms: readonly string[]; readonly phrases: readonly string[][] }, stats: { readonly frequencies: ReadonlyMap<string, number>; readonly average: number }, { k1, b }: Bm25Params): Bm25Match<U>[] {
  const matches: Bm25Match<U>[] = [];
  for (const unit of units) {
    if (query.phrases.some((phrase) => !unit.tokens.some((_, index) => phrase.every((term, offset) => unit.tokens[index + offset]?.term === term)))) continue;
    const matched = query.terms.filter((term) => unit.counts.has(term));
    if (matched.length === 0) continue;
    let score = 0;
    for (const term of matched) {
      const df = stats.frequencies.get(term)!;
      const tf = unit.counts.get(term)!;
      score += Math.log(1 + (units.length - df + 0.5) / (df + 0.5)) * tf * (k1 + 1) / (tf + k1 * (1 - b + b * unit.tokens.length / stats.average));
    }
    const text = textOf(unit);
    const first = unit.tokens.find((token) => matched.includes(token.term))!.from;
    const start = boundary(text, Math.max(0, first - 100));
    matches.push({ unit, matched, score, start, end: boundary(text, Math.min(text.length, start + 300)) });
  }
  return matches;
}

export function passages(text: string): readonly [number, number][] {
  const paragraphs: [number, number][] = [];
  let from = 0;
  for (const separator of text.matchAll(/\r?\n[ \t]*\r?\n/g)) {
    if (separator.index > from) paragraphs.push([from, separator.index]);
    from = separator.index + separator[0].length;
  }
  if (from < text.length) paragraphs.push([from, text.length]);
  const result: [number, number][] = [];
  let pending: [number, number] | undefined;
  for (const [start, end] of paragraphs) {
    if (pending !== undefined && end - pending[0] > 800) { result.push(pending); pending = undefined; }
    if (end - start <= 1600) {
      pending = [pending?.[0] ?? start, end];
      continue;
    }
    for (let cursor = start; cursor < end;) {
      let next = Math.min(cursor + 800, end);
      if (next < end) {
        const space = cursor + text.slice(cursor, next).lastIndexOf(' ');
        if (space > cursor + 400) next = space;
      }
      next = boundary(text, next);
      result.push([cursor, next]);
      cursor = next;
    }
  }
  if (pending !== undefined) result.push(pending);
  return result;
}
