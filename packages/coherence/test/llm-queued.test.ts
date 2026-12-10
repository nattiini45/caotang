import { describe, expect, it } from 'vitest';

import {
  computeReview,
  emptyCoherenceFile,
  emptyReviewCheckpoint,
  publishReview,
  reviewCheckpointEvidenceOk,
  type ReviewCheckpoint,
} from '../src/index.js';

import { pairKey, pairSequence } from '../src/llm/pairs.js';

import { ELENA, NOW, buildState, entry } from './fixtures.js';
import {
  ageClaim,
  checkpointOf,
  docIdOf,
  factScenes,
  factsOf,
  fake,
  isExtraction,
  pairIdsOf,
  planFull,
  recorder,
  reviewing,
  spansOver,
  twoDocs,
  verdictsFor,
  wholeBody,
} from './llm-fixtures.js';

const TWO_BODIES = new Map([['sA', 'Elena is thirty-four.'], ['sB', 'Elena is forty-one.']]);

describe('computeReview checkpoints', () => {
  it('acknowledges each stage, and a resume repeats no acknowledged model work', async () => {
    const state = twoDocs();
    const plan = planFull(state);
    const { checkpoints, onCheckpoint } = recorder();
    const first = reviewing('contradictory', 'age differs');
    const computed = await computeReview(state, emptyCoherenceFile(), plan, { model: first, approved: true, onCheckpoint });
    expect(computed.status).toBe('complete');
    expect(first.calls).toHaveLength(3);
    expect(checkpoints).toHaveLength(3);
    expect(checkpoints[0]?.extractedDocIds).toEqual(['sA']);
    expect(checkpoints[0]?.verifiedBatches).toBe(0);

    const resumed = reviewing();
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: checkpoints[0] });
    expect(again.status).toBe('complete');
    expect(resumed.calls).toHaveLength(2);
    expect(resumed.calls[0]?.user).toContain('docId: sB');
    expect(again.drafts).toHaveLength(1);
    expect(again.promptTokens).toBe(computed.promptTokens);
  });

  it('a beforeCall refusal stops the run partial at that point', async () => {
    const state = twoDocs();
    const model = reviewing();
    let calls = 0;
    const computed = await computeReview(state, emptyCoherenceFile(), planFull(state), {
      model,
      approved: true,
      beforeCall: () => { calls += 1; if (calls === 2) throw new Error('the read rules changed'); },
    });
    expect(computed.status).toBe('partial');
    expect(model.calls).toHaveLength(1);
    expect(computed.notes.some((note) => note.includes('the read rules changed'))).toBe(true);
  });
});

