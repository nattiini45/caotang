/**
 * A review's saved progress, so a stopped review resumes without repeating acknowledged model work
 * ([coherence.md §5.3](../../../../docs/architecture/coherence.md)), and the check that a resumed checkpoint is still
 * the approved work.
 */

import type { ModelUsage } from './port.js';
import { pairKey, pairSequence, type PairRef } from './pairs.js';
import type { ExtractedSpan, ParsedVerdict } from './parse.js';
import type { ReviewExecutionPlan } from './plan.js';
import { PAIRS_PER_CALL, SPANS_PER_DOCUMENT } from './prompts.js';

export interface ReviewCheckpoint {
  readonly extractedDocIds: readonly string[];
  readonly spans: readonly ExtractedSpan[];
  readonly verifiedBatches: number;
  /** The stable keys of the pairs whose verification succeeded, so a resume acknowledges them even when further extraction recomposes the batches. Absent on checkpoints written before this field: their count is trusted only while their extraction is complete. */
  readonly verifiedPairs?: readonly string[];
  readonly verdicts: readonly ParsedVerdict[];
  readonly usageByPair: Readonly<Record<string, ModelUsage>>;
  /**
   * §5.5 (D13): the usage of each document's Stage 1 call, by doc id, so a resumed review keeps the token counts of a
   * foreshadowing finding from a retained document. Additive: absent on checkpoints written before it, and a provider
   * that reports no usage leaves its document out; the finding then records zero tokens, as before.
   */
  readonly extractionUsage?: Readonly<Record<string, ModelUsage>>;
  /**
   * §5.5 (D13): a digest of the effective ordered thread declarations listed for each extracted payoff document, by doc
   * id. A resume keeps a document's extraction only while its declarations still match, because a saved thread report
   * names a declaration by its reference. Additive: absent on checkpoints written before it, which are retained only
   * when the document has no applicable declarations now.
   */
  readonly threadBindings?: Readonly<Record<string, string>>;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly notes: readonly string[];
  readonly status: 'complete' | 'partial';
  /** The documents whose extraction this checkpoint evaluated, and the only ones whose spans a resume keeps: any other document is extracted again, so its spans, the pairs they form and their progress go. */
  readonly evaluated: readonly string[];
  readonly modelCalls?: number;
  readonly usageSource?: 'reported' | 'estimated' | 'unknown';
}

/** How many pairs a walk over the pair sequence takes between two calls of the host's yield hook. */
export const REVIEW_YIELD_EVERY = 2000;

/** A counter that answers true once every {@link REVIEW_YIELD_EVERY} steps: when a long pair walk yields to the host. */
export function yieldEvery(): () => boolean {
  let since = 0;
  return () => {
    since += 1;
    if (since < REVIEW_YIELD_EVERY) return false;
    since = 0;
    return true;
  };
}

export function emptyReviewCheckpoint(): ReviewCheckpoint {
  return { extractedDocIds: [], spans: [], verifiedBatches: 0, verifiedPairs: [], verdicts: [], usageByPair: {}, promptTokens: 0, completionTokens: 0, notes: [], status: 'complete', evaluated: [] };
}

/**
 * A resumed checkpoint's evidence, checked again against the approved plan and the bodies as they stand: every span and verdict
 * passage is a verbatim slice of a scope document at its own offsets, every span's category is approved, every verdict names a pair
 * the spans still form, and its passages overlap that pair's own spans as at parse time. The store's shape check says a record is
 * shaped like a checkpoint; this says its evidence is still the approved work. A checkpoint that fails is not resumed: its progress
 * is dropped and the review starts again within the remaining call bound, keeping the checkpoint's token totals and notes.
 *
 * The pair walk streams with the host's yield hook, as the verification preparation does, so a large resumed review stays
 * cancellable while its evidence is checked; only the pairs a verdict names are kept.
 */
export async function reviewCheckpointEvidenceOk(
  plan: ReviewExecutionPlan,
  bodies: ReadonlyMap<string, string>,
  checkpoint: ReviewCheckpoint,
  yieldToHost?: () => Promise<void>,
  /** §5.5 (D13): the spans the run pairs; a foreshadowing span is carried in the checkpoint but forms no pair. Default all. */
  isPairSpan: (span: ExtractedSpan) => boolean = () => true,
): Promise<boolean> {
  const scope = new Set(plan.scopeDocIds);
  const categories = new Set<string>(plan.categories);
  if (!checkpoint.extractedDocIds.every((id) => scope.has(id)) || !checkpoint.evaluated.every((id) => scope.has(id))) return false;
  const extracted = new Set(checkpoint.extractedDocIds);
  if (!checkpoint.evaluated.every((id) => extracted.has(id))) return false;
  const verbatim = (passage: { docId: string; quote: string; from: number; to: number }): boolean => {
    const body = bodies.get(passage.docId);
    return body !== undefined && passage.quote !== '' && body.slice(passage.from, passage.to) === passage.quote;
  };
  const spanCount = new Map<string, number>();
  for (const span of checkpoint.spans) {
    if (!scope.has(span.docId) || !categories.has(span.category) || !verbatim(span)) return false;
    const count = (spanCount.get(span.docId) ?? 0) + 1;
    if (count > SPANS_PER_DOCUMENT) return false;
    spanCount.set(span.docId, count);
  }
  const named = new Set(checkpoint.verdicts.map((verdict) => verdict.pairId));
  const captured = new Map<string, PairRef>();
  const formed = new Set<string>();
  const formedIds = new Set<string>();
  let pairs = 0;
  const due = yieldEvery();
  for (const pair of pairSequence(checkpoint.spans.filter(isPairSpan), plan.categories)) {
    pairs += 1;
    formed.add(pairKey(pair));
    formedIds.add(pair.pairId);
    if (named.has(pair.pairId)) captured.set(pair.pairId, pair);
    if (due() && yieldToHost !== undefined) await yieldToHost();
  }
  if (checkpoint.verifiedBatches > Math.ceil(pairs / PAIRS_PER_CALL)) return false;
  if (checkpoint.verifiedPairs !== undefined && !checkpoint.verifiedPairs.every((key) => formed.has(key))) return false;
  if (!Object.keys(checkpoint.usageByPair).every((pairId) => formedIds.has(pairId))) return false;
  const overlaps = (passage: { docId: string; from: number; to: number }, span: ExtractedSpan): boolean =>
    passage.docId === span.docId && passage.from < span.to && span.from < passage.to;
  for (const verdict of checkpoint.verdicts) {
    const pair = captured.get(verdict.pairId);
    if (pair === undefined) return false;
    if (verdict.evidence === undefined) continue;
    if (verdict.evidence.length !== 2) return false;
    const [first, second] = verdict.evidence;
    if (first === undefined || second === undefined) return false;
    if (!verbatim(first) || !verbatim(second)) return false;
    if (!((overlaps(first, pair.a) && overlaps(second, pair.b)) || (overlaps(second, pair.a) && overlaps(first, pair.b)))) return false;
  }
  return true;
}
