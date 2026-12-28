/**
 * The two phases of `coherence.apply` (coherence.md §5.3): parsing the extraction replies forms the review pairs
 * and returns the verification prompts, writing nothing; parsing the verification replies records the assembled
 * findings and one llm run as derived state. Every reply is checked against the brief before anything is used.
 */

import { ok, textDigest, type CommandError, type Result } from '@caotang/bus';
import { withheldState } from '@caotang/context';
import {
  PAIRS_PER_CALL,
  assembleFindings,
  blockFor,
  entriesOf,
  foreshadowingOf,
  groupFindings,
  pairSequence,
  parseExtraction,
  splitForeshadowing,
  threadsByPayoff,
  unjudgedPayoffNotes,
  parseVerification,
  publishReview,
  snapshotManuscript,
  verificationOutputSchema,
  verificationPrompt,
  type ExtractedSpan,
  type PairRef,
  type ParsedVerdict,
  type PromptThread,
} from '@caotang/coherence';
import { messageOf } from '@caotang/ids';
import type { ProjectState } from '@caotang/store';

import { failure, invalidParams, limitExceeded } from '../../errors.js';
import { fitsCap } from '../../tokens.js';
import type { CallParams, PortContext, ToolPort, ToolValue } from '../../types.js';
import { canonicalJson, isRecord } from '../../util.js';
import { NO_NAMES, changedSinceBrief, contextChanged, otherBrief, type BriefLedger, type BriefRecord } from '../briefs.js';
import { excludedBy, fitGroups, heldFile, omittedGroupsNote } from '../coherence.js';
import { BRIEF_REPLY_MAX_CHARS } from '../ports.js';
import { readAnswer } from '../result.js';
import { COHERENCE_APPLY_RESPONSE_CAP } from './params.js';
import { buildReviewInput, type PromptText, type ReviewContextInput } from './scope.js';

const REVIEW_NOTES_CHAR_BUDGET = 4_000;

export type ParsedExtraction = { readonly spans: ExtractedSpan[]; readonly notes: string[] };
export type VerificationBatch = {
  readonly index: number;
  readonly pairs: readonly PairRef[];
  readonly pairIds: readonly string[];
  readonly prompt: PromptText;
};

export type VerificationFormation = {
  readonly batches: VerificationBatch[];
  readonly bodies: ReadonlyMap<string, string>;
  readonly pairs: ReadonlyMap<string, PairRef>;
};

export type ApplyInput = VerificationFormation & {
  readonly record: BriefRecord;
  readonly extractionDigest: string;
  readonly built: ReviewContextInput;
  readonly extraction: ParsedExtraction;
};

function parseExtractionReplies(input: ReviewContextInput, raw: unknown, threadsFor: (docId: string) => readonly PromptThread[]): Result<ParsedExtraction, CommandError> {
  if (!isRecord(raw)) {
    return failure(invalidParams('coherence.apply needs extraction as an object from document id to the exact extraction reply text, so nothing was written', undefined, 'params.extraction'));
  }
  const expected = new Set(input.prompts.map((prompt) => prompt.docId));
  const extra = Object.keys(raw).filter((docId) => !expected.has(docId));
  if (extra.length > 0) {
    return failure(invalidParams(`the coherence extraction reply names ${extra.length === 1 ? 'a document' : 'documents'} outside this brief, so nothing was written`, 'use exactly the document ids in the brief', 'params.extraction'));
  }
  const spans: ExtractedSpan[] = [];
  const notes: string[] = [];
  for (const prompt of input.prompts) {
    const reply = raw[prompt.docId];
    const target = `params.extraction.${prompt.docId}`;
    if (typeof reply !== 'string' || reply.trim() === '') {
      return failure(invalidParams(`the coherence extraction reply for "${prompt.title}" is missing, so nothing was written`, 'answer every extraction prompt in the brief', target));
    }
    if (reply.length > BRIEF_REPLY_MAX_CHARS) {
      return failure(invalidParams(`the coherence extraction reply for "${prompt.title}" is over ${BRIEF_REPLY_MAX_CHARS} characters, so nothing was written`, 'report fewer spans or narrow the review scope', target));
    }
    try {
      const parsed = parseExtraction(reply.trim(), { docId: prompt.docId, body: prompt.body, title: prompt.title }, threadsFor(prompt.docId));
      spans.push(...parsed.spans);
      notes.push(...parsed.notes);
    } catch (error) {
      return failure(invalidParams(`the coherence extraction reply for "${prompt.title}" was refused: ${messageOf(error)}`, 'send exactly one JSON object in the extraction shape the prompt asks for', target));
    }
  }
  return ok({ spans, notes });
}

