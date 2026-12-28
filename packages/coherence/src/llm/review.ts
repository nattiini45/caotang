/**
 * `coherence.review` — [coherence.md §5.3 and §7 tool 16](../../../../docs/architecture/coherence.md).
 *
 * Two steps, and the writer's approval sits between them. {@link planReview}
 * (plan.ts) is pure: it names the documents, the budgets and the cost, and shows
 * the first prompt. {@link runReview} calls the model, and it refuses to run without an
 * explicit approval and a provider. Nothing in this file touches the manuscript.
 *
 * Partial runs are the spec's rule: a failure in the middle keeps the verdicts
 * already gathered, marks the run `partial`, and does not advance review state,
 * so a retry is a new run and the upsert keeps it idempotent.
 */

import { messageOf, type RandomBytes } from '@caotang/ids';
import type { ProjectState } from '@caotang/store';

import { CoherenceError, MalformedReplyError, NoProviderError, ReviewNotApprovedError } from '../errors.js';
import { mintCoherenceId } from '../ids.js';
import { RUN_HISTORY_LIMIT, type CoherenceFile, type CoherenceRun, type LlmCategory } from '../model.js';
import { entriesOf, snapshotManuscript, type ScannedScene, type SnapshotOptions } from '../scope.js';
import { recurredAfterFixedNote, upsertFindings, type UpsertDraft } from '../upsert.js';

import { assembleFindings, type ForeshadowingFinding } from './assemble.js';
import { reviewCheckpointEvidenceOk, yieldEvery, type ReviewCheckpoint } from './checkpoint.js';
import { foreshadowingOf, splitForeshadowing } from './foreshadowing.js';
import type { CoherenceModel, ModelReply, ModelUsage } from './port.js';
import { blockFor, pairKey, pairSequence, type PairRef } from './pairs.js';
import { pairLabelOf, parseExtraction, parseVerification, type ExtractedSpan, type ParsedVerdict } from './parse.js';
import { focusBody, reviewExtractionPrompt, threadBindingOf, threadsByPayoff, unjudgedPayoffNote, type ReviewContext, type ReviewExecutionPlan, type ReviewPlan } from './plan.js';
import { PAIRS_PER_CALL, verificationPrompt, type PairBlock, type PromptThread } from './prompts.js';

export interface ReviewRunOptions {
  readonly model: CoherenceModel | undefined;
  /** Must be `true`. The plan card's approval is the only thing that starts a run (§7 tool 16). */
  readonly approved: boolean;
  readonly now: Date;
  readonly context?: ReviewContext;
  readonly randomBytes?: RandomBytes;
  readonly signal?: AbortSignal;
  /**
   * The findings file as it stands when the model calls have settled. A review waits on the model, and a scan or a fix made in
   * the meantime replaces the held file; the run is written into this copy, so what changed while the review waited is kept.
   * Absent, the run is written into the file the review was given.
   */
  readonly currentFile?: () => CoherenceFile;
  /** As `ReviewRequest.isExcluded`: a document that became withheld since the plan was made is not read. */
  readonly isExcluded?: SnapshotOptions['isExcluded'];
}

export interface ReviewRunResult {
  readonly file: CoherenceFile;
  readonly run: CoherenceRun;
  readonly status: 'complete' | 'partial';
  readonly notes: string[];
}

export interface ReviewComputed {
  readonly drafts: readonly UpsertDraft[];
  readonly evaluated: readonly string[];
  readonly scenes: readonly { readonly docId: string; readonly revision: number }[];
  readonly status: 'complete' | 'partial';
  readonly notes: readonly string[];
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly model: string;
  readonly categories: readonly LlmCategory[];
}

export interface ReviewComputeOptions {
  readonly model: CoherenceModel | undefined;
  readonly approved: boolean;
  readonly context?: ReviewContext;
  readonly signal?: AbortSignal;
  readonly isExcluded?: SnapshotOptions['isExcluded'];
  readonly resumeFrom?: ReviewCheckpoint;
  readonly onCheckpoint?: (checkpoint: ReviewCheckpoint) => void | Promise<void>;
  readonly beforeCall?: () => void | Promise<void>;
  readonly yieldToHost?: () => Promise<void>;
}

