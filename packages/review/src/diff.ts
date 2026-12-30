/**
 * The word diff two review texts are compared with ([review.md](../../../docs/architecture/review.md) §3): the runs that
 * turn the rejected text into the accepted one, as `equal`, `delete` and `insert` regions over tokens.
 *
 * **Why a diff at all.** A redline is two texts: what the reviewer read (every change rejected) and what accepting every
 * change gives (the stored body). The entry is derived from the pair, so the same function serves an import (the reader's
 * two renderings) and a review the writer has since resolved (the editor's two projections).
 *
 * **Tokens.** A word, a run of spaces or one punctuation character; a Markdown mark (`*`, `_`, `~`, `\`, `#`, `>`, `-` at
 * a line start, a bracket) is punctuation, so a fragment that carries syntax is compared as the characters it is.
 *
 * **Cost.** The common prefix and suffix are trimmed first, so the table is only as large as the changed middle; past
 * `TOKENS_MAX` tokens on either side, or `CELLS_MAX` cells of the table, the diff refuses (`null`) rather than allocating a
 * table a scene should never need.
 */

/** One token of a text: its characters and where it stands in the text it came from. */
export interface Token {
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

/** A run of one kind in the diff, in the coordinates of both texts. */
export interface Region {
  readonly kind: 'equal' | 'delete' | 'insert';
  /** The slice of the rejected text (`a`) this region covers; empty for an insert. */
  readonly aFrom: number;
  readonly aTo: number;
  /** The slice of the accepted text (`b`) this region covers; empty for a delete. */
  readonly bFrom: number;
  readonly bTo: number;
}

/** The most tokens either text may hold before the diff refuses. */
export const TOKENS_MAX = 40_000;

/**
 * The most cells the table over the changed middle may hold before the diff refuses: the table two texts of about 16 000
 * tokens each need (a scene of some 10 000 words), 1 GiB of `Uint32`. A token count per side alone would allow far more.
 */
export const CELLS_MAX = 268_435_456;

const WORD = /[\p{L}\p{N}_]/u;

/** The tokens of a text, in order. */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    const klass = /\s/u.test(char) ? 0 : WORD.test(char) ? 1 : 2;
    let end = at + 1;
    // A word and a run of spaces stay whole; anything else is one token, so punctuation is compared character by character.
    while (klass !== 2 && end < text.length) {
      const next = text.charAt(end);
      const nextKlass = /\s/u.test(next) ? 0 : WORD.test(next) ? 1 : 2;
      if (nextKlass !== klass) break;
      end += 1;
    }
    out.push({ text: text.slice(at, end), from: at, to: end });
    at = end;
  }
  return out;
}

/**
 * The regions that turn `a` (the rejected text) into `b` (the accepted one), in order. `null` when either text is too
 * long to diff, or when the two texts are not the same text with changes (an empty side is allowed).
 */
export function diffRegions(a: string, b: string): Region[] | null {
  const left = tokenize(a);
  const right = tokenize(b);
  if (left.length > TOKENS_MAX || right.length > TOKENS_MAX) return null;

  let start = 0;
  while (start < left.length && start < right.length && left[start]?.text === right[start]?.text) start += 1;
  let endA = left.length;
  let endB = right.length;
  while (endA > start && endB > start && left[endA - 1]?.text === right[endB - 1]?.text) {
    endA -= 1;
    endB -= 1;
  }

  const regions: Region[] = [];
  const push = (kind: Region['kind'], a0: number, a1: number, b0: number, b1: number): void => {
    const aFrom = a0 < left.length ? (left[a0] as Token).from : a0 === left.length ? a.length : (left[a0 - 1] as Token).to;
    const aTo = a1 > a0 ? (left[a1 - 1] as Token).to : aFrom;
    const bFrom = b0 < right.length ? (right[b0] as Token).from : b0 === right.length ? b.length : (right[b0 - 1] as Token).to;
    const bTo = b1 > b0 ? (right[b1 - 1] as Token).to : bFrom;
    regions.push({ kind, aFrom, aTo, bFrom, bTo });
  };
  if (start > 0) push('equal', 0, start, 0, start);

  // The changed middle: a longest-common-subsequence table over its tokens, walked back from the end.
  const m = endA - start;
  const n = endB - start;
  if (m > 0 && n > 0) {
    const width = n + 1;
    const cells = (m + 1) * width;
    if (cells > CELLS_MAX) return null;
    const table = new Uint32Array(cells);
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        const same = left[start + i]?.text === right[start + j]?.text;
        table[i * width + j] = same ? (table[(i + 1) * width + j + 1] as number) + 1 : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
      }
    }
    const middle: Region[] = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      const same = left[start + i]?.text === right[start + j]?.text;
      if (same && (table[i * width + j] as number) === (table[(i + 1) * width + j + 1] as number) + 1) {
        middle.push({ kind: 'equal', aFrom: (left[start + i] as Token).from, aTo: (left[start + i] as Token).to, bFrom: (right[start + j] as Token).from, bTo: (right[start + j] as Token).to });
        i += 1;
        j += 1;
        continue;
      }
      if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number)) {
        middle.push({ kind: 'delete', aFrom: (left[start + i] as Token).from, aTo: (left[start + i] as Token).to, bFrom: (right[start + j] as Token).from, bTo: (right[start + j] as Token).from });
        i += 1;
        continue;
      }
      middle.push({ kind: 'insert', aFrom: (left[start + i] as Token).from, aTo: (left[start + i] as Token).from, bFrom: (right[start + j] as Token).from, bTo: (right[start + j] as Token).to });
      j += 1;
    }
    const bAt = (): number => (j < n ? (right[start + j] as Token).from : b.length);
    const aAt = (): number => (i < m ? (left[start + i] as Token).from : a.length);
    while (i < m) {
      middle.push({ kind: 'delete', aFrom: (left[start + i] as Token).from, aTo: (left[start + i] as Token).to, bFrom: bAt(), bTo: bAt() });
      i += 1;
    }
    while (j < n) {
      middle.push({ kind: 'insert', aFrom: aAt(), aTo: aAt(), bFrom: (right[start + j] as Token).from, bTo: (right[start + j] as Token).to });
      j += 1;
    }
    // Neighbouring regions of one kind are one change: a reworded phrase is one suggestion, not a scatter of tokens.
    for (const region of middle) {
      const last = regions[regions.length - 1];
      if (last !== undefined && last.kind === region.kind) {
        regions[regions.length - 1] = { kind: last.kind, aFrom: last.aFrom, aTo: region.aTo, bFrom: last.bFrom, bTo: region.bTo };
        continue;
      }
      regions.push(region);
    }
  } else if (m > 0) {
    push('delete', start, endA, endB, endB);
  } else if (n > 0) {
    push('insert', start, start, start, endB);
  }
  if (endA < left.length) push('equal', endA, left.length, endB, right.length);
  return regions;
}
