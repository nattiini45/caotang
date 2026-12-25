/** The coherence review host-model pair (agent-harness §3, "External-only rows"); its golden is in briefs.test.ts. */

import { describe, expect, it } from 'vitest';
import { addDocument, getBody, getRevision, setBody } from '@caotang/store';
import { emptyCoherenceFile } from '@caotang/coherence';
import { createBriefLedger } from '../src/index.js';
import { coherenceBriefRefusal } from '../src/tools/coherence-external.js';
import { callId, clock, ENTRY, LANDING, OPENED, refusalOf, STORM, valueOf } from './fixtures.js';
import { project, hostOf, apply, extractionParams, verificationReply, briefCoherence, external, expectNothingRecorded, verificationPhase } from './brief-host.js';

describe('coherence.brief and coherence.apply', () => {
  const scope = { mode: 'full' as const };

  it('returns extraction prompts, then verification prompts, and only the complete apply writes derived findings', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    expect(given.outputSchema).toEqual(given.documents[0]?.prompt.jsonSchemaHint);
    expect(given.documents.map((document) => document.docId)).toEqual([LANDING, STORM]);
    expect(given.documents[0]?.prompt.user).toContain('The ferry was late, as always.');
    expect(given.documents[0]?.prompt.system).toContain('factual');

    const extracted = verificationPhase(harness, given.applyWith, 'coherence-extracted');
    expect(extracted.phase).toBe('verification');
    expect(extracted.batches).toHaveLength(1);
    expect(extracted.outputSchema).toEqual(extracted.batches[0]?.prompt.jsonSchemaHint);
    expect(extracted.batches[0]?.pairIds).toEqual(['p1']);
    expect(extracted.batches[0]?.prompt.user).toContain('The ferry was late, as always.');
    expect(extracted.batches[0]?.prompt.user).toContain('The lamp failed.');
    expectNothingRecorded(state);

    const completed = apply(harness, 'coherence.apply', { ...extracted.applyWith, extraction: extractionParams, verification: [verificationReply] });
    const data = valueOf(completed).data as { phase: string; runId: string; findingsUpserted: number; status: string };
    expect(data).toMatchObject({ phase: 'complete', findingsUpserted: 1, status: 'complete' });
    expect(state.coherence?.runs).toHaveLength(1);
    expect(state.coherence?.runs[0]).toMatchObject({ kind: 'llm', model: 'external-model', status: 'complete', checkIds: ['llm:factual'] });
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]).toMatchObject({
      class: 'llm',
      checkId: 'llm:factual',
      severity: 'error',
      factGroup: `${ENTRY.toLowerCase()}|arrival`,
      reasoning: 'The ferry timing conflicts with the lamp failure.',
    });
    expect(state.coherence?.findings[0]?.evidence).toEqual([
      { docId: LANDING, quote: 'The ferry was late, as always.', from: 0, to: 30 },
      { docId: STORM, quote: 'The lamp failed.', from: 12, to: 28 },
    ]);
    expect((state.coherence?.reviewState as Record<string, { lastReviewedRevision: number }>)[LANDING]?.lastReviewedRevision).toBe(getRevision(state, LANDING));
  });

  it('records an empty review only when verification is an explicit empty list', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const empty = Object.fromEntries(given.documents.map((document) => [document.docId, JSON.stringify({ spans: [] })]));
    const prepared = verificationPhase(harness, given.applyWith, 'coherence-empty-prepare', empty);
    expect(prepared).toMatchObject({ phase: 'verification', batches: [] });
    expect(state.coherence?.runs ?? []).toEqual([]);

    const completed = apply(harness, 'coherence.apply', { ...prepared.applyWith, extraction: empty, verification: [] });
    expect(valueOf(completed).data).toMatchObject({ phase: 'complete', findingsUpserted: 0, status: 'complete' });
    expect(state.coherence?.runs).toHaveLength(1);
    expect(state.coherence?.findings ?? []).toEqual([]);
  });

  it('refuses a verification batch that does not judge every pair before anything is recorded', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const prepared = verificationPhase(harness, given.applyWith, 'coherence-incomplete-prepare');
    const incomplete = JSON.stringify({ verdicts: [] });
    const refused = apply(harness, 'coherence.apply', { ...prepared.applyWith, extraction: extractionParams, verification: [incomplete] });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toContain('judged 0 of 1 pairs');
    expectNothingRecorded(state);
  });

  it('refuses verification prompts over the response cap before returning them', () => {
    const state = project();
    const extraction: Record<string, string> = {};
    for (const docId of [LANDING, STORM]) {
      let body = '';
      const spans: { docId: string; from: number; to: number; quote: string; category: string }[] = [];
      for (let index = 0; index < 20; index += 1) {
        const label = `${docId}-fact-${index}-`;
        const quote = `${label}${'x'.repeat(300 - label.length)}`;
        spans.push({ docId, from: body.length, to: body.length + quote.length, quote, category: 'factual' });
        body = `${body}${quote}\n`;
      }
      setBody(state, docId, body);
      extraction[docId] = JSON.stringify({ spans });
    }
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const refused = refusalOf(external(harness, 'coherence.apply', { ...given.applyWith, extraction }, callId('coherence-over-cap')));
    expect(refused.code).toBe('limit-exceeded');
    expect(refused.message).toContain('32,000-token response cap');
    expect(refused.correctiveHint).toContain('narrow the scope');
    expectNothingRecorded(state);
  });

  it('refuses a scope over the twenty-document guard before a brief is minted', () => {
    const state = project();
    for (let index = 0; index < 19; index += 1) addDocument(state, { id: `n_REVIEW${String(index).padStart(4, '0')}`, parentId: 'manuscript', title: `Review ${index}`, body: `Fact ${index}.`, now: OPENED });
    const { harness } = hostOf(state);
    const refused = refusalOf(external(harness, 'coherence.brief', { scope, categories: ['factual'] }, callId('coherence-over-guard')));
    expect(refused.code).toBe('invalid-params');
    expect(refused.message).toContain('20-document guard');
    expect(refused.correctiveHint).toContain('one document at a time');
  });

  it('bounds parser notes before publishing and returning a completed review', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const valid = (JSON.parse(verificationReply) as { verdicts: unknown[] }).verdicts[0];
    const padded = JSON.stringify({ verdicts: [valid, ...Array.from({ length: 500 }, () => ({ pairId: 'unknown-pair' }))] });
    const prepared = verificationPhase(harness, given.applyWith, 'coherence-notes-prepare');
    const completed = apply(harness, 'coherence.apply', { ...prepared.applyWith, extraction: extractionParams, verification: [padded] });
    expect(completed.ok).toBe(true);
    const notes = state.coherence?.runs[0]?.notes ?? [];
    expect(notes.join('\n').length).toBeLessThan(4300);
    expect(notes.at(-1)).toContain('further parser notes were omitted');
    expect(state.coherence?.findings).toHaveLength(1);
  });

  it('binds verification replies to the extraction that formed their prompts', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const direct = refusalOf(external(harness, 'coherence.apply', { ...given.applyWith, extraction: extractionParams, verification: [verificationReply] }, callId('coherence-unprepared')));
    expect(direct.message).toContain('has not formed verification prompts');

    const prepared = verificationPhase(harness, given.applyWith, 'coherence-binding-prepare');
    expect(prepared.applyWith['briefId']).not.toBe(given.briefId);
    const substituted = { ...extractionParams, [STORM]: JSON.stringify({ spans: [] }) };
    const wrong = refusalOf(external(harness, 'coherence.apply', { ...prepared.applyWith, extraction: substituted, verification: [verificationReply] }, callId('coherence-wrong-extraction')));
    expect(wrong.message).toContain('another extraction');
    expectNothingRecorded(state);
  });

  it('refuses malformed extraction and verification replies before anything is recorded', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    const malformed = refusalOf(external(harness, 'coherence.apply', { ...given.applyWith, extraction: { ...extractionParams, [LANDING]: 'not json' } }, callId('coherence-bad-extraction')));
    expect(malformed.message).toContain('the reply is not JSON');

    const prepared = verificationPhase(harness, given.applyWith, 'coherence-malformed-prepare');
    const badVerification = refusalOf(external(harness, 'coherence.apply', { ...prepared.applyWith, extraction: extractionParams, verification: ['not json'] }, callId('coherence-bad-verification')));
    expect(badVerification.message).toContain('the reply is not JSON');
    expectNothingRecorded(state);
  });

  it('refuses a malformed scope in ask-rule preflight instead of throwing', () => {
    const state = project();
    const ledger = createBriefLedger({ now: () => clock.now() });
    const { harness } = hostOf(state, undefined, ledger);
    const given = briefCoherence(harness);
    const error = coherenceBriefRefusal(ledger, { ...given.applyWith, scope: null, extraction: extractionParams }, state);
    expect(error?.code).toBe('invalid-params');
    expect(error?.message).toContain('scope object');
  });

  it('refuses a stale brief after a scoped document changes', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefCoherence(harness);
    setBody(state, STORM, `${getBody(state, STORM)}\nAgain.`);
    const refused = refusalOf(external(harness, 'coherence.apply', { ...given.applyWith, extraction: extractionParams }, callId('coherence-stale')));
    expect(refused.code).toBe('revision-conflict');
    expect(refused.message).toContain('The Storm');
  });

  it('refuses an old brief when thread declarations change while the prompt text stays the same', () => {
    const state = project();
    const landing = state.manifest.tree.find((node) => node.id === LANDING)!;
    const title = landing.title;
    const declare = (thread: { readonly id: string; readonly payoff: string; readonly note?: string }): void => {
      state.coherence = { ...emptyCoherenceFile(), sceneMeta: { [LANDING]: { threads: [thread] } } };
    };
    const params = { scope: { mode: 'doc', docIds: [STORM] }, categories: ['timeline-plot'] };

    // These two declarations render the same prompt line: handle A with note C" set up in "T", and handle A" set up in "T": C with no note.
    declare({ id: 'A', payoff: STORM, note: `C" set up in "${title}"` });
    const { harness } = hostOf(state);
    const first = valueOf(external(harness, 'coherence.brief', params, callId('coherence-shape-one'))).data as {
      documents: { readonly prompt: { readonly system: string; readonly user: string } }[];
      applyWith: Record<string, unknown>;
    };
    expect(first.documents[0]?.prompt.user).toContain(`- thread ${LANDING}#1 "A" set up in "${title}": C" set up in "${title}"`);

    declare({ id: `A" set up in "${title}": C`, payoff: STORM });
    const second = valueOf(external(harness, 'coherence.brief', params, callId('coherence-shape-two'))).data as {
      documents: { readonly prompt: { readonly system: string; readonly user: string } }[];
    };
    expect(second.documents[0]?.prompt).toEqual(first.documents[0]?.prompt);

    const refused = refusalOf(external(harness, 'coherence.apply', { ...first.applyWith, extraction: { [STORM]: '{"spans": []}' } }, callId('coherence-shape-apply')));
    expect(refused.code).toBe('revision-conflict');
    expect(refused.message).toContain('the context the coherence brief assembled has changed');
  });
});