describe('resume revalidates the checkpoint evidence', () => {
  async function firstExtraction() {
    const state = twoDocs();
    const plan = planFull(state);
    const { checkpoints, onCheckpoint } = recorder();
    await computeReview(state, emptyCoherenceFile(), plan, { model: reviewing(), approved: true, onCheckpoint });
    return { state, plan, checkpoints };
  }

  it('accepts the evidence a run produced', async () => {
    const { plan, checkpoints } = await firstExtraction();
    for (const checkpoint of checkpoints) expect(await reviewCheckpointEvidenceOk(plan, TWO_BODIES, checkpoint)).toBe(true);
    expect(await reviewCheckpointEvidenceOk(plan, TWO_BODIES, emptyReviewCheckpoint())).toBe(true);
  });

  it('a span quote that no longer matches restarts the review, keeping the accounted tokens and notes', async () => {
    const { state, plan, checkpoints } = await firstExtraction();
    const base = checkpoints[0]!;
    const tampered = { ...base, spans: base.spans.map((span, index) => (index === 0 ? { ...span, quote: 'not in the document' } : span)) };
    const model = reviewing();
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model, approved: true, resumeFrom: tampered });
    expect(model.calls).toHaveLength(3);
    expect(model.calls[0]?.user).toContain('docId: sA');
    expect(again.status).toBe('complete');
    expect(again.promptTokens).toBe(tampered.promptTokens + 300);
    expect(again.notes.some((note) => note.includes('did not match the approved documents'))).toBe(true);
  });

  it('a verdict naming a pair the spans no longer form, or evidence that is not verbatim, is not resumed', async () => {
    const { state, plan, checkpoints } = await firstExtraction();
    const final = checkpoints[2]!;
    const unknownPair = { ...final, verdicts: final.verdicts.map((verdict) => ({ ...verdict, pairId: 'p999' })) };
    expect(await reviewCheckpointEvidenceOk(plan, TWO_BODIES, unknownPair)).toBe(false);
    const forgedEvidence = {
      ...final,
      verdicts: final.verdicts.map((verdict) => ({ ...verdict, evidence: [{ docId: 'sA', quote: 'a forged passage', from: 0, to: 16 }] })),
    };
    expect(await reviewCheckpointEvidenceOk(plan, TWO_BODIES, forgedEvidence)).toBe(false);
    const model = reviewing();
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model, approved: true, resumeFrom: unknownPair });
    expect(model.calls).toHaveLength(3);
    expect(again.status).toBe('complete');
  });

  it('a span outside the approved scope or categories, or an over-counted batch, is not resumed', async () => {
    const { plan, checkpoints } = await firstExtraction();
    const final = checkpoints[2]!;
    const outsider = { ...final, spans: [...final.spans, { docId: 'sX', from: 0, to: 1, quote: 'E', category: 'characterization' as const, note: '' }] };
    expect(await reviewCheckpointEvidenceOk(plan, TWO_BODIES, outsider)).toBe(false);
    const narrow = { ...plan, categories: ['characterization'] as const };
    const wrongCategory = { ...final, spans: final.spans.map((span) => ({ ...span, category: 'factual' as const })) };
    expect(await reviewCheckpointEvidenceOk(narrow, TWO_BODIES, wrongCategory)).toBe(false);
    const overCounted = { ...final, verifiedBatches: final.verifiedBatches + 1 };
    expect(await reviewCheckpointEvidenceOk(plan, TWO_BODIES, overCounted)).toBe(false);
    const outOfScope = { ...final, extractedDocIds: [...final.extractedDocIds, 'sX'] };
    expect(await reviewCheckpointEvidenceOk(plan, TWO_BODIES, outOfScope)).toBe(false);
  });

  it('a large checkpoint validation yields to the host and a cancel there stops the resume before any model call', async () => {
    const { state, scenes } = factScenes(4, 17);
    const plan = planFull(state);
    const checkpoint = checkpointOf({
      extractedDocIds: scenes.map((scene) => scene.id),
      spans: scenes.flatMap((scene) => scene.spans),
      promptTokens: 400,
      completionTokens: 80,
      evaluated: scenes.map((scene) => scene.id),
    });
    const bodies = new Map(scenes.map((scene) => [scene.id, scene.body] as const));
    let yields = 0;
    expect(await reviewCheckpointEvidenceOk(plan, bodies, checkpoint, async () => { yields += 1; })).toBe(true);
    expect(yields).toBeGreaterThan(0);

    const model = reviewing();
    await expect(computeReview(state, emptyCoherenceFile(), plan, {
      model,
      approved: true,
      resumeFrom: checkpoint,
      yieldToHost: async () => { throw new Error('cancelled while the checkpoint was checked'); },
    })).rejects.toThrow('cancelled while the checkpoint was checked');
    expect(model.calls).toHaveLength(0);
  });
});

describe('publishReview merges into the current file', () => {
  it('keeps intervening findings, statuses and runs, and is idempotent by run identity', async () => {
    const state = twoDocs();
    const computed = await computeReview(state, emptyCoherenceFile(), planFull(state), { model: reviewing(), approved: true });

    const current = emptyCoherenceFile();
    current.findings.push({
      id: 'f_INTERVENING', runId: 'r_OTHER', createdByRunId: 'r_OTHER', class: 'deterministic', checkId: 'codex.alias-collisions',
      type: 'codex', severity: 'error', status: 'dismissed', factGroup: 'other|group', message: 'An intervening finding', evidence: [],
    } as never);
    current.runs.push({ id: 'r_OTHER', at: NOW.toISOString(), kind: 'deterministic', checkIds: [], scope: { docIds: [] }, findingsUpserted: ['f_INTERVENING'], status: 'complete' });

    const published = publishReview(current, computed, { now: NOW, runId: 'r_QUEUED0001' });
    expect(published.status).toBe('complete');
    expect(published.file.findings.map((finding) => finding.id)).toContain('f_INTERVENING');
    expect(published.file.findings.find((finding) => finding.id === 'f_INTERVENING')?.status).toBe('dismissed');
    expect(published.file.findings).toHaveLength(2);
    expect(published.file.runs.map((run) => run.id)).toEqual(['r_OTHER', 'r_QUEUED0001']);

    const replayed = publishReview(published.file, computed, { now: NOW, runId: 'r_QUEUED0001' });
    expect(replayed.file.runs).toHaveLength(2);
    expect(replayed.file.findings).toHaveLength(2);
    expect(replayed.file).toEqual(published.file);
  });

  it('a complete run with zero findings is completed, and a partial run leaves review state due', async () => {
    const state = twoDocs();
    const plan = planFull(state);
    const consistent = await computeReview(state, emptyCoherenceFile(), plan, { model: reviewing('consistent'), approved: true });
    const zero = publishReview(emptyCoherenceFile(), consistent, { now: NOW, runId: 'r_ZERO000001' });
    expect(zero.status).toBe('complete');
    expect(zero.file.findings).toHaveLength(0);
    expect(zero.file.runs[0]?.status).toBe('complete');
    expect(Object.keys(zero.file.reviewState)).toEqual(['sA', 'sB']);

    const failing = fake((request) => (isExtraction(request) ? ageClaim(request) : new Error('provider down')));
    const partial = await computeReview(state, emptyCoherenceFile(), plan, { model: failing, approved: true });
    expect(partial.status).toBe('partial');
    const partialPublished = publishReview(emptyCoherenceFile(), partial, { now: NOW, runId: 'r_PARTIAL001' });
    expect(partialPublished.status).toBe('partial');
    expect(partialPublished.file.runs[0]?.status).toBe('partial');
    expect(partialPublished.file.reviewState).toEqual({});
  });
});