/**
 * The progress a usable checkpoint carries into this run. Verdicts, usage and verified pairs are held by their stable pair key,
 * so a resume that extracts more and renumbers the pairs keeps them on the pairs their spans still form.
 */
interface Carried {
  readonly spans: ExtractedSpan[];
  readonly extractedDocIds: Set<string>;
  readonly evaluated: string[];
  readonly verifiedKeys: Set<string>;
  readonly verdicts: ParsedVerdict[];
  readonly verdictKeys: string[];
  readonly usageByPair: Map<string, ModelUsage | undefined>;
  readonly verifiedBatches: number;
  readonly notes: string[];
}

function carriedFrom(usable: ReviewCheckpoint | undefined, categories: readonly LlmCategory[], isPairSpan: (span: ExtractedSpan) => boolean): Carried {
  const carried: Carried = {
    spans: [],
    extractedDocIds: new Set(),
    evaluated: [],
    verifiedKeys: new Set(),
    verdicts: [],
    verdictKeys: [],
    usageByPair: new Map(),
    verifiedBatches: 0,
    notes: [],
  };
  if (usable === undefined) return carried;

  // A checkpoint's spans stand only for a document it evaluated. One it never evaluated is extracted again, so a span left from an
  // earlier extraction of that document would join the new ones and publish from evidence no extraction of this run evaluated.
  // Those spans go, and with them the pairs they form, the verdicts and usage named for those pairs, and the batch count, which is a
  // number over that composition; anything the other documents' pairs hold is kept.
  const evaluated = new Set(usable.evaluated);
  carried.spans.push(...usable.spans.filter((span) => evaluated.has(span.docId)));
  const droppedSpans = usable.spans.length - carried.spans.length;
  if (droppedSpans > 0) carried.notes.push(`${droppedSpans} span(s) from a document the saved checkpoint never evaluated were dropped, and the document is extracted again`);
  const resumedKeys = new Set<string>();
  for (const pair of pairSequence(carried.spans.filter(isPairSpan), categories)) resumedKeys.add(pairKey(pair));
  const previousKeys = new Map<string, string>();
  for (const pair of pairSequence(usable.spans.filter(isPairSpan), categories)) previousKeys.set(pair.pairId, pairKey(pair));
  const resumed = (pairId: string): string | undefined => {
    const key = previousKeys.get(pairId);
    return key !== undefined && resumedKeys.has(key) ? key : undefined;
  };

  // A checkpoint written before the keys existed carries a count over a composition that may since have grown; its pairs are verified again and its kept verdicts fold as duplicates.
  if (usable.verifiedPairs !== undefined) {
    const judged = new Set(usable.verdicts.map((verdict) => previousKeys.get(verdict.pairId)));
    let unjudged = 0;
    for (const key of usable.verifiedPairs) {
      if (!resumedKeys.has(key)) continue;
      if (judged.has(key)) carried.verifiedKeys.add(key);
      else unjudged += 1;
    }
    // A checkpoint written before a batch needed every pair judged can claim pairs it never judged; those pairs are verified again.
    if (unjudged > 0) carried.notes.push(`${unjudged} pair(s) the saved checkpoint claimed verified without a verdict are verified again`);
  }
  for (const docId of usable.extractedDocIds) if (evaluated.has(docId)) carried.extractedDocIds.add(docId);
  carried.evaluated.push(...usable.evaluated);
  for (const [pairId, usage] of Object.entries(usable.usageByPair)) {
    const key = resumed(pairId);
    if (key !== undefined) carried.usageByPair.set(key, usage);
  }
  const kept = new Set<string>();
  for (const verdict of usable.verdicts) {
    const key = resumed(verdict.pairId);
    if (key === undefined || kept.has(key)) continue;
    kept.add(key);
    carried.verdicts.push(verdict);
    carried.verdictKeys.push(key);
  }
  return { ...carried, verifiedBatches: droppedSpans > 0 ? 0 : usable.verifiedBatches };
}