function verificationTooLarge(): CommandError {
  return limitExceeded(
    `the verification prompts for this coherence review are over coherence.apply's ${COHERENCE_APPLY_RESPONSE_CAP.toLocaleString('en-US')}-token response cap, so they were not returned and nothing was written`,
    'narrow the scope or categories in a new brief, or answer with fewer extraction spans',
    'params.scope',
  );
}

function verificationBatches(input: ReviewContextInput, spans: readonly ExtractedSpan[], isPairSpan: (span: ExtractedSpan) => boolean): Result<VerificationFormation, CommandError> {
  const bodies = new Map(input.prompts.map((prompt) => [prompt.docId, prompt.body] as const));
  const pairs = new Map<string, PairRef>();
  const batches: VerificationBatch[] = [];
  let promptChars = 0;
  const charBudget = COHERENCE_APPLY_RESPONSE_CAP * 4;
  let pending: PairRef[] = [];
  /** Closes the pending batch; false when the prompts so far are over the answer's budget. */
  const flush = (): boolean => {
    if (pending.length === 0) return true;
    const batchPairs = pending;
    pending = [];
    const prompt = verificationPrompt(batchPairs.map((pair) => blockFor(pair, bodies)).filter((block) => block !== undefined));
    promptChars += JSON.stringify(prompt).length;
    if (promptChars > charBudget) return false;
    batches.push({
      index: batches.length + 1,
      pairs: batchPairs,
      pairIds: batchPairs.map((pair) => pair.pairId),
      prompt: { system: prompt.system, user: prompt.user, jsonSchemaHint: prompt.jsonSchemaHint },
    });
    return true;
  };
  for (const pair of pairSequence(spans.filter(isPairSpan), input.plan.categories)) {
    pairs.set(pair.pairId, pair);
    pending.push(pair);
    if (pending.length === PAIRS_PER_CALL && !flush()) return failure(verificationTooLarge());
  }
  if (!flush()) return failure(verificationTooLarge());
  return ok({ batches, bodies, pairs });
}

export function coherenceApplyInput(ledger: BriefLedger, params: CallParams, state: ProjectState, withheld: ReadonlySet<string> = NO_NAMES): Result<ApplyInput, CommandError> {
  const recalled = ledger.recall(String(params['briefId']), 'coherence');
  if (!recalled.ok) return recalled;
  const record = recalled.value;
  const built = buildReviewInput(state, params, withheld);
  if (!built.ok) return failure(built.error);
  if (built.value.variant !== record.variant) return failure(otherBrief(record, 'for another coherence scope, categories or finding cap'));
  const again = 'ask for a new brief with coherence.brief and answer its extraction prompts again';
  const changed = built.value.prompts.filter((prompt) => prompt.revision !== record.revisions?.[prompt.docId]);
  if (changed.length > 0) return failure(changedSinceBrief(changed.map((prompt) => prompt.title), 'review made from it', again));
  if (built.value.digest !== record.digest) return failure(contextChanged('context', 'coherence', 'review made from it', again));
  const file = heldFile(state);
  const excluded = excludedBy(withheld);
  const listsThreads = built.value.plan.categories.includes('timeline-plot');
  const threads = listsThreads ? threadsByPayoff(state, file, excluded) : undefined;
  const threadsFor = (docId: string) => threads?.get(docId) ?? [];
  const isPairSpan = (span: ExtractedSpan): boolean => foreshadowingOf(span, threadsFor(span.docId)) === undefined;
  const extraction = parseExtractionReplies(built.value, params['extraction'], threadsFor);
  if (!extraction.ok) return failure(extraction.error);
  const extractionDigest = textDigest(canonicalJson(params['extraction']));
  const bound = record.inputDigests?.['extraction'];
  if (params['verification'] !== undefined && bound === undefined) {
    return failure(
      invalidParams('this coherence brief has not formed verification prompts for its extraction, so nothing was written', 'call coherence.apply with the extraction and no verification, then use the briefId that phase returns', 'params.briefId'),
    );
  }
  if (bound !== undefined && bound !== extractionDigest) {
    return failure(
      invalidParams('this coherence brief formed verification prompts for another extraction, so nothing was written', 'use exactly the extraction object the verification phase returned in applyWith, or form verification prompts again from the original brief', 'params.extraction'),
    );
  }
  const formed = verificationBatches(built.value, extraction.value.spans, isPairSpan);
  if (!formed.ok) return failure(formed.error);
  return ok({ record, extractionDigest, built: built.value, extraction: extraction.value, ...formed.value });
}

