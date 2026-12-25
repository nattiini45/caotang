import { describe, expect, it } from 'vitest';

import {
  LLM_CATEGORIES,
  emptyCoherenceFile,
  extractionPrompt,
  foreshadowingOf,
  groupKey,
  planReview,
  runReview,
  threadsPaidOffIn,
  verificationPrompt,
} from '../src/index.js';

import { NOW, buildState, checkDrafts, withMeta } from './fixtures.js';
import { bodyOf, docIdOf, fake, isExtraction, pairIdsOf, verdictsFor } from './llm-fixtures.js';

const NOTE = 'The lamp must be lit again on stage.';
const LAMP_NOTE = 'thread "the lamp": the lamp is lit but pays nothing off';

type SpanSpec = { readonly quote: string; readonly note: string; readonly category?: string };

/** A Stage 1 reply quoting the given phrases of the focus document, each with its note and category. */
function extractionReply(request: { readonly user: string }, spans: readonly SpanSpec[]): string {
  const body = bodyOf(request.user);
  return JSON.stringify({
    spans: spans.map((spec) => {
      const from = body.indexOf(spec.quote);
      return { docId: docIdOf(request.user), from, to: from + spec.quote.length, quote: spec.quote, category: spec.category ?? 'timeline-plot', note: spec.note };
    }),
  });
}

/** Chapter 2 sets "the lamp" up; Chapter 14 pays it off; Chapter 15 declares nothing. */
function book(): { state: ReturnType<typeof buildState>; file: ReturnType<typeof withMeta> } {
  const state = buildState({
    scenes: [
      { id: 'ch2', title: 'Chapter 2', body: 'A lamp stood on the sill.' },
      { id: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again. Smoke curled from the wick.' },
      { id: 'ch15', title: 'Chapter 15', body: 'Nothing stirred in the hall.' },
    ],
  });
  const file = withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'ch14', note: NOTE }] } });
  return { state, file };
}

