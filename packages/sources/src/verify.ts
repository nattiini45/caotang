/** The quote verification ladder — sources-and-evidence.md §3.2. */

import { dehyphenatedWithMap, joined, projectionAddresses, projectionLines, type ReadingProjection } from './projection.js';
import type { SourceAnchor, SourceAddress } from './model.js';

export type VerificationStatus = 'verified' | 'moved' | 'ambiguous' | 'drifted' | 'missing';

export interface VerificationCandidate {
  readonly address: SourceAddress;
  readonly from: number;
  readonly to: number;
  /** The score used to rank exhaustion candidates, when one was computed. */
  readonly similarity?: number;
}

export interface VerificationResult {
  readonly status: VerificationStatus;
  readonly anchor?: SourceAnchor;
  readonly candidates?: readonly VerificationCandidate[];
}

function occurrences(text: string, quote: string): number[] {
  const out: number[] = [];
  if (quote === '') return out;
  let at = text.indexOf(quote);
  while (at !== -1) {
    out.push(at);
    at = text.indexOf(quote, at + 1);
  }
  return out;
}

function candidatesIn(text: string, address: SourceAddress, quote: string): VerificationCandidate[] {
  return occurrences(text, quote).map((from) => ({ address, from, to: from + quote.length }));
}

function joinedText(projection: ReadingProjection, address: SourceAddress): string | undefined {
  const lines = projectionLines(projection, address);
  return lines === undefined ? undefined : joined(lines);
}

function allJoinedCandidates(projection: ReadingProjection, quote: string): VerificationCandidate[] {
  return projectionAddresses(projection).flatMap((address) => {
    const text = joinedText(projection, address);
    return text === undefined ? [] : candidatesIn(text, address, quote);
  });
}

function rewrite(anchor: SourceAnchor, candidate: VerificationCandidate, exact: string, text: string, projectionSha?: string): SourceAnchor {
  return {
    ...anchor,
    address: candidate.address,
    from: candidate.from,
    to: candidate.to,
    exact,
    prefix: text.slice(Math.max(0, candidate.from - 32), candidate.from),
    suffix: text.slice(candidate.to, candidate.to + 32),
    textSha: projectionSha ?? anchor.textSha,
  };
}

function gramCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let index = 0; index < text.length - 1; index += 1) {
    const gram = text.slice(index, index + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

/** A positional-and-unordered character similarity for two same-length windows. */
function similarity(left: string, right: string): number {
  if (left === right) return 1;
  if (left.length === 0 || left.length !== right.length) return 0;
  let positional = 0;
  for (let index = 0; index < left.length; index += 1) if (left[index] === right[index]) positional += 1;
  if (left.length === 1) return positional;
  const counts = gramCounts(left);
  let shared = 0;
  for (let index = 0; index < right.length - 1; index += 1) {
    const gram = right.slice(index, index + 2);
    const count = counts.get(gram) ?? 0;
    if (count > 0) {
      shared += 1;
      counts.set(gram, count - 1);
    }
  }
  return ((positional / left.length) + (shared / (left.length - 1))) / 2;
}

function seedsOf(exact: string): readonly { word: string; offset: number }[] {
  const words = [...exact.matchAll(/[\p{L}\p{N}]{4,}/gu)].map((match) => ({ word: match[0], offset: match.index ?? 0 }));
  if (words.length <= 8) return words;
  const chosen = new Map<number, { word: string; offset: number }>();
  for (let index = 0; index < 8; index += 1) {
    const at = Math.floor((index * (words.length - 1)) / 7);
    const word = words[at];
    if (word !== undefined) chosen.set(at, word);
  }
  return [...chosen.values()];
}

function overlaps(left: VerificationCandidate, right: VerificationCandidate): boolean {
  return sameAddress(left.address, right.address) && left.from < right.to && right.from < left.to;
}

function sameAddress(left: SourceAddress, right: SourceAddress): boolean {
  return ('page' in left && 'page' in right && left.page === right.page)
    || ('block' in left && 'block' in right && left.block === right.block);
}

function distanceFromAnchor(candidate: VerificationCandidate, anchor: SourceAnchor): number {
  return sameAddress(candidate.address, anchor.address) ? Math.abs(candidate.from - anchor.from) : Number.MAX_SAFE_INTEGER;
}

function betterCandidate(left: VerificationCandidate, right: VerificationCandidate, anchor: SourceAnchor): number {
  const score = (right.similarity ?? 0) - (left.similarity ?? 0);
  if (score !== 0) return score;
  const distance = distanceFromAnchor(left, anchor) - distanceFromAnchor(right, anchor);
  if (distance !== 0) return distance;
  return left.from - right.from;
}

function rememberCandidate(best: VerificationCandidate[], candidate: VerificationCandidate, anchor: SourceAnchor): void {
  if (best.some((seen) => overlaps(seen, candidate) && betterCandidate(seen, candidate, anchor) <= 0)) return;
  for (let index = best.length - 1; index >= 0; index -= 1) {
    const seen = best[index] as VerificationCandidate;
    if (overlaps(seen, candidate) && betterCandidate(candidate, seen, anchor) < 0) best.splice(index, 1);
  }
  const at = best.findIndex((seen) => betterCandidate(candidate, seen, anchor) < 0);
  best.splice(at === -1 ? best.length : at, 0, candidate);
  if (best.length > 12) best.pop();
}

/** §3.2's exhaustion candidates: up to three nearest windows, ranked by similarity. */
function similarCandidates(projection: ReadingProjection, anchor: SourceAnchor): readonly VerificationCandidate[] {
  const seeds = seedsOf(anchor.exact);
  const best: VerificationCandidate[] = [];
  for (const address of projectionAddresses(projection)) {
    const text = joinedText(projection, address);
    if (text === undefined || anchor.exact.length === 0 || anchor.exact.length > text.length) continue;
    const starts = new Set<number>();
    if (sameAddress(address, anchor.address)) starts.add(anchor.from);
    for (const seed of seeds) {
      let hit = text.indexOf(seed.word);
      let count = 0;
      while (hit !== -1 && count < 32) {
        const start = hit - seed.offset;
        if (start >= 0 && start + anchor.exact.length <= text.length) starts.add(start);
        hit = text.indexOf(seed.word, hit + 1);
        count += 1;
      }
    }
    for (const from of starts) {
      const to = from + anchor.exact.length;
      const score = similarity(text.slice(from, to), anchor.exact);
      rememberCandidate(best, { address, from, to, similarity: score }, anchor);
    }
  }
  return best.slice(0, 3);
}

function fallbackCandidates(lines: readonly string[], address: SourceAddress, exact: string): readonly VerificationCandidate[] {
  const fallback = dehyphenatedWithMap(lines);
  return occurrences(fallback.text, exact).flatMap((start) => {
    const end = start + exact.length - 1;
    const from = fallback.map[start];
    const last = fallback.map[end];
    return from === undefined || last === undefined ? [] : [{ address, from, to: last + 1 }];
  });
}

/**
 * Check one anchor against the stored projection. `sourceSha` is the saved
 * bytes' current hash; when supplied and different, the ladder never verifies.
 */
export function verifyAnchor(anchor: SourceAnchor, projection: ReadingProjection | undefined, sourceSha?: string, projectionSha?: string): VerificationResult {
  if (projection === undefined || (sourceSha !== undefined && sourceSha !== anchor.sourceSha)) return { status: 'missing' };
  const lines = projectionLines(projection, anchor.address);
  if (lines === undefined) return { status: 'missing' };
  const text = joined(lines);
  if (anchor.from >= 0 && anchor.to <= text.length && text.slice(anchor.from, anchor.to) === anchor.exact) {
    return { status: 'verified', anchor };
  }

  const inAddress = candidatesIn(text, anchor.address, anchor.exact);
  const near = inAddress.filter((candidate) => Math.abs(candidate.from - anchor.from) <= 2_000);
  if (near.length === 1) {
    const only = near[0] as VerificationCandidate;
    return { status: 'moved', anchor: rewrite(anchor, only, anchor.exact, text, projectionSha) };
  }

  const fallback = fallbackCandidates(lines, anchor.address, anchor.exact);
  if (fallback.length === 1) {
    const only = fallback[0] as VerificationCandidate;
    return { status: 'moved', anchor: rewrite(anchor, only, text.slice(only.from, only.to), text, projectionSha) };
  }
  if (fallback.length > 1) return { status: 'ambiguous', candidates: fallback };

  const everywhere = allJoinedCandidates(projection, anchor.exact);
  if (everywhere.length > 1) return { status: 'ambiguous', candidates: everywhere };
  if (everywhere.length === 1) {
    const only = everywhere[0] as VerificationCandidate;
    const targetText = joinedText(projection, only.address);
    if (targetText !== undefined) return { status: 'moved', anchor: rewrite(anchor, only, anchor.exact, targetText, projectionSha) };
  }
  return { status: 'drifted', candidates: similarCandidates(projection, anchor) };
}