describe('a resume recomposes the pairs the new spans form', () => {
  const threeDocs = (bodies: readonly [string, string, string][] = [['sA', 'First', 'Elena is thirty-four.'], ['sB', 'Second', 'Elena is forty-one.'], ['sC', 'Third', 'Elena is thirty-four.']]) =>
    buildState({ scenes: bodies.map(([id, title, body]) => ({ id, title, body })), entries: [entry(ELENA, 'Elena')] });
  /** sB, sC and then sA in binder order, so a resume that extracts sA renumbers the pairs. */
  const reordered = () => threeDocs([['sB', 'Second', 'Elena is forty-one.'], ['sC', 'Third', 'Elena is thirty-four.'], ['sA', 'First', 'Elena is twenty-two.']]);

  function extractingExcept(failDocId: string, reasoning: string) {
    return fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'contradictory', reasoning);
      return docIdOf(request.user) === failDocId ? new Error('provider down') : wholeBody(request);
    });
  }

  async function stoppedBefore(failDocId: string, state: ReturnType<typeof threeDocs>) {
    const plan = planFull(state);
    const { checkpoints, onCheckpoint } = recorder();
    const model = extractingExcept(failDocId, 'first pass age differs');
    const computed = await computeReview(state, emptyCoherenceFile(), plan, { model, approved: true, onCheckpoint });
    expect(computed.status).toBe('partial');
    return { plan, checkpoint: checkpoints.at(-1)! };
  }

  it('verifies the pairs the resumed extraction adds, even when they fill a batch the checkpoint already counted', async () => {
    const state = threeDocs();
    const { plan, checkpoint } = await stoppedBefore('sC', state);
    expect(checkpoint.verifiedBatches).toBe(1);
    expect(checkpoint.extractedDocIds).toEqual(['sA', 'sB']);

    const resumed = extractingExcept('none', 'second pass age differs');
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: checkpoint });
    expect(resumed.calls).toHaveLength(2);
    expect(resumed.calls[1]?.user).toContain('[pair p2]');
    expect(resumed.calls[1]?.user).toContain('[pair p3]');
    expect(again.status).toBe('complete');
    expect(again.drafts).toHaveLength(3);
  });

  it('carries a verdict to the pair its spans still form after the renumbering', async () => {
    const state = reordered();
    const { plan, checkpoint } = await stoppedBefore('sA', state);
    expect(checkpoint.verdicts.map((verdict) => verdict.pairId)).toEqual(['p1']);

    const resumed = extractingExcept('none', 'second pass age differs');
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: checkpoint });
    const carried = again.drafts.find((draft) => draft.reasoning === 'first pass age differs');
    expect(carried?.evidence.map((passage) => passage.docId)).toEqual(['sB', 'sC']);
    expect(again.drafts).toHaveLength(3);
    expect(again.status).toBe('complete');
  });

  it('a checkpoint taken mid-resume names its verdicts in the composition it carries', async () => {
    const state = reordered();
    const { plan, checkpoint } = await stoppedBefore('sA', state);
    const { checkpoints, onCheckpoint } = recorder();
    const resumed = extractingExcept('none', 'second pass age differs');
    await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: checkpoint, onCheckpoint });
    const bodies = new Map([['sA', 'Elena is twenty-two.'], ['sB', 'Elena is forty-one.'], ['sC', 'Elena is thirty-four.']]);
    for (const next of checkpoints) expect(await reviewCheckpointEvidenceOk(plan, bodies, next)).toBe(true);
  });

  it('a checkpoint taken after resumed extraction but before verification acknowledges only the pairs it verified', async () => {
    const state = threeDocs();
    const { plan, checkpoint } = await stoppedBefore('sC', state);
    const { checkpoints: interrupted, onCheckpoint } = recorder();
    const extracting = fake((request) => (isExtraction(request) ? wholeBody(request) : new Error('provider down')));
    await computeReview(state, emptyCoherenceFile(), plan, { model: extracting, approved: true, resumeFrom: checkpoint, onCheckpoint });
    const mid = interrupted.at(-1)!;
    expect(mid.extractedDocIds).toEqual(['sA', 'sB', 'sC']);
    expect(mid.verifiedBatches).toBe(0);

    const resumed = extractingExcept('none', 'second pass age differs');
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: mid });
    expect(resumed.calls).toHaveLength(1);
    expect(resumed.calls[0]?.user).toContain('[pair p2]');
    expect(resumed.calls[0]?.user).toContain('[pair p3]');
    expect(again.drafts).toHaveLength(3);
    expect(again.status).toBe('complete');
  });

  it('a legacy checkpoint taken mid-extraction re-verifies rather than trusting its batch count', async () => {
    const state = threeDocs();
    const { plan, checkpoint } = await stoppedBefore('sC', state);
    const { verifiedPairs: _keys, ...mid } = {
      ...checkpoint,
      extractedDocIds: ['sA', 'sB', 'sC'],
      evaluated: ['sA', 'sB', 'sC'],
      spans: [...checkpoint.spans, ...spansOver('sC', ['Elena is thirty-four.'])],
    };
    const resumed = extractingExcept('none', 'second pass age differs');
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: mid });
    expect(resumed.calls).toHaveLength(1);
    expect(again.drafts).toHaveLength(3);
    expect(again.status).toBe('complete');
  });
});