export async function computeReview(state: ProjectState, file: CoherenceFile, plan: ReviewExecutionPlan, options: ReviewComputeOptions): Promise<ReviewComputed> {
  if (options.approved !== true) throw new ReviewNotApprovedError();
  const model = options.model;
  if (model === undefined) throw new NoProviderError();

  const snapshot = snapshotManuscript(state, file, { includeDocIds: new Set(plan.scopeDocIds), isExcluded: options.isExcluded });
  const byId = new Map(snapshot.scanned.map((scene) => [scene.docId, scene] as const));
  const scenes: ScannedScene[] = [];
  const resume = options.resumeFrom;
  const notes: string[] = resume === undefined ? [] : [...resume.notes];
  for (const docId of plan.scopeDocIds) {
    const scene = byId.get(docId);
    if (scene === undefined) {
      const planned = plan.documents.find((doc) => doc.docId === docId);
      const note = `${planned === undefined ? 'a scene' : `"${planned.title}"`} is no longer readable and was skipped`;
      if (resume === undefined || !notes.includes(note)) notes.push(note);
    } else scenes.push(scene);
  }
  const bodies = new Map<string, string>(scenes.map((scene) => [scene.docId, focusBody(scene.body).text] as const));
  const listsThreads = plan.categories.includes('timeline-plot');
  const unjudged = new Set<string>();
  const threadIndex = listsThreads ? threadsByPayoff(state, file, options.isExcluded, unjudged) : undefined;
  const threadsFor = (docId: string): readonly PromptThread[] => threadIndex?.get(docId) ?? [];
  const threadBindings = new Map<string, string>();
  const threadBindingFor = (docId: string): string => {
    let binding = threadBindings.get(docId);
    if (binding === undefined) {
      binding = threadBindingOf(threadsFor(docId));
      threadBindings.set(docId, binding);
    }
    return binding;
  };
  /**
   * §5.5 (D13): the provider must receive only the declarations the writer's preview showed. A plan records a digest
   * per scoped payoff; when the current declarations differ (a handle, title or note added or changed since the
   * preview), the run refuses before any provider call. A plan from before bindings existed matches only when its
   * payoffs have no declarations.
   */
  const planBindingsMatch = plan.scopeDocIds.every((docId) => {
    const saved = plan.threadBindings?.[docId];
    return saved === undefined ? threadsFor(docId).length === 0 : saved === threadBindingFor(docId);
  });
  if (!planBindingsMatch) {
    throw new CoherenceError('review-plan-changed', "The review's thread declarations changed since its preview was prepared. Prepare the review again.");
  }
  /**
   * §5.5 (D13): a saved extraction is retained only while the declarations it was shown still match, because a saved
   * thread report names a declaration by its reference and a shifted reference would reassign the report. A legacy
   * checkpoint with no binding is retained only when the payoff has no declarations to bind.
   */
  const bindingsOk = (checkpoint: ReviewCheckpoint): boolean =>
    checkpoint.extractedDocIds.every((docId) => {
      const saved = checkpoint.threadBindings?.[docId];
      return saved === undefined ? threadsFor(docId).length === 0 : saved === threadBindingFor(docId);
    });
  /** §5.5 (D13): a span whose note names a declared thread of its document is the thread's finding, never a contradiction pair. */
  const isPairSpan = (span: ExtractedSpan): boolean => foreshadowingOf(span, threadsFor(span.docId)) === undefined;
  const bound = resume === undefined || bindingsOk(resume);
  const usable = resume !== undefined && bound && (await reviewCheckpointEvidenceOk(plan, bodies, resume, options.yieldToHost, isPairSpan)) ? resume : undefined;
  if (resume !== undefined && usable === undefined) {
    notes.push(
      bound
        ? 'the saved checkpoint did not match the approved documents; the review started again within its remaining limit'
        : 'the thread declarations changed since the saved checkpoint; the review started again within its remaining limit',
    );
  }

  const { spans, extractedDocIds, evaluated, verifiedKeys, verdicts, verdictKeys, usageByPair, ...carried } = carriedFrom(usable, plan.categories, isPairSpan);
  notes.push(...carried.notes);
  for (const scene of scenes) {
    const note = unjudged.has(scene.docId) ? unjudgedPayoffNote(scene.title) : undefined;
    if (note !== undefined && !notes.includes(note)) notes.push(note);
  }
  const verdictKeySet = new Set(verdictKeys);
  let verifiedBatches = carried.verifiedBatches;
  // A resume finishes the work the checkpoint left missing, so its outcome is this run's: an unusable reply is retried, not carried as a permanent gap.
  let status: 'complete' | 'partial' = 'complete';
  let promptTokens = resume?.promptTokens ?? 0;
  let completionTokens = resume?.completionTokens ?? 0;
  const context = options.context ?? {};
  /**
   * Usage of each document's extraction call, for the modelMeta of its foreshadowing findings. A resumed run restores
   * the checkpoint's usage for the documents it retained; an older checkpoint or a provider with no usage leaves the
   * document out, and its findings record zero tokens.
   */
  const extractionUsage = new Map<string, ModelUsage | undefined>();
  for (const [docId, usage] of Object.entries(usable?.extractionUsage ?? {})) {
    if (extractedDocIds.has(docId)) extractionUsage.set(docId, usage);
  }

  const ask = async (system: string, user: string, jsonSchemaHint: Readonly<Record<string, unknown>>): Promise<ModelReply> => {
    if (options.beforeCall !== undefined) await options.beforeCall();
    const reply = await model.complete({ system, user, jsonSchemaHint, ...(options.signal !== undefined ? { signal: options.signal } : {}) });
    promptTokens += reply.usage?.promptTokens ?? 0;
    completionTokens += reply.usage?.completionTokens ?? 0;
    return reply;
  };
  /** Stops the run partial with a note: the work gathered so far stands. */
  const stop = (note: string): void => {
    status = 'partial';
    notes.push(note);
  };

  let idsByKeyCache: { spanCount: number; ids: Map<string, string> } | undefined;
  const idsByKey = (): Map<string, string> => {
    if (idsByKeyCache !== undefined && idsByKeyCache.spanCount === spans.length) return idsByKeyCache.ids;
    const ids = new Map<string, string>();
    for (const pair of pairSequence(spans.filter(isPairSpan), plan.categories)) ids.set(pairKey(pair), pair.pairId);
    idsByKeyCache = { spanCount: spans.length, ids };
    return ids;
  };
  /** The verdicts and usage named by the pair ids the current spans give them. */
  const withCurrentIds = (): { verdicts: ParsedVerdict[]; usageByPair: Map<string, ModelUsage | undefined> } => {
    const ids = idsByKey();
    return {
      verdicts: verdicts.map((verdict, index) => ({ ...verdict, pairId: ids.get(verdictKeys[index]!) ?? verdict.pairId })),
      usageByPair: new Map([...usageByPair].flatMap(([key, usage]) => {
        const pairId = ids.get(key);
        return pairId === undefined ? [] : [[pairId, usage] as const];
      })),
    };
  };
  const checkpoint = async (): Promise<void> => {
    if (options.onCheckpoint === undefined) return;
    const current = withCurrentIds();
    await options.onCheckpoint({
      extractedDocIds: [...extractedDocIds],
      spans: [...spans],
      verifiedBatches,
      verifiedPairs: [...verifiedKeys],
      verdicts: current.verdicts,
      usageByPair: Object.fromEntries([...current.usageByPair].filter((entry): entry is [string, ModelUsage] => entry[1] !== undefined)),
      extractionUsage: Object.fromEntries([...extractionUsage].filter((entry): entry is [string, ModelUsage] => entry[1] !== undefined)),
      threadBindings: Object.fromEntries([...extractedDocIds].sort().map((docId) => [docId, threadBindingFor(docId)] as const)),
      promptTokens,
      completionTokens,
      notes: [...notes],
      status,
      evaluated: [...evaluated],
    });
  };

  // Stage 1: one call per document, in binder order.
  for (const scene of scenes) {
    const prompt = reviewExtractionPrompt(scene, plan.categories, context, threadsFor(scene.docId));
    if (extractedDocIds.has(scene.docId)) continue;
    if (options.signal?.aborted === true) {
      stop('extraction stopped: the run was cancelled');
      break;
    }
    let reply: ModelReply;
    try {
      reply = await ask(prompt.system, prompt.user, prompt.schema);
    } catch (error) {
      stop(`extraction stopped at "${scene.title}": ${messageOf(error)}`);
      break;
    }
    extractionUsage.set(scene.docId, reply.usage);
    try {
      const parsed = parseExtraction(reply.content, { docId: scene.docId, body: prompt.body, title: scene.title }, threadsFor(scene.docId));
      spans.push(...parsed.spans);
      notes.push(...parsed.notes);
      evaluated.push(scene.docId);
      extractedDocIds.add(scene.docId);
      verifiedBatches = 0;
    } catch (error) {
      if (!(error instanceof MalformedReplyError)) throw error;
      stop(`extraction for "${scene.title}" was unusable: ${error.message}`);
    }
    await checkpoint();
  }

  // Stage 2: pairwise verification, in batches of at most ten pairs.
  const pairById = new Map<string, PairRef>();
  const batches: PairRef[][] = [];
  let filling: PairRef[] = [];
  const due = yieldEvery();
  for (const pair of pairSequence(spans.filter(isPairSpan), plan.categories)) {
    pairById.set(pair.pairId, pair);
    filling.push(pair);
    if (filling.length === PAIRS_PER_CALL) {
      batches.push(filling);
      filling = [];
    }
    if (due() && options.yieldToHost !== undefined) await options.yieldToHost();
  }
  if (filling.length > 0) batches.push(filling);
  if (options.yieldToHost !== undefined) await options.yieldToHost();
  for (const [index, batch] of batches.entries()) {
    const pending = batch.filter((pair) => !verifiedKeys.has(pairKey(pair)));
    if (pending.length === 0) {
      verifiedBatches = index + 1;
      continue;
    }
    const acknowledge = (): void => {
      for (const pair of pending) verifiedKeys.add(pairKey(pair));
      verifiedBatches = index + 1;
    };
    if (options.signal?.aborted === true) {
      stop('verification stopped: the run was cancelled');
      break;
    }
    const blocks = pending
      .map((pair) => blockFor(pair, bodies))
      .filter((block): block is PairBlock => block !== undefined);
    if (blocks.length === 0) {
      acknowledge();
      continue;
    }
    const sentIds = new Set(blocks.map((block) => block.pairId));
    const sent = pending.filter((pair) => sentIds.has(pair.pairId));
    if (sent.length < pending.length) notes.push(`${pending.length - sent.length} pair(s) could not be read and were skipped`);
    const prompt = verificationPrompt(blocks);
    let reply: ModelReply;
    try {
      reply = await ask(prompt.system, prompt.user, prompt.jsonSchemaHint);
    } catch (error) {
      stop(`verification stopped at ${pairLabelOf(pending[0])}: ${messageOf(error)}`);
      break;
    }
    try {
      const parsed = parseVerification(reply.content, {
        bodies,
        pairs: new Map(sent.map((pair) => [pair.pairId, pair] as const)),
      });
      notes.push(...parsed.notes);
      const judged = new Map<string, ParsedVerdict>();
      for (const verdict of parsed.verdicts) if (!judged.has(verdict.pairId)) judged.set(verdict.pairId, verdict);
      const repeated = parsed.verdicts.length - judged.size;
      if (repeated > 0) notes.push(`${repeated} repeated verdict(s) for one pair were kept once`);
      for (const [pairId, verdict] of judged) {
        const pair = pairById.get(pairId);
        if (pair === undefined) continue;
        const key = pairKey(pair);
        if (verdictKeySet.has(key)) continue;
        verdictKeySet.add(key);
        verdicts.push(verdict);
        verdictKeys.push(key);
        usageByPair.set(key, reply.usage);
      }
      const missing = sent.filter((pair) => !judged.has(pair.pairId));
      if (missing.length > 0) {
        stop(`verification at ${pairLabelOf(pending[0])} judged ${judged.size} of ${sent.length} pairs; the rest are asked again on resume`);
        await checkpoint();
        break;
      }
    } catch (error) {
      if (!(error instanceof MalformedReplyError)) throw error;
      stop(`a verification batch was unusable: ${error.message}`);
      await checkpoint();
      break;
    }
    acknowledge();
    await checkpoint();
  }

  // Stage 4: deterministic assembly, then the shared upsert. An llm run never clears findings.
  if (options.yieldToHost !== undefined) await options.yieldToHost();
  const docOrder = new Map(snapshot.scanned.map((scene) => [scene.docId, scene.binderIndex] as const));
  const current = withCurrentIds();
  const { foreshadowing } = splitForeshadowing(spans, threadsFor);
  const foreshadowingFindings: ForeshadowingFinding[] = foreshadowing.map(({ span, thread }) => {
    const usage = extractionUsage.get(span.docId);
    return {
      span,
      thread,
      payoffTitle: byId.get(span.docId)?.title ?? span.docId,
      ...(usage === undefined ? {} : { usage }),
    };
  });
  const assembled = assembleFindings(current.verdicts, {
    pairs: pairById,
    entries: entriesOf(state),
    model: model.model,
    docOrder,
    maxFindings: plan.maxFindings,
    usageByPair: current.usageByPair,
    foreshadowing: foreshadowingFindings,
  });
  notes.push(...assembled.notes);

  return {
    drafts: assembled.drafts,
    evaluated,
    scenes: scenes.map((scene) => ({ docId: scene.docId, revision: scene.revision })),
    status,
    notes,
    promptTokens,
    completionTokens,
    model: model.model,
    categories: plan.categories,
  };
}