export function parseVerificationReplies(input: ApplyInput, raw: unknown): Result<{ verdicts: ParsedVerdict[]; notes: string[] }, CommandError> {
  if (!Array.isArray(raw) || raw.length !== input.batches.length || raw.some((reply) => typeof reply !== 'string' || reply.trim() === '')) {
    return failure(invalidParams(`coherence.apply needs exactly ${input.batches.length} verification ${input.batches.length === 1 ? 'reply' : 'replies'}, one for each batch it returned, so nothing was written`, 'answer every verification prompt in batch order', 'params.verification'));
  }
  const replies = raw as string[];
  const verdicts: ParsedVerdict[] = [];
  const notes: string[] = [];
  for (const [index, batch] of input.batches.entries()) {
    const reply = replies[index]!;
    const target = `params.verification[${index}]`;
    if (reply.length > BRIEF_REPLY_MAX_CHARS) {
      return failure(invalidParams(`the coherence verification reply for batch ${batch.index} is over ${BRIEF_REPLY_MAX_CHARS} characters, so nothing was written`, 'write shorter reasoning or narrow the review scope', target));
    }
    try {
      const parsed = parseVerification(reply.trim(), {
        bodies: input.bodies,
        pairs: new Map(batch.pairs.map((pair) => [pair.pairId, pair] as const)),
      });
      notes.push(...parsed.notes);
      const judged = new Set<string>();
      let repeated = 0;
      for (const verdict of parsed.verdicts) {
        if (judged.has(verdict.pairId)) {
          repeated += 1;
          continue;
        }
        judged.add(verdict.pairId);
        verdicts.push(verdict);
      }
      if (repeated > 0) notes.push(`${repeated} repeated verdict(s) for one pair were kept once`);
      if (batch.pairs.some((pair) => !judged.has(pair.pairId))) {
        return failure(
          invalidParams(`the coherence verification reply for batch ${batch.index} judged ${judged.size} of ${batch.pairs.length} pairs, so nothing was written`, 'answer every pair in the batch with one verdict, then apply again', target),
        );
      }
    } catch (error) {
      return failure(invalidParams(`the coherence verification reply for batch ${batch.index} was refused: ${messageOf(error)}`, 'send exactly one JSON object in the verification shape the prompt asks for', target));
    }
  }
  return ok({ verdicts, notes });
}

function boundedReviewNotes(notes: readonly string[]): string[] {
  const kept: string[] = [];
  let chars = 0;
  let omitted = 0;
  for (const note of notes) {
    const cost = note.length + 1;
    if (chars + cost > REVIEW_NOTES_CHAR_BUDGET) {
      omitted += 1;
      continue;
    }
    kept.push(note);
    chars += cost;
  }
  if (omitted > 0) kept.push(`${omitted} further parser ${omitted === 1 ? 'note was' : 'notes were'} omitted to keep the review answer within its cap`);
  return kept;
}