describe('a resume that finishes the missing work completes', () => {
  it('a provider stop no longer holds the recovered run partial', async () => {
    const state = twoDocs();
    const plan = planFull(state);
    const { checkpoints, onCheckpoint } = recorder();
    const malformed = fake((request) => {
      if (!isExtraction(request)) return JSON.stringify({ verdicts: [] });
      return docIdOf(request.user) === 'sB' ? 'not json at all' : wholeBody(request);
    });
    const stopped = await computeReview(state, emptyCoherenceFile(), plan, { model: malformed, approved: true, onCheckpoint });
    expect(stopped.status).toBe('partial');
    expect(checkpoints.at(-1)?.status).toBe('partial');

    const resumed = reviewing();
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: checkpoints.at(-1)! });
    expect(resumed.calls[0]?.user).toContain('docId: sB');
    expect(again.status).toBe('complete');
    expect(again.drafts).toHaveLength(1);
    const published = publishReview(emptyCoherenceFile(), again, { now: NOW, runId: 'r_RECOVER001' });
    expect(published.status).toBe('complete');
    expect(Object.keys(published.file.reviewState)).toEqual(['sA', 'sB']);
  });

  it('an unusable verification batch is retried by the resume, not counted as verified', async () => {
    const { state, scenes } = factScenes(2, 5);
    const plan = planFull(state);
    const { checkpoints, onCheckpoint } = recorder();
    let verificationCalls = 0;
    const malformed = fake((request) => {
      if (isExtraction(request)) return factsOf(scenes)(request);
      verificationCalls += 1;
      return verificationCalls === 1 ? 'not json at all' : JSON.stringify({ verdicts: [] });
    });
    const stopped = await computeReview(state, emptyCoherenceFile(), plan, { model: malformed, approved: true, onCheckpoint });
    expect(stopped.status).toBe('partial');
    expect(stopped.notes.some((note) => note.includes('a verification batch was unusable'))).toBe(true);
    expect(checkpoints.at(-1)?.verifiedBatches).toBe(0);

    const resumed = fake((request) => {
      if (isExtraction(request)) throw new Error('extraction must not run again');
      return verdictsFor(pairIdsOf(request));
    });
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: checkpoints.at(-1)! });
    expect(resumed.calls).toHaveLength(5);
    expect(resumed.calls[0]?.user).toContain('[pair p1]');
    expect(again.status).toBe('complete');
  });

  it('a legacy checkpoint that counted an unusable extraction as done asks that document again', async () => {
    const state = twoDocs();
    const legacy = checkpointOf({
      extractedDocIds: ['sA', 'sB'],
      spans: spansOver('sA', ['Elena is thirty-four.']),
      promptTokens: 100,
      completionTokens: 20,
      notes: ['extraction for "Second" was unusable: not the contract'],
      evaluated: ['sA'],
    });
    const resumed = reviewing();
    const again = await computeReview(state, emptyCoherenceFile(), planFull(state), { model: resumed, approved: true, resumeFrom: legacy });
    expect(resumed.calls[0]?.user).toContain('docId: sB');
    expect(again.status).toBe('complete');
    expect(again.drafts).toHaveLength(1);
  });
});

