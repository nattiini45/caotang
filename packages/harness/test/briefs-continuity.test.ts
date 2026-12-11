/** The continuity host-model pair (agent-harness §3, "External-only rows"); its golden is in briefs.test.ts. */

import { describe, expect, it } from 'vitest';
import { addDocument, getBody, setBody } from '@caotang/store';
import { CHAPTER_TWO, FRIEND, LANDING, OPENED, refusalOf, STORM, valueOf } from './fixtures.js';
import { project, hostOf, brief, briefOf, type Brief, external } from './brief-host.js';

describe('continuity.brief and continuity.apply', () => {
  const REPLY = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing'], quote: 'The ferry was late', note: 'The next chapter says the ferry was early.' }] });

  it('briefs the default manuscript scope, returns the output contract, and applies checked findings into the findings inbox without writing the manuscript', () => {
    const state = project();
    const beforeBody = getBody(state, LANDING);
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { aspects: ['timeline'] }).data) as Brief & { outputSchema?: unknown; scope?: unknown };
    expect(given.applyTool).toBe('continuity.apply');
    expect(given.outputSchema).toMatchObject({ title: 'Continuity findings' });
    expect(Array.isArray(given.scope)).toBe(true);
    expect(given.applyWith).toMatchObject({ briefId: given.briefId, aspects: ['timeline'] });
    const done = valueOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: REPLY }, 'continuity-apply'));
    expect(done.data).toMatchObject({ count: 1, aspects: ['timeline'] });
    expect(done.data).toMatchObject({ findings: [{ aspect: 'timeline', severity: 'major' }] });
    expect(getBody(state, LANDING)).toBe(beforeBody);
    expect(state.coherence?.runs).toHaveLength(1);
    expect(state.coherence?.runs[0]).toMatchObject({ kind: 'llm', checkIds: ['llm:timeline-plot'], status: 'complete' });
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]).toMatchObject({ checkId: 'llm:timeline-plot', type: 'timeline', severity: 'error', status: 'open', message: 'The next chapter says the ferry was early.' });
    expect(state.coherence?.findings[0]?.evidence?.[0]).toMatchObject({ docId: LANDING, quote: 'The ferry was late', from: 0 });
  });


  it('upserts the same verified finding instead of duplicating it, and keeps a writer verdict on a redetection', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const apply = (callId: string) => valueOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: REPLY }, callId));
    apply('continuity-first');
    apply('continuity-second');
    expect(state.coherence?.runs).toHaveLength(2);
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]?.runId).toBe(state.coherence?.runs[1]?.id);
    expect(state.coherence?.findings[0]?.createdByRunId).toBe(state.coherence?.runs[0]?.id);
    const finding = state.coherence?.findings[0];
    if (finding !== undefined) (finding as { status: string }).status = 'fixed';
    apply('continuity-third');
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]?.status).toBe('fixed');
    expect((state.coherence?.findings[0] as { redetections?: unknown[] } | undefined)?.redetections).toHaveLength(1);
    expect(state.coherence?.runs).toHaveLength(3);
  });

  it('refuses an uncited document or a quote that is not verbatim before anything is recorded', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const wrongDoc = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['Elsewhere'], quote: 'The ferry was late', note: 'x' }] }) }, 'wrong-doc'));
    expect(wrongDoc.message).toContain('not exactly one document in the scan scope');
    const wrongQuote = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing'], quote: 'not in the document', note: 'x' }] }) }, 'wrong-quote'));
    expect(wrongQuote.message).toContain('does not occur verbatim');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });


  it('deduplicates a repeated scope document and repeated citation before evidence is written', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING, LANDING], aspects: ['timeline'] }).data) as Brief & { scope?: unknown[] };
    expect(given.scope).toHaveLength(2);
    const reply = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing', 'The Landing'], quote: 'The ferry was late', note: 'x' }] });
    valueOf(external(harness, 'continuity.apply', { ...given.applyWith, reply }, 'deduped'));
    expect(state.coherence?.findings).toHaveLength(1);
    expect(state.coherence?.findings[0]?.evidence).toHaveLength(1);
  });

  it('refuses a quote verified in more than two cited documents before anything is recorded', () => {
    const state = project();
    setBody(state, STORM, `${getBody(state, STORM)}
The ferry was late`);
    setBody(state, FRIEND, 'The ferry was late');
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING, STORM, FRIEND], aspects: ['timeline'] }).data);
    const reply = JSON.stringify({ findings: [{ aspect: 'timeline', severity: 'major', docs: ['The Landing', 'The Storm', 'The Friend'], quote: 'The ferry was late', note: 'x' }] });
    const refused = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply }, 'too-much-evidence'));
    expect(refused.message).toContain('more than two cited documents');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });

  it('refuses a finding outside the requested aspects or a quote repeated in its document before anything is recorded', () => {
    const state = project();
    setBody(state, LANDING, `${getBody(state, LANDING)}
The ferry was late`);
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const wrongAspect = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: JSON.stringify({ findings: [{ aspect: 'characters', severity: 'major', docs: ['The Landing'], quote: 'The ferry was late', note: 'x' }] }) }, 'wrong-finding-aspect'));
    expect(wrongAspect.message).toContain('this brief did not ask for');
    const repeated = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: REPLY }, 'repeated-quote'));
    expect(repeated.message).toContain('occurs more than once');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });

  it('refuses malformed JSON with the parser’s own message, and an unknown briefId', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const malformed = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: 'not json' }, 'bad-json'));
    expect(malformed.message).toBe('the continuity reply was not valid JSON, so no findings were recorded');
    const unknown = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, briefId: 'b_0000000000', reply: REPLY }, 'unknown-brief'));
    expect(unknown.message).toContain('is not one this server holds');
  });

  it('refuses a changed scope or aspect list, and a document changed since the brief, before findings are accepted', () => {
    const state = project();
    const { harness } = hostOf(state);
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const wrongAspects = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, aspects: ['characters'], reply: REPLY }, 'wrong-aspects'));
    expect(wrongAspects.message).toContain('another continuity scope or aspect list');
    setBody(state, LANDING, `${getBody(state, LANDING)}
The boat was early.`);
    const stale = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: REPLY }, 'stale'));
    expect(stale.code).toBe('revision-conflict');
    expect(stale.message).toContain('"The Landing" has changed since the brief');
  });

  it('excludes a read-withheld document from a default scope before the rules evaluate, while an explicit scope still names it', () => {
    const state = project();
    addDocument(state, { id: 'n_SECRET0002', parentId: CHAPTER_TWO, title: 'The Hidden Ledger', body: 'The ledger is under the third stone.', now: OPENED });
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'continuity.scan', scope: { subtree: CHAPTER_TWO }, access: 'read', source: 'project' }] }));
    const given = briefOf(brief(harness, 'continuity.brief', {}).data) as Brief & { scope?: { id: string }[] };
    expect(given.scope?.some((node) => node.id === FRIEND || node.id === 'n_SECRET0002')).toBe(false);
    expect(JSON.stringify(given.messages)).not.toContain('third stone');
    valueOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: REPLY }, 'default-withheld'));
    expect(state.coherence?.findings).toHaveLength(1);
    const explicit = refusalOf(external(harness, 'continuity.brief', { scope: [FRIEND] }, 'explicit-withheld'));
    expect(explicit.code).toBe('permission-denied');
  });

  it('keeps a write-deny in a default scope while read-withheld documents are left out', () => {
    const state = project();
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'continuity.scan', scope: { subtree: LANDING }, access: 'write', source: 'project' }] }));
    const given = briefOf(brief(harness, 'continuity.brief', {}).data);
    const refused = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: REPLY }, 'default-write-denied'));
    expect(refused.code).toBe('permission-denied');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });

  it('holds a write-deny written for continuity.scan to the apply, and records nothing', () => {
    const state = project();
    const { harness } = hostOf(state, () => ({ rules: [{ effect: 'deny', tool: 'continuity.scan', scope: { subtree: LANDING }, access: 'write', source: 'project' }] }));
    const given = briefOf(brief(harness, 'continuity.brief', { scope: [LANDING], aspects: ['timeline'] }).data);
    const refused = refusalOf(external(harness, 'continuity.apply', { ...given.applyWith, reply: REPLY }, 'write-denied'));
    expect(refused.code).toBe('permission-denied');
    expect(state.coherence?.findings ?? []).toEqual([]);
    expect(state.coherence?.runs ?? []).toEqual([]);
  });

  it('refuses a scope over twenty documents before a brief is minted', () => {
    const state = project();
    for (let index = 0; index < 20; index += 1) addDocument(state, { id: `n_EXTRA${String(index).padStart(4, '0')}`, parentId: 'manuscript', title: `Extra ${index}`, body: 'x', now: OPENED });
    const { harness } = hostOf(state);
    const refused = refusalOf(external(harness, 'continuity.brief', {}, 'too-many'));
    expect(refused.message).toContain('at most 20 documents');
  });
});