describe('the review’s foreshadowing pass (coherence.md §5.5, D13)', () => {
  it('lists a declared thread on the Stage 1 prompt of its payoff scene only', () => {
    const { state, file } = book();
    const setupOnly = planReview(state, file, { scope: { mode: 'doc', docIds: ['ch2'] } });
    expect(setupOnly.promptPreview).not.toContain('Declared threads whose payoff is this document');
    const payoffOnly = planReview(state, file, { scope: { mode: 'doc', docIds: ['ch14'] } });
    expect(payoffOnly.promptPreview).toContain(`Declared threads whose payoff is this document:\n- thread "the lamp", set up in "Chapter 2": ${NOTE}`);
  });

  it('turns one thread-noted span on the payoff into one finding, with no Stage 2 call, grouped as the deterministic check groups the thread', async () => {
    const { state, file } = book();
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      if (docIdOf(request.user) !== 'ch14') return '{"spans": []}';
      return extractionReply(request, [{ quote: 'The lamp was lit again.', note: LAMP_NOTE }]);
    });
    const result = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model, approved: true, now: NOW });

    const extractions = model.calls.filter(isExtraction);
    expect(extractions.find((call) => docIdOf(call.user) === 'ch2')?.system).not.toContain('Declared threads whose payoff is this document');
    expect(extractions.find((call) => docIdOf(call.user) === 'ch15')?.system).not.toContain('Declared threads whose payoff is this document');
    const payoffCall = extractions.find((call) => docIdOf(call.user) === 'ch14');
    expect(payoffCall?.system).toContain('Declared threads whose payoff is this document');
    expect(payoffCall?.user).toContain(`- thread "the lamp", set up in "Chapter 2": ${NOTE}`);

    expect(model.calls.filter((call) => !isExtraction(call))).toEqual([]);
    expect(result.status).toBe('complete');
    expect(result.file.findings).toHaveLength(1);
    const [finding] = result.file.findings;
    expect(finding).toMatchObject({
      class: 'llm',
      checkId: 'llm:timeline-plot',
      type: 'timeline-plot',
      severity: 'error',
      status: 'open',
      factGroup: 'ch2|thread:the lamp',
      reasoning: LAMP_NOTE,
      message: '"Chapter 14" does not pay off the thread "the lamp" that "Chapter 2" sets up.',
      modelMeta: { model: 'fake-1', promptTokens: 100, completionTokens: 20 },
    });
    expect(finding?.evidence).toEqual([expect.objectContaining({ docId: 'ch14', quote: 'The lamp was lit again.' })]);

    const [deterministic] = checkDrafts(state, withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'gone9' }] } }), ['plot.unresolved-thread']).drafts;
    expect(finding?.factGroup).toBe(deterministic?.factGroup);
    expect(finding?.factGroup).toBe(groupKey('ch2', 'thread:the lamp'));
  });

  it('is not a finding for an invented handle, or for a thread note on a document that lists no such thread', async () => {
    const { state, file } = book();
    const invented = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch14' ? extractionReply(request, [{ quote: 'The lamp was lit again.', note: 'thread "the mirror": nothing reflects' }]) : '{"spans": []}';
    });
    const first = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model: invented, approved: true, now: NOW });
    expect(invented.calls.filter((call) => !isExtraction(call))).toEqual([]);
    expect(first.file.findings).toEqual([]);

    const elsewhere = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch15' ? extractionReply(request, [{ quote: 'Nothing stirred in the hall.', note: LAMP_NOTE }]) : '{"spans": []}';
    });
    const second = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model: elsewhere, approved: true, now: NOW });
    expect(elsewhere.calls.filter((call) => !isExtraction(call))).toEqual([]);
    expect(second.file.findings).toEqual([]);
    expect(foreshadowingOf({ docId: 'ch15', from: 0, to: 1, quote: 'N', category: 'timeline-plot', note: LAMP_NOTE }, threadsPaidOffIn(state, file, 'ch15'))).toBeUndefined();
  });

  it('matches the note prefix and the handle without regard to case, and never the note’s prose', () => {
    const threads = threadsPaidOffIn(book().state, book().file, 'ch14');
    const span = (note: string) => ({ docId: 'ch14', from: 0, to: 4, quote: 'lamp', category: 'timeline-plot' as const, note });
    expect(foreshadowingOf(span('Thread "The Lamp": it is never lit'), threads)?.id).toBe('the lamp');
    expect(foreshadowingOf(span('the lamp was lit but nothing came of it'), threads)).toBeUndefined();
    expect(foreshadowingOf(span('a note about the lamp, with no prefix'), threads)).toBeUndefined();
  });

  it('yields one finding per declared thread paid off in the same scene', async () => {
    const { state } = book();
    const file = withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'ch14', note: NOTE }, { id: 'the key', payoff: 'ch14' }] } });
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      if (docIdOf(request.user) !== 'ch14') return '{"spans": []}';
      return extractionReply(request, [
        { quote: 'The lamp was lit again.', note: LAMP_NOTE },
        { quote: 'Smoke curled from the wick.', note: 'thread "the key": the key is never found' },
      ]);
    });
    const result = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model, approved: true, now: NOW });
    expect(model.calls.filter((call) => !isExtraction(call))).toEqual([]);
    expect(result.file.findings.map((finding) => finding.factGroup)).toEqual(['ch2|thread:the lamp', 'ch2|thread:the key']);
    expect(result.file.findings.map((finding) => finding.message)).toEqual([
      '"Chapter 14" does not pay off the thread "the lamp" that "Chapter 2" sets up.',
      '"Chapter 14" does not pay off the thread "the key" that "Chapter 2" sets up.',
    ]);
  });

  it('keeps a foreshadowing span out of the contradiction pairs, and counts both findings against maxFindings', async () => {
    const { state, file } = book();
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'contradictory', 'The smoke and the hall disagree.');
      if (docIdOf(request.user) === 'ch14') {
        return extractionReply(request, [
          { quote: 'The lamp was lit again.', note: LAMP_NOTE },
          { quote: 'Smoke curled from the wick.', note: '' },
        ]);
      }
      return docIdOf(request.user) === 'ch15' ? extractionReply(request, [{ quote: 'Nothing stirred in the hall.', note: '' }]) : '{"spans": []}';
    });
    const result = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model, approved: true, now: NOW });
    const verification = model.calls.filter((call) => !isExtraction(call));
    expect(verification).toHaveLength(1);
    expect(pairIdsOf(verification[0]!)).toEqual(['p1']);
    expect(verification[0]?.user).toContain('[[Smoke curled from the wick.]]');
    expect(verification[0]?.user).not.toContain('[[The lamp was lit again.]]');
    expect(verification[0]?.user).not.toContain(LAMP_NOTE);
    expect(verification[0]?.system).toBe(verificationPrompt([]).system);
    expect(result.file.findings.map((finding) => finding.factGroup).sort()).toEqual(['ch2|thread:the lamp', 'elena|age']);

    const capped = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'contradictory', 'The smoke and the hall disagree.');
      if (docIdOf(request.user) === 'ch14') {
        return extractionReply(request, [
          { quote: 'The lamp was lit again.', note: LAMP_NOTE },
          { quote: 'Smoke curled from the wick.', note: '' },
        ]);
      }
      return docIdOf(request.user) === 'ch15' ? extractionReply(request, [{ quote: 'Nothing stirred in the hall.', note: '' }]) : '{"spans": []}';
    });
    const limited = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' }, maxFindings: 1 }), { model: capped, approved: true, now: NOW });
    expect(limited.file.findings).toHaveLength(1);
    expect(limited.file.findings[0]?.factGroup).toBe('ch2|thread:the lamp');
    expect(limited.notes.some((note) => note.includes('further contradiction(s) not recorded'))).toBe(true);
  });

  it('lists the threads paid off in a document in binder order, skips a blank handle, and skips an archived setup scene', () => {
    const { state } = book();
    const nodeOf = (id: string) => state.manifest.tree.find((candidate) => candidate.id === id) as { order: number };
    // Siblings sort by order, then id: the tree array order (ch2 before ch15) is not the binder order.
    nodeOf('ch2').order = 20;
    nodeOf('ch15').order = 10;
    const file = withMeta({
      ch2: { threads: [{ id: ' the lamp ', payoff: 'ch14', note: NOTE }, { id: '   ', payoff: 'ch14' }] },
      ch15: { threads: [{ id: 'the key', payoff: 'ch14' }] },
    });
    expect(threadsPaidOffIn(state, file, 'ch14')).toEqual([
      { id: 'the key', setupDocId: 'ch15', setupTitle: 'Chapter 15' },
      { id: 'the lamp', setupDocId: 'ch2', setupTitle: 'Chapter 2', note: NOTE },
    ]);

    const archived = buildState({
      scenes: [
        { id: 'ch2', title: 'Chapter 2', body: 'A lamp stood on the sill.', status: 'archived' },
        { id: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again.' },
      ],
    });
    expect(threadsPaidOffIn(archived, withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'ch14' }] } }), 'ch14')).toEqual([]);
  });

  it('leaves the prompts, pairs and findings as on main when no thread is declared', async () => {
    const state = buildState({
      scenes: [
        { id: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again.' },
        { id: 'ch15', title: 'Chapter 15', body: 'Nothing stirred in the hall.' },
      ],
    });
    const file = emptyCoherenceFile();
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'contradictory', 'The two scenes disagree.');
      const quote = docIdOf(request.user) === 'ch14' ? 'The lamp was lit again.' : 'Nothing stirred in the hall.';
      // A note in the thread form names nothing when the document lists no thread: it stays an ordinary span.
      return extractionReply(request, [{ quote, note: 'thread "the lamp": the lamp is lit' }]);
    });
    const result = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model, approved: true, now: NOW });

    expect(threadsPaidOffIn(state, file, 'ch14')).toEqual([]);
    const baseline = extractionPrompt({ docId: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again.', categories: LLM_CATEGORIES, codex: '', storySoFar: '' });
    const plain = extractionPrompt({ docId: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again.', categories: LLM_CATEGORIES, codex: '', storySoFar: '', threads: [] });
    expect(plain).toEqual(baseline);
    const first = model.calls.find((call) => isExtraction(call) && docIdOf(call.user) === 'ch14');
    expect(first?.system).toBe(baseline.system);
    expect(first?.user).toBe(baseline.user);
    expect(verificationPrompt([]).system).not.toContain('declared thread');
    const verification = model.calls.filter((call) => !isExtraction(call));
    expect(verification).toHaveLength(1);
    expect(pairIdsOf(verification[0]!)).toEqual(['p1']);
    expect(result.file.findings).toHaveLength(1);
    expect(result.file.findings[0]).toMatchObject({ class: 'llm', checkId: 'llm:timeline-plot', type: 'timeline-plot' });
    expect(result.file.findings[0]?.factGroup).not.toContain('thread:');
  });
});