/** A fake that must not extract again, and judges every pair it is sent consistent. */
const judgingAll = () =>
  fake((request) => {
    if (isExtraction(request)) throw new Error('extraction must not run again');
    return verdictsFor(pairIdsOf(request));
  });

describe('a verification reply must judge every pair it was sent', () => {
  async function firstBatch(reply: (ids: string[]) => string) {
    const { state, scenes } = factScenes(2, 5);
    const plan = planFull(state);
    const { checkpoints, onCheckpoint } = recorder();
    const model = fake((request) => (isExtraction(request) ? factsOf(scenes)(request) : reply(pairIdsOf(request))));
    const computed = await computeReview(state, emptyCoherenceFile(), plan, { model, approved: true, onCheckpoint });
    return { state, plan, computed, checkpoints, model };
  }

  const full = judgingAll();

  it('a reply that judges only part of its batch leaves the batch unacknowledged and the run partial', async () => {
    const { state, plan, computed, checkpoints } = await firstBatch((ids) => verdictsFor(ids.slice(0, 2)));
    expect(computed.status).toBe('partial');
    expect(computed.notes.some((note) => note.includes('judged 2 of 10'))).toBe(true);
    const last = checkpoints.at(-1)!;
    expect(last.verifiedBatches).toBe(0);
    expect(last.verifiedPairs).toEqual([]);
    expect(last.verdicts).toHaveLength(2);
    expect(last.promptTokens).toBe(300);

    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: full, approved: true, resumeFrom: last });
    expect(full.calls).toHaveLength(5);
    expect(full.calls[0]?.user).toContain('[pair p1]');
    expect(again.status).toBe('complete');
  });

  it('an empty verdicts list is an incomplete batch, not a judged one', async () => {
    const { state, plan, computed, checkpoints } = await firstBatch(() => JSON.stringify({ verdicts: [] }));
    expect(computed.status).toBe('partial');
    expect(computed.notes.some((note) => note.includes('judged 0 of 10'))).toBe(true);
    expect(checkpoints.at(-1)?.verifiedPairs).toEqual([]);
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: full, approved: true, resumeFrom: checkpoints.at(-1)! });
    expect(again.status).toBe('complete');
  });

  it('a repeated verdict for one pair is kept once in the checkpoint', async () => {
    const { computed, checkpoints } = await firstBatch((ids) => verdictsFor([...ids, ...ids]));
    expect(computed.status).toBe('complete');
    const last = checkpoints.at(-1)!;
    expect(last.verdicts).toHaveLength(45);
    expect(new Set(last.verdicts.map((verdict) => verdict.pairId)).size).toBe(45);
    expect(computed.notes.some((note) => note.includes('kept once'))).toBe(true);
  });

  it('verdicts in any order judge the same pairs', async () => {
    const { computed, checkpoints } = await firstBatch((ids) => verdictsFor([...ids].reverse()));
    expect(computed.status).toBe('complete');
    const last = checkpoints.at(-1)!;
    expect(new Set(last.verdicts.map((verdict) => verdict.pairId))).toEqual(new Set(Array.from({ length: 45 }, (_, i) => `p${i + 1}`)));
  });

  it('a verdict for a pair outside the batch is dropped, and the pair it replaced is asked again', async () => {
    const { computed, checkpoints } = await firstBatch((ids) => verdictsFor([...ids.slice(0, 9), 'p999']));
    expect(computed.status).toBe('partial');
    expect(computed.notes.some((note) => note.includes('not in its batch'))).toBe(true);
    expect(computed.notes.some((note) => note.includes('judged 9 of 10'))).toBe(true);
    expect(checkpoints.at(-1)?.verifiedPairs).toEqual([]);
  });

  it('an unclear verdict judges its pair', async () => {
    const { computed } = await firstBatch((ids) => verdictsFor(ids, 'unclear'));
    expect(computed.status).toBe('complete');
    expect(computed.drafts).toEqual([]);
  });

  it('a contradictory verdict without reasoning is dropped, so its pair is asked again', async () => {
    const { computed, checkpoints } = await firstBatch((ids) => JSON.stringify({
      verdicts: [
        ...JSON.parse(verdictsFor(ids.slice(0, 9))).verdicts,
        { pairId: ids[9], verdict: 'contradictory', reasoning: '', factGroup: { entity: 'Elena', attribute: 'age' } },
      ],
    }));
    expect(computed.status).toBe('partial');
    expect(computed.notes.some((note) => note.includes('judged 9 of 10'))).toBe(true);
    expect(checkpoints.at(-1)?.verifiedPairs).toEqual([]);
  });

  it('an unusable verification batch keeps its spent tokens in the checkpoint', async () => {
    const { computed, checkpoints } = await firstBatch(() => 'not json at all');
    expect(computed.status).toBe('partial');
    expect(checkpoints.at(-1)?.promptTokens).toBe(300);
    expect(checkpoints.at(-1)?.verifiedPairs).toEqual([]);
  });

  it('a span naming another document is dropped and the rest still extract', async () => {
    const state = twoDocs();
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request));
      const docId = docIdOf(request.user);
      const spans = JSON.parse(wholeBody(request)).spans;
      if (docId === 'sA') spans.push({ docId: 'sB', from: 0, to: 5, quote: 'Elena', category: 'characterization', note: '' });
      return JSON.stringify({ spans });
    });
    const computed = await computeReview(state, emptyCoherenceFile(), planFull(state), { model, approved: true });
    expect(computed.status).toBe('complete');
    expect(computed.notes.some((note) => note.includes('names another document'))).toBe(true);
    expect(computed.evaluated).toEqual(['sA', 'sB']);
  });

  it('an extraction over the per-document cap keeps the first twenty spans', async () => {
    const quotes = Array.from({ length: 25 }, (_, i) => `Fact ${i}.`);
    const spans = spansOver('sA', quotes);
    const state = buildState({ scenes: [{ id: 'sA', title: 'One', body: quotes.join(' ') }], entries: [] });
    const { checkpoints, onCheckpoint } = recorder();
    const model = fake((request) => JSON.stringify(isExtraction(request) ? { spans } : { verdicts: [] }));
    const computed = await computeReview(state, emptyCoherenceFile(), planFull(state), { model, approved: true, onCheckpoint });
    expect(computed.notes.some((note) => note.includes('only the first 20'))).toBe(true);
    expect(checkpoints[0]?.spans).toHaveLength(20);
    expect(computed.status).toBe('partial');
  });

  it('a verdict whose passages are not the pair\'s own falls back to the pair\'s spans', async () => {
    const state = twoDocs();
    const passage = { docId: 'sA', quote: 'Elena is thirty-four.', from: 0, to: 21 };
    const model = fake((request) => {
      if (isExtraction(request)) return wholeBody(request);
      return JSON.stringify({ verdicts: [{ pairId: 'p1', verdict: 'contradictory', reasoning: 'age differs', factGroup: { entity: 'Elena', attribute: 'age' }, evidence: [passage, passage] }] });
    });
    const computed = await computeReview(state, emptyCoherenceFile(), planFull(state), { model, approved: true });
    expect(computed.status).toBe('complete');
    expect(computed.drafts).toHaveLength(1);
    expect(computed.drafts[0]?.evidence.map((evidence) => evidence.docId)).toEqual(['sA', 'sB']);
    expect(computed.notes.some((note) => note.includes('not the pair\'s two passages'))).toBe(true);
  });

  it('the first verdict for a pair wins when a reply repeats it with another answer', async () => {
    const { computed } = await firstBatch((ids) => JSON.stringify({
      verdicts: ids.flatMap((pairId) => [
        ...JSON.parse(verdictsFor([pairId])).verdicts,
        ...JSON.parse(verdictsFor([pairId], 'contradictory', 'age differs')).verdicts,
      ]),
    }));
    expect(computed.status).toBe('complete');
    expect(computed.drafts).toEqual([]);
  });

  it('a pair judged before an incomplete batch is not judged twice in the checkpoint', async () => {
    const { state, plan, checkpoints } = await firstBatch((ids) => verdictsFor(ids.slice(0, 2)));
    const resumed = recorder();
    const again = await computeReview(state, emptyCoherenceFile(), plan, {
      model: full,
      approved: true,
      resumeFrom: checkpoints.at(-1)!,
      onCheckpoint: resumed.onCheckpoint,
    });
    expect(again.status).toBe('complete');
    const last = resumed.checkpoints.at(-1)!;
    expect(last.verdicts).toHaveLength(45);
    expect(new Set(last.verdicts.map((verdict) => verdict.pairId)).size).toBe(45);
    expect(again.evaluated).toEqual(['s0', 's1']);
  });

  it('duplicated and reordered extraction spans form the same pairs once', async () => {
    const { state, scenes } = factScenes(2, 5);
    const { checkpoints, onCheckpoint } = recorder();
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request));
      const scene = scenes.find((candidate) => candidate.id === docIdOf(request.user))!;
      return JSON.stringify({ spans: [...scene.spans].reverse().concat(scene.spans) });
    });
    const computed = await computeReview(state, emptyCoherenceFile(), planFull(state), { model, approved: true, onCheckpoint });
    expect(computed.status).toBe('complete');
    expect(model.calls).toHaveLength(7);
    expect(checkpoints.at(-1)?.spans).toHaveLength(10);
    expect(checkpoints.at(-1)?.verdicts).toHaveLength(45);
  });
});