/** The extraction-only phase: the verification prompts, bound to this extraction by a brief that names its digest. Writes nothing. */
export function verificationPhase(ledger: BriefLedger, params: CallParams, input: ApplyInput): ReturnType<ToolPort> {
  const prepared = input.record.inputDigests?.['extraction'] === input.extractionDigest
    ? input.record
    : ledger.mint({
        kind: 'coherence',
        focus: input.record.focus,
        revision: input.record.revision,
        revisions: input.built.revisions,
        digest: input.built.digest,
        variant: input.built.variant,
        inputDigests: { extraction: input.extractionDigest },
      });
  const data = {
    phase: 'verification',
    batches: input.batches.map((batch) => ({ batch: batch.index, pairIds: batch.pairIds, prompt: batch.prompt })),
    outputSchema: verificationOutputSchema(),
    applyWith: { ...params, verification: input.batches.map(() => ''), briefId: prepared.id },
    notes: input.extraction.notes,
  };
  if (!fitsCap(data, COHERENCE_APPLY_RESPONSE_CAP)) return failure(verificationTooLarge());
  return ok({
    data,
    summary: `coherence extraction verified: ${input.batches.length} verification ${input.batches.length === 1 ? 'prompt' : 'prompts'} returned. Nothing was written.`,
    affected: [],
  });
}

/** The complete phase: every verdict validated, and the assembled findings and one llm run recorded as derived state. */
export function completePhase(input: ApplyInput, params: CallParams, context: PortContext, now: (() => number) | undefined): Result<ToolValue, CommandError> {
  const verification = parseVerificationReplies(input, params['verification']);
  if (!verification.ok) return failure(verification.error);
  const { built, extraction, pairs } = input;
  const file = heldFile(context.state);
  const snapshot = snapshotManuscript(context.state, file, { includeDocIds: new Set(built.plan.scopeDocIds) });
  const excluded = excludedBy(context.withheld);
  const listsThreads = built.plan.categories.includes('timeline-plot');
  const unjudged = new Set<string>();
  const threads = listsThreads ? threadsByPayoff(context.state, file, excluded, unjudged) : undefined;
  const threadsFor = (docId: string) => threads?.get(docId) ?? [];
  const { foreshadowing } = splitForeshadowing(input.extraction.spans, threadsFor);
  const titles = new Map(built.prompts.map((prompt) => [prompt.docId, prompt.title] as const));
  const assembled = assembleFindings(verification.value.verdicts, {
    pairs,
    entries: entriesOf(context.withheld === undefined ? context.state : withheldState(context.state, context.withheld)),
    model: 'external-model',
    docOrder: new Map(snapshot.scanned.map((scene) => [scene.docId, scene.binderIndex] as const)),
    maxFindings: built.plan.maxFindings,
    usageByPair: new Map(),
    foreshadowing: foreshadowing.map(({ span, thread }) => ({ span, thread, payoffTitle: titles.get(span.docId) ?? span.docId })),
  });
  const scoped = new Set(built.plan.scopeDocIds);
  const unjudgedNotes = unjudgedPayoffNotes(snapshot.scanned.filter((scene) => scoped.has(scene.docId)), unjudged);
  const notes = boundedReviewNotes([...unjudgedNotes, ...extraction.notes, ...verification.value.notes, ...assembled.notes]);
  const published = publishReview(heldFile(context.state), {
    drafts: assembled.drafts,
    evaluated: built.prompts.map((prompt) => prompt.docId),
    scenes: built.prompts.map((prompt) => ({ docId: prompt.docId, revision: prompt.revision })),
    status: 'complete',
    notes,
    promptTokens: 0,
    completionTokens: 0,
    model: 'external-model',
    categories: built.plan.categories,
  }, { now: new Date((now ?? Date.now)()) });
  const upsertedIds = published.run.findingsUpserted;
  const upserted = new Set(upsertedIds);
  const groups = groupFindings(published.file.findings.filter((finding) => upserted.has(finding.id)));
  const fitted = fitGroups({ phase: 'complete', runId: published.run.id, status: published.status, findingsUpserted: upsertedIds.length, groups, notes }, COHERENCE_APPLY_RESPONSE_CAP);
  const responseNotes = [...notes, ...omittedGroupsNote(fitted.omitted, groups.length)];
  context.state.coherence = published.file;
  context.recordEffect();
  context.logRow(`coherence.apply recorded ${upsertedIds.length} review ${upsertedIds.length === 1 ? 'finding' : 'findings'}`);
  return ok(readAnswer({ ...fitted.data, notes: responseNotes }, `Review ${published.status}: ${upsertedIds.length} finding(s) recorded by the host model.`, responseNotes));
}
