/** The quote verification ladder — sources-and-evidence.md §3.2. */

import { dehyphenatedWithMap, joined, projectionAddresses, projectionLines, type ReadingProjection } from './projection.js';
import type { SourceAnchor } from './model.js';

export type VerificationStatus = 'verified' | 'moved' | 'ambiguous' | 'drifted' | 'missing';

export interface VerificationCandidate {
  readonly address: { page: number } | { block: string };
  readonly from: number;
  readonly to: number;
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

function candidatesIn(text: string, address: { page: number } | { block: string }, quote: string): VerificationCandidate[] {
  return occurrences(text, quote).map((from) => ({ address, from, to: from + quote.length }));
}

function allJoinedCandidates(projection: ReadingProjection, quote: string): VerificationCandidate[] {
  return projectionAddresses(projection).flatMap((address) => {
    const lines = projectionLines(projection, address);
    return lines === undefined ? [] : candidatesIn(joined(lines), address, quote);
  });
}

function rewrite(anchor: SourceAnchor, from: number, to: number, exact: string): SourceAnchor {
  return { ...anchor, from, to, exact };
}

/**
 * Check one anchor against the stored projection. `sourceSha` is the saved
 * bytes' current hash; when supplied and different, the ladder never verifies.
 */
export function verifyAnchor(anchor: SourceAnchor, projection: ReadingProjection | undefined, sourceSha?: string): VerificationResult {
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
    return { status: 'moved', anchor: rewrite(anchor, only.from, only.to, anchor.exact) };
  }

  const fallback = dehyphenatedWithMap(lines);
  const dehyphenatedAt = occurrences(fallback.text, anchor.exact);
  if (dehyphenatedAt.length === 1) {
    const start = dehyphenatedAt[0] as number;
    const end = start + anchor.exact.length - 1;
    const from = fallback.map[start];
    const last = fallback.map[end];
    if (from !== undefined && last !== undefined) {
      const to = last + 1;
      return { status: 'moved', anchor: rewrite(anchor, from, to, text.slice(from, to)) };
    }
  }

  const everywhere = allJoinedCandidates(projection, anchor.exact);
  if (everywhere.length > 1) return { status: 'ambiguous', candidates: everywhere };
  if (everywhere.length === 1) {
    const only = everywhere[0] as VerificationCandidate;
    return { status: 'moved', anchor: { ...rewrite(anchor, only.from, only.to, anchor.exact), address: only.address } };
  }
  return { status: 'drifted', candidates: [] };
}