export interface ReviewPublishOptions {
  readonly now: Date;
  readonly randomBytes?: RandomBytes;
  readonly runId?: string;
}

export function publishReview(currentFile: CoherenceFile, computed: ReviewComputed, options: ReviewPublishOptions): ReviewRunResult {
  const existing = options.runId === undefined ? undefined : currentFile.runs.find((run) => run.id === options.runId);
  if (existing !== undefined) {
    return { file: currentFile, run: existing, status: existing.status === 'partial' ? 'partial' : 'complete', notes: existing.notes ?? [] };
  }
  const next = structuredClone(currentFile);
  const runId = options.runId ?? mintCoherenceId('r', new Set(next.runs.map((run) => run.id)), options.randomBytes);
  const at = options.now.toISOString();
  const notes = [...computed.notes];
  const report = upsertFindings(next, computed.drafts, { runId, now: at, randomBytes: options.randomBytes });
  if (report.redetectedFixed.length > 0) notes.push(recurredAfterFixedNote(next, report.redetectedFixed));
  if (report.redetectedDismissed > 0) notes.push(`${report.redetectedDismissed} previously dismissed finding(s) still present`);

  const run: CoherenceRun = {
    id: runId,
    at,
    kind: 'llm',
    checkIds: computed.categories.map((category) => `llm:${category}`),
    scope: { docIds: [...computed.evaluated].sort() },
    findingsUpserted: report.upserted,
    tokens: { promptTokens: computed.promptTokens, completionTokens: computed.completionTokens },
    model: computed.model,
    status: computed.status,
    notes,
  };
  next.runs.push(run);
  if (next.runs.length > RUN_HISTORY_LIMIT) next.runs.splice(0, next.runs.length - RUN_HISTORY_LIMIT);

  if (computed.status === 'complete') {
    for (const scene of computed.scenes) next.reviewState[scene.docId] = { lastReviewedRevision: scene.revision, lastReviewedAt: at };
  }
  return { file: next, run, status: computed.status, notes };
}

/**
 * Runs an approved plan. Stage 1 extracts per document; Stage 2 verifies the
 * candidate pairs in batches; Stage 4 assembles and upserts. A provider error
 * stops the run at that point and keeps what was already gathered.
 */
export async function runReview(state: ProjectState, file: CoherenceFile, plan: ReviewPlan, options: ReviewRunOptions): Promise<ReviewRunResult> {
  const computed = await computeReview(state, file, plan, {
    model: options.model,
    approved: options.approved,
    context: options.context,
    signal: options.signal,
    isExcluded: options.isExcluded,
  });
  // The copy is taken from the file as it stands now, after the awaits above: a scan or a fix made while the model worked is in it.
  return publishReview(options.currentFile?.() ?? file, computed, { now: options.now, randomBytes: options.randomBytes });
}
