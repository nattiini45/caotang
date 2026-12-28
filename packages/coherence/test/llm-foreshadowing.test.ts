import { describe, expect, it } from 'vitest';

import {
  LLM_CATEGORIES,
  REVIEW_BUDGETS,
  computeReview,
  emptyCoherenceFile,
  extractionPrompt,
  foreshadowingOf,
  groupKey,
  parseExtraction,
  planReview,
  runReview,
  threadBindingOf,
  threadsByPayoff,
  type ReviewCheckpoint,
  threadsPaidOffIn,
  verificationPrompt,
} from '../src/index.js';

import { NOW, buildState, checkDrafts, withMeta } from './fixtures.js';
import { bodyOf, docIdOf, fake, isExtraction, pairIdsOf, recorder, verdictsFor } from './llm-fixtures.js';

const NOTE = 'The lamp must be lit again on stage.';
const LAMP_REF = 'ch2#1';
const LAMP_NOTE = `thread ${LAMP_REF}: the lamp is lit but pays nothing off`;
const LAMP_MESSAGE = '"Chapter 14" does not pay off the thread "the lamp" that "Chapter 2" sets up. Rewrite the payoff, or edit the thread on "Chapter 2".';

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
  it('lists a declared thread with a quote-free reference on the Stage 1 prompt of its payoff scene only', () => {
    const { state, file } = book();
    expect(threadsPaidOffIn(state, file, 'ch14').map((thread) => thread.ref)).toEqual([LAMP_REF]);
    const setupOnly = planReview(state, file, { scope: { mode: 'doc', docIds: ['ch2'] } });
    expect(setupOnly.promptPreview).not.toContain('Declared threads whose payoff is this document');
    const payoffOnly = planReview(state, file, { scope: { mode: 'doc', docIds: ['ch14'] } });
    expect(payoffOnly.promptPreview).toContain(`Declared threads whose payoff is this document:\n- thread ${LAMP_REF} "the lamp" set up in "Chapter 2": ${NOTE}`);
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
    expect(payoffCall?.system).toContain('thread n_7K2QX9M4A1#1:');
    expect(payoffCall?.user).toContain(`- thread ${LAMP_REF} "the lamp" set up in "Chapter 2": ${NOTE}`);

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
      message: LAMP_MESSAGE,
      modelMeta: { model: 'fake-1', promptTokens: 100, completionTokens: 20 },
    });
    expect(finding?.evidence).toEqual([expect.objectContaining({ docId: 'ch14', quote: 'The lamp was lit again.' })]);

    const [deterministic] = checkDrafts(state, withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'gone9' }] } }), ['plot.unresolved-thread']).drafts;
    expect(finding?.factGroup).toBe(deterministic?.factGroup);
    expect(finding?.factGroup).toBe(groupKey('ch2', 'thread:the lamp'));
  });

  it('is not a finding for an invented reference, a note with no reference, or a thread note on a document that lists no such thread', async () => {
    const { state, file } = book();
    const run = async (spansOn: string, spans: readonly SpanSpec[]) => {
      const model = fake((request) => {
        if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
        return docIdOf(request.user) === spansOn ? extractionReply(request, spans) : '{"spans": []}';
      });
      const result = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model, approved: true, now: NOW });
      expect(model.calls.filter((call) => !isExtraction(call))).toEqual([]);
      return result;
    };
    for (const note of [
      'thread ch99#1: an invented reference',
      'thread ch2#99: a reference that was never listed',
      'thread "the lamp" set up in "Chapter 2": the old handle-and-title form names no reference',
      'thread "ch2#1": a quoted reference is not the listed reference',
      'the lamp was lit, but the note has no prefix',
    ]) {
      expect((await run('ch14', [{ quote: 'The lamp was lit again.', note }])).file.findings).toEqual([]);
    }
    expect((await run('ch15', [{ quote: 'Nothing stirred in the hall.', note: LAMP_NOTE }])).file.findings).toEqual([]);
    expect(foreshadowingOf({ docId: 'ch15', from: 0, to: 1, quote: 'N', category: 'timeline-plot', note: LAMP_NOTE }, threadsPaidOffIn(state, file, 'ch15'))).toBeUndefined();
  });

  it('leaves a declared thread unjudged, and says so, when the review reads only the opening of its payoff', async () => {
    const state = buildState({
      scenes: [
        { id: 'ch2', title: 'Chapter 2', body: 'A lamp stood on the sill.' },
        { id: 'ch14', title: 'Chapter 14', body: `The lamp stayed dark. ${'x'.repeat(REVIEW_BUDGETS.focusTokens * 4)} The lamp was lit again.` },
      ],
    });
    const file = withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'ch14', note: NOTE }] } });
    const plan = planReview(state, file, { scope: { mode: 'full' } });
    expect(plan.promptPreview).not.toContain('Declared threads whose payoff is this document');
    expect(plan.threadBindings?.['ch14']).toBe(threadBindingOf([]));
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch14' ? extractionReply(request, [{ quote: 'The lamp stayed dark.', note: LAMP_NOTE }]) : '{"spans": []}';
    });
    const result = await runReview(state, file, plan, { model, approved: true, now: NOW });

    const payoffCall = model.calls.find((call) => isExtraction(call) && docIdOf(call.user) === 'ch14');
    expect(payoffCall?.system).not.toContain('Declared threads whose payoff is this document');
    expect(payoffCall?.user).not.toContain(LAMP_REF);
    expect(result.file.findings).toEqual([]);
    expect(result.run.notes).toContain('"Chapter 14" is longer than a review reads, so the threads it pays off were not judged');
  });

  it('tells two unjudged payoffs of one title apart, and drops the notice from a resumed review whose declarations are gone', async () => {
    const long = `The lamp stayed dark. ${'x'.repeat(REVIEW_BUDGETS.focusTokens * 4)}`;
    const state = buildState({
      scenes: [
        { id: 'ch2', title: 'Chapter 2', body: 'A lamp stood on the sill.' },
        { id: 'first', title: 'Interlude', body: long },
        { id: 'second', title: 'Interlude', body: long },
      ],
    });
    const declared = withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'first' }, { id: 'the key', payoff: 'second' }] } });
    const model = fake((request) => (isExtraction(request) ? '{"spans": []}' : verdictsFor(pairIdsOf(request), 'consistent', 'unused')));
    let saved: ReviewCheckpoint | undefined;
    const full = await computeReview(state, declared, planReview(state, declared, { scope: { mode: 'full' } }), { model, approved: true, onCheckpoint: async (checkpoint) => { saved = checkpoint; } });
    expect(full.notes.filter((note) => note.includes('longer than a review reads'))).toEqual([
      '"Interlude" (binder document 2) is longer than a review reads, so the threads it pays off were not judged',
      '"Interlude" (binder document 3) is longer than a review reads, so the threads it pays off were not judged',
    ]);

    const bare = withMeta({});
    const resumed = await computeReview(state, bare, planReview(state, bare, { scope: { mode: 'full' } }), { model, approved: true, resumeFrom: saved! });
    expect(resumed.notes.filter((note) => note.includes('longer than a review reads'))).toEqual([]);
  });

  it('lists no thread for a payoff that is withheld, archived or gone, whatever its length, and reports none of them unjudged', () => {
    const long = `The lamp stayed dark. ${'x'.repeat(REVIEW_BUDGETS.focusTokens * 4)}`;
    const state = buildState({
      scenes: [
        { id: 'ch2', title: 'Chapter 2', body: 'A lamp stood on the sill.' },
        { id: 'short', title: 'Chapter 13', body: 'The lamp was lit again.' },
        { id: 'long', title: 'Chapter 14', body: long },
        { id: 'old', title: 'Chapter 15', body: long, status: 'archived' },
      ],
    });
    const file = withMeta({ ch2: { threads: ['short', 'long', 'old', 'gone'].map((payoff) => ({ id: `to ${payoff}`, payoff })) } });
    const unjudged = new Set<string>();
    const index = threadsByPayoff(state, file, (node) => node.id === 'short' || node.id === 'long', unjudged);
    expect([...index.keys()]).toEqual([]);
    expect([...unjudged]).toEqual([]);
  });

  it('matches the reference without regard to case and only in a timeline-plot span, never the note’s prose', () => {
    const threads = threadsPaidOffIn(book().state, book().file, 'ch14');
    const span = (note: string, category: 'timeline-plot' | 'factual' = 'timeline-plot') => ({ docId: 'ch14', from: 0, to: 4, quote: 'lamp', category, note });
    expect(foreshadowingOf(span(`Thread ${LAMP_REF.toUpperCase()}: it is never lit`), threads)?.id).toBe('the lamp');
    expect(foreshadowingOf(span(LAMP_NOTE), threads)?.id).toBe('the lamp');
    expect(foreshadowingOf(span(LAMP_NOTE, 'factual'), threads)).toBeUndefined();
    expect(foreshadowingOf(span(`the ${LAMP_REF} was mentioned but the note has no prefix`), threads)).toBeUndefined();
    expect(foreshadowingOf(span('a note about the lamp, with no reference'), threads)).toBeUndefined();
  });

  it('keeps two identically titled setups with the same handle apart, and reports both when both fail', async () => {
    const state = buildState({
      scenes: [
        { id: 'ch2', title: 'Chapter', body: 'A lamp stood on the sill.' },
        { id: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again. Smoke curled from the wick.' },
        { id: 'ch15', title: 'Chapter', body: 'Another lamp stood there.' },
      ],
    });
    const file = withMeta({
      ch2: { threads: [{ id: 'the lamp', payoff: 'ch14', note: NOTE }] },
      ch15: { threads: [{ id: 'the lamp', payoff: 'ch14' }] },
    });
    const plan = planReview(state, file, { scope: { mode: 'full' } });
    const single = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch14' ? extractionReply(request, [{ quote: 'The lamp was lit again.', note: 'thread ch15#1: the second scene’s payoff fails' }]) : '{"spans": []}';
    });
    const one = await runReview(state, file, plan, { model: single, approved: true, now: NOW });
    const payoffCall = single.calls.find((call) => isExtraction(call) && docIdOf(call.user) === 'ch14');
    expect(payoffCall?.user).toContain(`- thread ch2#1 "the lamp" set up in "Chapter": ${NOTE}`);
    expect(payoffCall?.user).toContain('- thread ch15#1 "the lamp" set up in "Chapter"');
    expect(one.file.findings.map((finding) => finding.factGroup)).toEqual(['ch15|thread:the lamp']);

    const both = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch14'
        ? extractionReply(request, [
            { quote: 'The lamp was lit again.', note: 'thread ch15#1: the second scene’s payoff fails' },
            { quote: 'Smoke curled from the wick.', note: 'thread ch2#1: the first scene’s payoff fails' },
          ])
        : '{"spans": []}';
    });
    const two = await runReview(state, file, plan, { model: both, approved: true, now: NOW });
    expect(both.calls.filter((call) => !isExtraction(call))).toEqual([]);
    expect(two.file.findings.map((finding) => finding.factGroup).sort()).toEqual(['ch15|thread:the lamp', 'ch2|thread:the lamp']);
    const byGroup = new Map(two.file.findings.map((finding) => [finding.factGroup, finding] as const));
    expect(byGroup.get('ch15|thread:the lamp')?.evidence[0]?.quote).toBe('The lamp was lit again.');
    expect(byGroup.get('ch2|thread:the lamp')?.evidence[0]?.quote).toBe('Smoke curled from the wick.');
  });

  it('matches a report whose setup title and handle contain double quotes', async () => {
    const state = buildState({
      scenes: [
        { id: 'ch2', title: 'The "Lamp" Scene', body: 'A lamp stood on the sill.' },
        { id: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again.' },
      ],
    });
    const handle = 'the "lamp"';
    const file = withMeta({ ch2: { threads: [{ id: handle, payoff: 'ch14', note: NOTE }] } });
    const plan = planReview(state, file, { scope: { mode: 'full' } });
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch14'
        ? extractionReply(request, [{ quote: 'The lamp was lit again.', note: 'thread ch2#1: the "lamp" is never lit in "The "Lamp" Scene"' }])
        : '{"spans": []}';
    });
    const result = await runReview(state, file, plan, { model, approved: true, now: NOW });
    const payoffCall = model.calls.find((call) => isExtraction(call) && docIdOf(call.user) === 'ch14');
    expect(payoffCall?.user).toContain('- thread ch2#1 "the "lamp"" set up in "The "Lamp" Scene":');
    expect(model.calls.filter((call) => !isExtraction(call))).toEqual([]);
    expect(result.status).toBe('complete');
    expect(result.file.findings.map((finding) => finding.factGroup)).toEqual([`ch2|thread:${handle}`]);
    expect(result.file.findings[0]?.message).toBe('"Chapter 14" does not pay off the thread "the "lamp"" that "The "Lamp" Scene" sets up. Rewrite the payoff, or edit the thread on "The "Lamp" Scene".');
  });

  it('keeps two distinct thread reports at identical offsets, separately from an ordinary span at that range', async () => {
    const { state } = book();
    const file = withMeta({
      ch2: {
        threads: [
          { id: 'the lamp', payoff: 'ch14', note: NOTE },
          { id: 'the key', payoff: 'ch14' },
        ],
      },
    });
    // Sorted by handle: "the key" is ch2#1 and "the lamp" is ch2#2.
    const threads = threadsPaidOffIn(state, file, 'ch14');
    expect(threads.map((thread) => [thread.id, thread.ref])).toEqual([
      ['the key', 'ch2#1'],
      ['the lamp', 'ch2#2'],
    ]);
    const reply = JSON.stringify({
      spans: [
        { docId: 'ch14', from: 0, to: 22, quote: 'The lamp was lit again.', category: 'timeline-plot', note: 'thread ch2#2: the lamp pays nothing off' },
        { docId: 'ch14', from: 0, to: 22, quote: 'The lamp was lit again.', category: 'timeline-plot', note: 'thread ch2#1: the key is never found' },
        { docId: 'ch14', from: 0, to: 22, quote: 'The lamp was lit again.', category: 'timeline-plot', note: '' },
        { docId: 'ch14', from: 0, to: 22, quote: 'The lamp was lit again.', category: 'timeline-plot', note: 'thread ch2#2: the same declaration and range again' },
      ],
    });
    const parsed = parseExtraction(reply, { docId: 'ch14', body: 'The lamp was lit again.' }, threads);
    expect(parsed.spans.map((span) => span.note)).toEqual(['thread ch2#2: the lamp pays nothing off', 'thread ch2#1: the key is never found', '']);
    expect(parsed.notes).toEqual([]);

    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch14'
        ? extractionReply(request, [
            { quote: 'The lamp was lit again.', note: 'thread ch2#2: the lamp pays nothing off' },
            { quote: 'The lamp was lit again.', note: 'thread ch2#1: the key is never found' },
          ])
        : '{"spans": []}';
    });
    const result = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model, approved: true, now: NOW });
    expect(model.calls.filter((call) => !isExtraction(call))).toEqual([]);
    expect(result.file.findings.map((finding) => finding.factGroup).sort()).toEqual(['ch2|thread:the key', 'ch2|thread:the lamp']);
  });

  it('leaves threads out of a review that does not ask for the timeline-plot category', async () => {
    const { state, file } = book();
    const plan = planReview(state, file, { scope: { mode: 'full' }, categories: ['factual'] });
    expect(plan.promptPreview).not.toContain('Declared threads whose payoff is this document');
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch14' ? extractionReply(request, [{ quote: 'The lamp was lit again.', note: LAMP_NOTE, category: 'factual' }]) : '{"spans": []}';
    });
    const result = await runReview(state, file, plan, { model, approved: true, now: NOW });
    expect(model.calls.every(isExtraction)).toBe(true);
    expect(result.file.findings).toEqual([]);
    const payoffCall = model.calls.find((call) => docIdOf(call.user) === 'ch14');
    expect(payoffCall?.system).not.toContain('Declared threads whose payoff is this document');
  });

  it('yields one finding per declared thread paid off in the same scene', async () => {
    const { state } = book();
    const file = withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'ch14', note: NOTE }, { id: 'the key', payoff: 'ch14' }] } });
    const model = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      if (docIdOf(request.user) !== 'ch14') return '{"spans": []}';
      return extractionReply(request, [
        { quote: 'The lamp was lit again.', note: 'thread ch2#2: the lamp pays nothing off' },
        { quote: 'Smoke curled from the wick.', note: 'thread ch2#1: the key is never found' },
      ]);
    });
    const result = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model, approved: true, now: NOW });
    expect(model.calls.filter((call) => !isExtraction(call))).toEqual([]);
    expect(result.file.findings.map((finding) => finding.factGroup)).toEqual(['ch2|thread:the lamp', 'ch2|thread:the key']);
    expect(result.file.findings.map((finding) => finding.message)).toEqual([
      LAMP_MESSAGE,
      '"Chapter 14" does not pay off the thread "the key" that "Chapter 2" sets up. Rewrite the payoff, or edit the thread on "Chapter 2".',
    ]);
  });

  it('keeps a foreshadowing span out of the contradiction pairs, and names a dropped or merged foreshadowing finding in the run notes', async () => {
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

    // The cap keeps the foreshadowing finding first (its span comes earlier in the same scene) and drops the contradiction.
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
    expect(limited.notes).toContain('1 further contradiction(s) not recorded; raise maxFindings or narrow the scope');

    // The contradiction's span comes earlier in the same scene, so the cap drops the foreshadowing finding, and the note says so.
    const lateState = buildState({
      scenes: [
        { id: 'ch2', title: 'Chapter 2', body: 'A lamp stood on the sill.' },
        { id: 'ch14', title: 'Chapter 14', body: 'Smoke curled from the wick. The lamp was lit again.' },
        { id: 'ch15', title: 'Chapter 15', body: 'Nothing stirred in the hall.' },
      ],
    });
    const other = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'contradictory', 'The smoke and the hall disagree.');
      if (docIdOf(request.user) === 'ch14') {
        return extractionReply(request, [
          { quote: 'Smoke curled from the wick.', note: '' },
          { quote: 'The lamp was lit again.', note: LAMP_NOTE },
        ]);
      }
      return docIdOf(request.user) === 'ch15' ? extractionReply(request, [{ quote: 'Nothing stirred in the hall.', note: '' }]) : '{"spans": []}';
    });
    const limitedOther = await runReview(lateState, file, planReview(lateState, file, { scope: { mode: 'full' }, maxFindings: 1 }), { model: other, approved: true, now: NOW });
    expect(limitedOther.file.findings.map((finding) => finding.factGroup)).toEqual(['elena|age']);
    expect(limitedOther.notes).toContain('1 further foreshadowing finding(s) not recorded; raise maxFindings or narrow the scope');

    // Two spans naming the same thread in one scene fold into the one finding, and the note calls it a foreshadowing finding.
    const folding = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      if (docIdOf(request.user) !== 'ch14') return '{"spans": []}';
      return extractionReply(request, [
        { quote: 'The lamp was lit again.', note: LAMP_NOTE },
        { quote: 'Smoke curled from the wick.', note: LAMP_NOTE },
      ]);
    });
    const folded = await runReview(state, file, planReview(state, file, { scope: { mode: 'full' } }), { model: folding, approved: true, now: NOW });
    expect(folded.file.findings).toHaveLength(1);
    expect(folded.notes).toContain('1 repeated foreshadowing finding(s) merged into an earlier finding');
  });

  it('lists the threads paid off in a document in binder order, skips a blank or over-long handle, and skips an archived or excluded setup scene', async () => {
    const { state, file } = book();
    const nodeOf = (id: string) => state.manifest.tree.find((candidate) => candidate.id === id) as { order: number };
    // Siblings sort by order, then id: the tree array order (ch2 before ch15) is not the binder order.
    nodeOf('ch2').order = 20;
    nodeOf('ch15').order = 10;
    const ordered = withMeta({
      ch2: { threads: [{ id: ' the lamp ', payoff: 'ch14', note: NOTE }, { id: '   ', payoff: 'ch14' }, { id: 'x'.repeat(81), payoff: 'ch14' }] },
      ch15: { threads: [{ id: 'the key', payoff: 'ch14' }] },
    });
    // Sorted by handle within ch2: the blank is #1, "the lamp" is #2, the over-long handle is #3.
    expect(threadsPaidOffIn(state, ordered, 'ch14')).toEqual([
      { ref: 'ch15#1', id: 'the key', setupDocId: 'ch15', setupTitle: 'Chapter 15' },
      { ref: 'ch2#2', id: 'the lamp', setupDocId: 'ch2', setupTitle: 'Chapter 2', note: NOTE },
    ]);
    // The payoff index groups every declaration once, in binder order, and respects exclusions.
    expect((threadsByPayoff(state, ordered).get('ch14') ?? []).map((thread) => `${thread.ref}:${thread.id}`)).toEqual(['ch15#1:the key', 'ch2#2:the lamp']);
    expect(threadsByPayoff(state, ordered, () => true).size).toBe(0);
    expect(threadsPaidOffIn(state, withMeta({ ch2: { threads: [{ id: 'x'.repeat(80), payoff: 'ch14' }] } }), 'ch14')).toHaveLength(1);

    const archived = buildState({
      scenes: [
        { id: 'ch2', title: 'Chapter 2', body: 'A lamp stood on the sill.', status: 'archived' },
        { id: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again.' },
      ],
    });
    expect(threadsPaidOffIn(archived, withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'ch14' }] } }), 'ch14')).toEqual([]);

    // A withheld setup scene's reference, handle, title and note appear in no prompt and in no prompt preview.
    const withheld = new Set(['ch2']);
    const isExcluded = (node: { readonly id: string; readonly status?: string | null }) => node.status === 'archived' || withheld.has(node.id);
    const plan = planReview(state, file, { scope: { mode: 'full' }, isExcluded });
    expect([...plan.scopeDocIds].sort()).toEqual(['ch14', 'ch15']);
    expect(plan.promptPreview).not.toContain('Declared threads whose payoff is this document');
    expect(plan.promptPreview).not.toContain(`thread ${LAMP_REF}`);
    expect(plan.promptPreview).not.toContain(NOTE);
    expect(plan.promptPreview).not.toContain('Chapter 2');
    const model = fake((request) => (isExtraction(request) ? '{"spans": []}' : '{"verdicts": []}'));
    await runReview(state, file, plan, { model, approved: true, now: NOW, isExcluded });
    expect(model.calls.length).toBeGreaterThan(0);
    for (const call of model.calls) {
      const text = call.system + call.user;
      expect(text).not.toContain('Declared threads whose payoff is this document');
      expect(text).not.toContain(`thread ${LAMP_REF}`);
      expect(text).not.toContain(NOTE);
      expect(text).not.toContain('Chapter 2');
    }
  });

  it('keeps the token count of a thread finding when the review resumes', async () => {
    const { state, file } = book();
    const plan = planReview(state, file, { scope: { mode: 'full' } });
    const { checkpoints, onCheckpoint } = recorder();
    const first = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      const docId = docIdOf(request.user);
      if (docId === 'ch2') return '{"spans": []}';
      if (docId === 'ch14') return { content: extractionReply(request, [{ quote: 'The lamp was lit again.', note: LAMP_NOTE }]), usage: { promptTokens: 41, completionTokens: 7 } };
      return new Error('provider timed out');
    });
    const partial = await computeReview(state, file, plan, { model: first, approved: true, onCheckpoint });
    expect(partial.status).toBe('partial');
    const last = checkpoints[checkpoints.length - 1]!;
    expect(last.extractedDocIds).toEqual(['ch2', 'ch14']);
    expect(last.extractionUsage).toMatchObject({ ch14: { promptTokens: 41, completionTokens: 7 } });

    const resumed = fake((request) => (isExtraction(request) ? '{"spans": []}' : '{"verdicts": []}'));
    const again = await computeReview(state, file, plan, { model: resumed, approved: true, resumeFrom: last });
    expect(resumed.calls.filter(isExtraction).map((call) => docIdOf(call.user))).toEqual(['ch15']);
    expect(again.drafts).toHaveLength(1);
    expect(again.drafts[0]?.modelMeta).toEqual({ model: 'fake-1', promptTokens: 41, completionTokens: 7 });

    // An older checkpoint with no usage map still resumes, with the fallback of zero tokens.
    const legacy = { ...last, extractionUsage: undefined };
    const legacyRun = await computeReview(state, file, plan, { model: fake(() => '{"spans": []}'), approved: true, resumeFrom: legacy });
    expect(legacyRun.drafts).toHaveLength(1);
    expect(legacyRun.drafts[0]?.modelMeta).toEqual({ model: 'fake-1', promptTokens: 0, completionTokens: 0 });
  });

  it('does not retain a saved extraction when a handle is inserted before a reported thread, and refuses a legacy checkpoint with declarations', async () => {
    const { state, file } = book();
    const plan = planReview(state, file, { scope: { mode: 'full' } });
    const { checkpoints, onCheckpoint } = recorder();
    const first = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      const docId = docIdOf(request.user);
      if (docId === 'ch2') return '{"spans": []}';
      if (docId === 'ch14') return extractionReply(request, [{ quote: 'The lamp was lit again.', note: LAMP_NOTE }]);
      return new Error('provider timed out');
    });
    const partial = await computeReview(state, file, plan, { model: first, approved: true, onCheckpoint });
    expect(partial.status).toBe('partial');
    const saved = checkpoints[checkpoints.length - 1]!;
    expect(saved.extractedDocIds).toEqual(['ch2', 'ch14']);
    expect(saved.threadBindings).toEqual({
      ch2: threadBindingOf([]),
      ch14: threadBindingOf(threadsPaidOffIn(state, file, 'ch14')),
    });

    // Inserting "the key" before "the lamp" shifts the lamp's reference from ch2#1 to ch2#2. A fresh plan binds the new
    // declarations; the saved checkpoint, bound to the old ones, must not be retained under it.
    const shifted = withMeta({
      ch2: {
        threads: [
          { id: 'the lamp', payoff: 'ch14', note: NOTE },
          { id: 'the key', payoff: 'ch15' },
        ],
      },
    });
    const shiftedPlan = planReview(state, shifted, { scope: { mode: 'full' } });
    const resumed = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      const docId = docIdOf(request.user);
      if (docId === 'ch14') return extractionReply(request, [{ quote: 'The lamp was lit again.', note: 'thread ch2#2: the lamp is lit but pays nothing off' }]);
      return '{"spans": []}';
    });
    const again = await computeReview(state, shifted, shiftedPlan, { model: resumed, approved: true, resumeFrom: saved });
    expect(resumed.calls.filter(isExtraction).map((call) => docIdOf(call.user))).toEqual(['ch2', 'ch14', 'ch15']);
    expect(again.notes.some((note) => note.includes('thread declarations changed since the saved checkpoint'))).toBe(true);
    expect(again.drafts.map((draft) => draft.factGroup)).toEqual(['ch2|thread:the lamp']);

    // A checkpoint from before bindings existed is refused while the payoff has declarations to bind.
    const legacyModel = fake((request) => {
      if (!isExtraction(request)) return verdictsFor(pairIdsOf(request), 'consistent', 'unused');
      return docIdOf(request.user) === 'ch14' ? extractionReply(request, [{ quote: 'The lamp was lit again.', note: LAMP_NOTE }]) : '{"spans": []}';
    });
    const legacy = await computeReview(state, file, plan, { model: legacyModel, approved: true, resumeFrom: { ...saved, threadBindings: undefined } });
    expect(legacyModel.calls.filter(isExtraction).map((call) => docIdOf(call.user))).toEqual(['ch2', 'ch14', 'ch15']);
    expect(legacy.notes.some((note) => note.includes('thread declarations changed since the saved checkpoint'))).toBe(true);
    expect(legacy.drafts.map((draft) => draft.factGroup)).toEqual(['ch2|thread:the lamp']);
  });

  it('refuses to call the provider when a setup note changes after the preview was prepared', async () => {
    const { state, file } = book();
    const plan = planReview(state, file, { scope: { mode: 'doc', docIds: ['ch14'] } });
    expect(plan.threadBindings).toEqual({ ch14: threadBindingOf(threadsPaidOffIn(state, file, 'ch14')) });
    // The setup scene is outside the review scope; its note still changes the declarations the payoff prompt sends.
    const changed = withMeta({ ch2: { threads: [{ id: 'the lamp', payoff: 'ch14', note: 'A private note added after the preview.' }] } });
    const model = fake(() => '{"spans": []}');
    await expect(runReview(state, changed, plan, { model, approved: true, now: NOW })).rejects.toMatchObject({ code: 'review-plan-changed' });
    expect(model.calls).toEqual([]);

    // A plan from before bindings existed still runs while its payoffs have no declarations to bind.
    const none = buildState({ scenes: [{ id: 'ch14', title: 'Chapter 14', body: 'The lamp was lit again.' }] });
    const legacy = { ...planReview(none, emptyCoherenceFile(), { scope: { mode: 'full' } }), threadBindings: undefined };
    const answering = fake((request) => (isExtraction(request) ? '{"spans": []}' : '{"verdicts": []}'));
    const result = await runReview(none, emptyCoherenceFile(), legacy, { model: answering, approved: true, now: NOW });
    expect(result.status).toBe('complete');
    expect(answering.calls.filter(isExtraction)).toHaveLength(1);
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
      return extractionReply(request, [{ quote, note: `thread ${LAMP_REF}: the lamp is lit` }]);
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