describe('a recovered checkpoint must prove every pair it claims verified', () => {
  const legacyCheckpoint = (judgedCount: number, withKeys: boolean) => {
    const { state, scenes } = factScenes(2, 5);
    const spans = scenes.flatMap((scene) => scene.spans);
    const pairs = [...pairSequence(spans)];
    const verdicts = pairs.slice(0, judgedCount).map((pair) => ({ pairId: pair.pairId, verdict: 'consistent' as const, reasoning: 'no conflict', entity: 'Elena', attribute: 'age' }));
    const base = checkpointOf({
      extractedDocIds: scenes.map((scene) => scene.id),
      spans,
      verifiedBatches: 1,
      verdicts,
      usageByPair: Object.fromEntries(verdicts.map((verdict) => [verdict.pairId, { promptTokens: 100, completionTokens: 20 }])),
      promptTokens: 300,
      completionTokens: 60,
      status: 'complete',
      evaluated: scenes.map((scene) => scene.id),
    });
    const checkpoint: ReviewCheckpoint = withKeys ? { ...base, verifiedPairs: pairs.slice(0, 10).map((pair) => pairKey(pair)) } : base;
    return { state, plan: planFull(state), bodies: new Map(scenes.map((scene) => [scene.id, scene.body] as const)), checkpoint };
  };

  it('a pre-fix checkpoint that verified a batch without judging every pair re-verifies the unjudged pairs', async () => {
    const { state, plan, checkpoint } = legacyCheckpoint(2, true);
    const { checkpoints, onCheckpoint } = recorder();
    const model = judgingAll();
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model, approved: true, resumeFrom: checkpoint, onCheckpoint });
    expect(model.calls).toHaveLength(5);
    expect(model.calls[0]?.user).toContain('[pair p3]');
    expect(model.calls[0]?.user).not.toContain('[pair p1]');
    expect(again.status).toBe('complete');
    const last = checkpoints.at(-1)!;
    expect(last.verdicts).toHaveLength(45);
    expect(new Set(last.verdicts.map((verdict) => verdict.pairId)).size).toBe(45);
    expect(again.notes.some((note) => note.includes('without a verdict'))).toBe(true);
  });

  it('a legacy count checkpoint with an incomplete verified batch re-verifies every pair', async () => {
    const { state, plan, checkpoint } = legacyCheckpoint(2, false);
    const model = judgingAll();
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model, approved: true, resumeFrom: checkpoint });
    expect(model.calls).toHaveLength(5);
    expect(model.calls[0]?.user).toContain('[pair p1]');
    expect(again.status).toBe('complete');
  });

  it('a carried verdict repeated for one pair is kept once', async () => {
    const { state, plan, checkpoint: base } = legacyCheckpoint(2, true);
    const checkpoint = { ...base, verdicts: [...base.verdicts, ...base.verdicts] };
    const { checkpoints, onCheckpoint } = recorder();
    await computeReview(state, emptyCoherenceFile(), plan, { model: judgingAll(), approved: true, resumeFrom: checkpoint, onCheckpoint });
    const last = checkpoints.at(-1)!;
    expect(last.verdicts).toHaveLength(45);
    expect(new Set(last.verdicts.map((verdict) => verdict.pairId)).size).toBe(45);
  });

  it('usage named for a pair the spans do not form is not resumed', async () => {
    const { plan, bodies, checkpoint: base } = legacyCheckpoint(2, true);
    const forged = { ...base, usageByPair: { ...base.usageByPair, p999: { promptTokens: 1, completionTokens: 1 } } };
    expect(await reviewCheckpointEvidenceOk(plan, bodies, forged)).toBe(false);
    expect(await reviewCheckpointEvidenceOk(plan, bodies, base)).toBe(true);
  });

  it('an evaluated document the checkpoint never extracted is not resumed', async () => {
    const { plan, bodies, checkpoint: base } = legacyCheckpoint(2, true);
    expect(await reviewCheckpointEvidenceOk(plan, bodies, { ...base, extractedDocIds: ['s0'] })).toBe(false);
  });
});

describe('a checkpoint keeps evidence only for the documents it evaluated', () => {
  /** The invariant a stored checkpoint carries: every span, and every verdict's two spans, belongs to a document it evaluated. */
  function expectNoUnevaluatedEvidence(checkpoint: ReviewCheckpoint): void {
    const evaluated = new Set(checkpoint.evaluated);
    for (const span of checkpoint.spans) expect(evaluated.has(span.docId)).toBe(true);
    const pairs = new Map([...pairSequence(checkpoint.spans)].map((pair) => [pair.pairId, pair] as const));
    for (const verdict of checkpoint.verdicts) {
      const pair = pairs.get(verdict.pairId);
      expect(pair, `verdict ${verdict.pairId} names a pair its spans form`).toBeDefined();
      for (const span of [pair?.a, pair?.b]) if (span !== undefined) expect(evaluated.has(span.docId)).toBe(true);
    }
  }

  const spanOf = (docId: string, quote: string) => {
    const from = TWO_BODIES.get(docId)!.indexOf(quote);
    return { docId, from, to: from + quote.length, quote, category: 'characterization' as const, note: '' };
  };

  async function resumeFrom(checkpoint: ReviewCheckpoint) {
    const state = twoDocs();
    const plan = planFull(state);
    expect(await reviewCheckpointEvidenceOk(plan, TWO_BODIES, checkpoint)).toBe(true);
    const { checkpoints, onCheckpoint } = recorder();
    const resumed = reviewing();
    const again = await computeReview(state, emptyCoherenceFile(), plan, { model: resumed, approved: true, resumeFrom: checkpoint, onCheckpoint });
    const extractions = resumed.calls.filter(isExtraction).map((call) => docIdOf(call.user));
    return { again, resumed, checkpoints, extractions };
  }

  it('a checkpoint with a span for a document it never evaluated drops that span and extracts the document again', async () => {
    const checkpoint = checkpointOf({
      extractedDocIds: ['sA'],
      spans: [spanOf('sA', 'is thirty-four.')],
      promptTokens: 100,
      completionTokens: 20,
      evaluated: [],
    });
    const { again, checkpoints, extractions } = await resumeFrom(checkpoint);
    expect(extractions).toEqual(['sA', 'sB']);
    expect(again.status).toBe('complete');
    expect(again.notes.some((note) => note.includes('never evaluated'))).toBe(true);
    expect(again.drafts).toHaveLength(1);
    expect(again.drafts[0]?.evidence.map((passage) => passage.quote)).toEqual(['Elena is thirty-four.', 'Elena is forty-one.']);
    expect(again.promptTokens).toBeGreaterThan(checkpoint.promptTokens);
    for (const next of checkpoints) expectNoUnevaluatedEvidence(next);
  });

  it('a mixed checkpoint keeps the evaluated document and drops the unevaluated one, with its verdict and progress', async () => {
    const kept = spanOf('sA', 'Elena is thirty-four.');
    const stale = spanOf('sB', 'is forty-one.');
    const stalePair = [...pairSequence([kept, stale])][0]!;
    const checkpoint = checkpointOf({
      extractedDocIds: ['sA', 'sB'],
      spans: [kept, stale],
      verifiedBatches: 1,
      verifiedPairs: [pairKey(stalePair)],
      verdicts: [{ pairId: stalePair.pairId, verdict: 'contradictory', reasoning: 'the earlier pass judged these contradictory', entity: 'Elena', attribute: 'age' }],
      usageByPair: { [stalePair.pairId]: { promptTokens: 100, completionTokens: 20 } },
      promptTokens: 300,
      completionTokens: 60,
      status: 'complete',
      evaluated: ['sA'],
    });
    const { again, resumed, checkpoints, extractions } = await resumeFrom(checkpoint);
    expect(extractions).toEqual(['sB']);
    expect(checkpoints[0]?.spans.map((span) => span.quote)).toEqual(['Elena is thirty-four.', 'Elena is forty-one.']);
    expect(checkpoints[0]?.verifiedBatches).toBe(0);
    expect(resumed.calls[1]?.user.match(/\[pair p\d+\]/g)).toEqual(['[pair p1]']);
    expect(again.status).toBe('complete');
    expect(again.drafts).toHaveLength(1);
    expect(again.drafts[0]?.reasoning).toBe('Elena is thirty-four in one and forty-one in the other.');
    expect(again.drafts[0]?.evidence.map((passage) => passage.quote)).toEqual(['Elena is thirty-four.', 'Elena is forty-one.']);
    for (const next of checkpoints) expectNoUnevaluatedEvidence(next);
  });
});
