/**
 * The citation and authority register checks (#437) — coherence.md §5.4, sources-and-evidence.md §5.6.
 *
 * The register is the keys the codex's source and authority entries declare and the keys the shelf's sources declare; a body's
 * `[@key]` marks are read with csl.md §13's syntax; a shelf citation annotation is verified with `verifyAnchor`.
 */

import type { ReadingProjection, Source, SourceAnchor, SourceAnnotation } from '@caotang/store';
import { describe, expect, it } from 'vitest';

import { assembleInput, dismissFinding, emptyCoherenceFile, runChecks, runDeterministic, setFindingStatusForAgent, type DeterministicCheckId } from '../src/index.js';

import { NOW, buildState, detect, entry } from './fixtures.js';

const KEYED = 'c_7K2QX9M4A1';
const UNKEYED = 'c_8M3RY1N5B2';
const SOURCE_ID = 's_7K2QX9M4A1';
const OTHER_SOURCE = 's_8M3RY1N5B2';

const PROJECTION: ReadingProjection = {
  version: 1,
  extractor: 'test',
  pages: [{ width: 612, height: 792, lines: ['A plain sentence.', 'Another line.'] }],
};

function shelfSource(overrides: Partial<Source> = {}): Source {
  return {
    id: SOURCE_ID,
    kind: 'pdf',
    title: 'The Harbour Act',
    origin: { importedAt: NOW.toISOString(), via: 'file' },
    file: `sources/${SOURCE_ID}.pdf`,
    sha256: 'ABC',
    text: { extractor: 'test', sha256: 'DEF', pages: 1, extractedAt: NOW.toISOString() },
    addedAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

function anchor(exact: string, from = 0): SourceAnchor {
  return { address: { page: 0 }, from, to: from + exact.length, exact, prefix: '', suffix: '', sourceSha: 'ABC', textSha: 'DEF' };
}

function annotation(id: string, anchorValue: SourceAnchor, overrides: Partial<SourceAnnotation> = {}): SourceAnnotation {
  return {
    id,
    sourceId: SOURCE_ID,
    kind: 'citation',
    anchor: anchorValue,
    origin: 'writer',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

function draftsOf(state: ReturnType<typeof buildState>, ids: readonly DeterministicCheckId[], projections?: Map<string, ReadingProjection>) {
  const options = { detector: detect, ...(projections === undefined ? {} : { sourceProjections: projections }) };
  return runChecks(assembleInput(state, emptyCoherenceFile(), options).input, ids);
}

describe('citation.unregistered', () => {
  it('reports a key no codex source or authority declares, quoting the bracket in its document', () => {
    const state = buildState({
      scenes: [{ id: 'one', title: 'Chapter One', body: 'See [@smith2020] and [@ghost].' }],
      entries: [entry(KEYED, 'Smith', { type: 'source', citation: { bibliographyKey: 'smith2020' } })],
    });
    const out = draftsOf(state, ['citation.unregistered']);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]).toMatchObject({
      checkId: 'citation.unregistered',
      type: 'citation-unregistered',
      severity: 'warning',
      messageRef: { id: 'coherence.citation.unregistered' },
    });
    expect(out.drafts[0]?.message).toContain('[@ghost]');
    expect(out.drafts[0]?.message).toContain('ghost');
    const body = 'See [@smith2020] and [@ghost].';
    const from = body.indexOf('[@ghost]');
    expect(out.drafts[0]?.evidence).toEqual([{ docId: 'one', quote: '[@ghost]', from, to: from + '[@ghost]'.length }]);
  });

  it('accepts a key a shelf source or a codex authority carries, and ignores a citation inside code', () => {
    const state = buildState({
      scenes: [
        {
          id: 'one',
          title: 'Chapter One',
          body: 'See [@act1997], [@ref2020], `[@inline]` and:\n\n```\n[@fenced]\n```\n',
        },
      ],
      entries: [entry(KEYED, 'The Act', { type: 'authority', citation: { bibliographyKey: 'act1997' } })],
    });
    state.sources = {
      version: 1,
      sources: [shelfSource({ id: OTHER_SOURCE, kind: 'reference', bibliographyKey: 'ref2020', file: undefined, sha256: undefined, text: undefined })],
      annotations: [],
    };
    expect(draftsOf(state, ['citation.unregistered']).drafts).toEqual([]);
  });

  it('leaves an entry with no bibliography key out of the register', () => {
    const state = buildState({
      scenes: [{ id: 'one', title: 'Chapter One', body: 'No citations here.' }],
      entries: [entry(UNKEYED, 'A source with no key', { type: 'source' })],
    });
    expect(draftsOf(state, ['citation.unregistered']).drafts).toEqual([]);
  });
});

describe('citation.uncited', () => {
  it('reports each key-bearing register entry no scanned document cites, and quotes nothing', () => {
    const state = buildState({
      scenes: [{ id: 'one', title: 'Chapter One', body: 'Only [@act1997] is cited.' }],
      entries: [
        entry(KEYED, 'The Act', { type: 'authority', citation: { bibliographyKey: 'act1997' } }),
        entry(UNKEYED, 'Unused Work', { type: 'source', citation: { bibliographyKey: 'unused2020' } }),
      ],
    });
    state.sources = {
      version: 1,
      sources: [shelfSource({ bibliographyKey: 'ref2020' })],
      annotations: [],
    };
    const out = draftsOf(state, ['citation.uncited']);
    expect(out.drafts).toHaveLength(2);
    for (const draft of out.drafts) {
      expect(draft).toMatchObject({ checkId: 'citation.uncited', type: 'citation-uncited', severity: 'info', evidence: [] });
      expect(draft.messageRef?.id).toBe('coherence.citation.uncited');
    }
    expect(out.drafts.map((draft) => draft.message).sort()).toEqual([
      '"The Harbour Act" is in the register under the key "ref2020", but no scanned document cites it',
      '"Unused Work" is in the register under the key "unused2020", but no scanned document cites it',
    ]);
    expect(out.drafts.some((draft) => draft.factGroup === `${SOURCE_ID}|citation-uncited`.toLowerCase())).toBe(true);
  });

  it('says it was not evaluated when no document was scanned', () => {
    const state = buildState({
      scenes: [],
      entries: [entry(KEYED, 'Smith', { type: 'source', citation: { bibliographyKey: 'smith2020' } })],
    });
    const out = draftsOf(state, ['citation.uncited']);
    expect(out.drafts).toEqual([]);
    expect(out.notes).toEqual(['“A source or authority in the register is never cited” not evaluated: no scanned documents']);
  });
});

describe('citation.quote-mismatch and citation.pinpoint-missing', () => {
  it('passes a verified anchor and reports drifted, moved and ambiguous anchors as quote mismatches', () => {
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Quoted.' }] });
    state.sources = {
      version: 1,
      sources: [shelfSource()],
      annotations: [
        annotation('h_7K2QX9M4A1', anchor('A plain sentence.')),
        annotation('h_8M3RY1N5B2', anchor('Gone words.')),
        annotation('h_9P4SZ2Q6C3', anchor('Another line.', 2)),
        annotation('h_AQ5T03R7D4', anchor('e')),
      ],
    };
    const out = draftsOf(state, ['citation.quote-mismatch', 'citation.pinpoint-missing'], new Map([[SOURCE_ID, PROJECTION]]));
    expect(out.drafts).toHaveLength(3);
    const byType = new Map(out.drafts.map((draft) => [draft.type, draft]));
    expect([...byType.keys()].sort()).toEqual(['quote-ambiguous', 'quote-drifted', 'quote-moved']);
    expect(byType.get('quote-drifted')?.messageRef?.id).toBe('coherence.citation.quoteDrifted');
    expect(byType.get('quote-drifted')?.message).toContain('Gone words.');
    expect(byType.get('quote-moved')?.messageRef?.id).toBe('coherence.citation.quoteMoved');
    expect(byType.get('quote-ambiguous')?.messageRef?.id).toBe('coherence.citation.quoteAmbiguous');
    for (const draft of out.drafts) expect(draft).toMatchObject({ checkId: 'citation.quote-mismatch', severity: 'warning', evidence: [] });
  });

  it('reports a missing projection or changed source hash as a pinpoint missing, and names a source gone from the shelf', () => {
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Quoted.' }] });
    const changed = annotation('h_AQ5T03R7D4', { ...anchor('A plain sentence.'), sourceSha: 'OLD' });
    state.sources = {
      version: 1,
      sources: [shelfSource()],
      annotations: [
        annotation('h_7K2QX9M4A1', anchor('A plain sentence.'), { sourceId: OTHER_SOURCE }),
        changed,
      ],
    };
    const out = draftsOf(state, ['citation.quote-mismatch', 'citation.pinpoint-missing'], new Map([[SOURCE_ID, PROJECTION]]));
    expect(out.drafts).toHaveLength(2);
    for (const draft of out.drafts) expect(draft).toMatchObject({ checkId: 'citation.pinpoint-missing', type: 'pinpoint-missing', severity: 'warning' });
    expect(out.drafts.some((draft) => draft.messageRef?.id === 'coherence.citation.sourceGone' && draft.message.includes(OTHER_SOURCE))).toBe(true);
    expect(out.drafts.some((draft) => draft.messageRef?.id === 'coherence.citation.pinpointMissing' && draft.message.includes('The Harbour Act'))).toBe(true);
  });

  it('says the quote checks were not evaluated when the run read no projections', () => {
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Quoted.' }] });
    state.sources = { version: 1, sources: [shelfSource()], annotations: [annotation('h_7K2QX9M4A1', anchor('A plain sentence.'))] };
    const out = draftsOf(state, ['citation.quote-mismatch', 'citation.pinpoint-missing']);
    expect(out.drafts).toEqual([]);
    expect(out.notes).toContain('shelf quote checks not evaluated: the reading projections were not read for this run');
  });
});

describe('the register checks over repeated and restricted runs (#437)', () => {
  it('keeps [@Smith] and [@smith] as two findings and dismisses them independently', () => {
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'See [@Smith] and [@smith].' }] });
    const first = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'full' }, checks: ['citation.unregistered'], now: NOW, detector: detect });
    const open = first.file.findings.filter((finding) => finding.checkId === 'citation.unregistered');
    expect(open).toHaveLength(2);
    const upper = open.find((finding) => finding.message.includes('[@Smith]'));
    const lower = open.find((finding) => finding.message.includes('[@smith]'));
    if (upper === undefined || lower === undefined) throw new Error('fixture: expected both keys');
    expect(upper.factGroup).not.toBe(lower.factGroup);
    const dismissed = dismissFinding(first.file, upper.id, { reason: 'intentional' }, NOW);
    const again = runDeterministic(state, dismissed, { scope: { mode: 'full' }, checks: ['citation.unregistered'], now: NOW, detector: detect });
    expect(again.file.findings.find((finding) => finding.id === upper.id)?.status).toBe('dismissed');
    expect(again.file.findings.find((finding) => finding.id === lower.id)?.status).toBe('open');
  });

  it('does not run the quote checks or clear their findings when no projections were read', () => {
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Quoted.' }] });
    state.sources = { version: 1, sources: [shelfSource()], annotations: [annotation('h_7K2QX9M4A1', anchor('Gone words.'))] };
    const checks: DeterministicCheckId[] = ['citation.quote-mismatch', 'citation.pinpoint-missing'];
    const first = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'full' }, checks, now: NOW, detector: detect, sourceProjections: new Map([[SOURCE_ID, PROJECTION]]) });
    const warning = first.file.findings.find((finding) => finding.checkId === 'citation.quote-mismatch' && finding.status === 'open');
    if (warning === undefined) throw new Error('fixture: expected a quote warning');
    const blind = runDeterministic(state, first.file, { scope: { mode: 'full' }, checks, now: NOW, detector: detect });
    expect(blind.run.checkIds).toEqual([]);
    expect(blind.run.notes).toContain('shelf quote checks not evaluated: the reading projections were not read for this run');
    expect(blind.file.findings.find((finding) => finding.id === warning.id)?.status).toBe('open');
    // A supplied empty map is an evaluated scan: the missing projection is reported and the old warning clears.
    const empty = runDeterministic(state, first.file, { scope: { mode: 'full' }, checks, now: NOW, detector: detect, sourceProjections: new Map() });
    expect(empty.run.checkIds).toEqual(checks);
    expect(empty.file.findings.find((finding) => finding.id === warning.id)).toBeUndefined();
    expect(empty.file.findings.filter((finding) => finding.checkId === 'citation.pinpoint-missing' && finding.status === 'open')).toHaveLength(1);
  });

  it('refuses the agent’s fixed verdict for a quote finding when verification is unavailable, and accepts it once the annotation is gone', () => {
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Quoted.' }] });
    state.sources = { version: 1, sources: [shelfSource()], annotations: [annotation('h_7K2QX9M4A1', anchor('Gone words.'))] };
    const first = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'full' }, checks: ['citation.quote-mismatch'], now: NOW, detector: detect, sourceProjections: new Map([[SOURCE_ID, PROJECTION]]) });
    const warning = first.file.findings.find((finding) => finding.checkId === 'citation.quote-mismatch');
    if (warning === undefined) throw new Error('fixture: expected a quote warning');
    const request = { findingId: warning.id, status: 'fixed' };
    const blind = setFindingStatusForAgent(state, first.file, request, { now: NOW, detector: detect });
    expect(!blind.ok && blind.refusal).toBe('cannot-verify');
    const seen = setFindingStatusForAgent(state, first.file, request, { now: NOW, detector: detect, sourceProjections: new Map([[SOURCE_ID, PROJECTION]]) });
    expect(!seen.ok && seen.refusal).toBe('evidence-still-present');
    state.sources = { version: 1, sources: [shelfSource()], annotations: [] };
    const repaired = setFindingStatusForAgent(state, first.file, request, { now: NOW, detector: detect });
    expect(repaired.ok).toBe(true);
  });

  it('keeps an uncited finding when the scan is restricted or reads no document', () => {
    const entryFixture = entry(KEYED, 'The Act', { type: 'authority', citation: { bibliographyKey: 'act1997' } });
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Nothing cited.' }], entries: [entryFixture] });
    const first = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'full' }, checks: ['citation.uncited'], now: NOW, detector: detect });
    const card = first.file.findings.find((finding) => finding.checkId === 'citation.uncited' && finding.status === 'open');
    if (card === undefined) throw new Error('fixture: expected an uncited finding');
    const restricted = runDeterministic(state, first.file, { scope: { mode: 'full' }, checks: ['citation.uncited'], now: NOW, detector: detect, policyRestricted: true });
    expect(restricted.run.checkIds).toEqual(['citation.uncited']);
    expect(restricted.file.findings.find((finding) => finding.id === card.id)?.status).toBe('open');
    const empty = buildState({ scenes: [], entries: [entryFixture] });
    const noScenes = runDeterministic(empty, first.file, { scope: { mode: 'full' }, checks: ['citation.uncited'], now: NOW, detector: detect });
    expect(noScenes.run.checkIds).not.toContain('citation.uncited');
    expect(noScenes.file.findings.find((finding) => finding.id === card.id)?.status).toBe('open');
  });

  it('does not conclude a key is unregistered against a partial codex and preserves the earlier warning', () => {
    const state = buildState({
      scenes: [{ id: 'one', title: 'Chapter One', body: 'See [@smith2020] and [@ghost].' }],
      entries: [entry(KEYED, 'Smith', { type: 'authority', citation: { bibliographyKey: 'smith2020' } })],
    });
    const full = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'full' }, checks: ['citation.unregistered'], now: NOW, detector: detect });
    const ghost = full.file.findings.find((finding) => finding.checkId === 'citation.unregistered');
    if (ghost === undefined) throw new Error('fixture: expected the ghost key warning');
    expect(ghost.message).toContain('[@ghost]');
    // A read rule withheld the authority: the visible codex no longer carries smith2020, but the register is only partial.
    state.manifest.codex = [];
    const partial = runDeterministic(state, full.file, {
      scope: { mode: 'full' }, checks: ['citation.unregistered'], now: NOW, detector: detect, withheldCodexIds: [KEYED], policyRestricted: true,
    });
    expect(partial.run.checkIds).not.toContain('citation.unregistered');
    expect(partial.run.notes?.some((note) => note.includes('not evaluated: codex entries were withheld'))).toBe(true);
    expect(partial.file.findings.find((finding) => finding.id === ghost.id)?.status).toBe('open');
    expect(partial.file.findings.filter((finding) => finding.checkId === 'citation.unregistered')).toHaveLength(1);
  });

  it('caps quotes and evidence at code-point boundaries', () => {
    const exact = '😀'.repeat(100);
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Quoted.' }] });
    state.sources = { version: 1, sources: [shelfSource()], annotations: [annotation('h_7K2QX9M4A1', anchor(exact))] };
    const mismatch = draftsOf(state, ['citation.quote-mismatch'], new Map([[SOURCE_ID, PROJECTION]])).drafts[0];
    expect(mismatch?.message).toContain(`${'😀'.repeat(79)}…`);
    expect(mismatch?.message).not.toContain('😀'.repeat(80));
    expect(mismatch?.message).not.toContain('\uFFFD');
    const prefix = '😀'.repeat(299);
    const body = `[${prefix}@key]`;
    const unregistered = draftsOf(buildState({ scenes: [{ id: 'one', title: 'Chapter One', body }] }), ['citation.unregistered']).drafts[0];
    const evidence = unregistered?.evidence[0];
    expect(evidence).toBeDefined();
    expect([...(evidence?.quote ?? '')].length).toBe(300);
    expect(evidence?.quote.endsWith('😀')).toBe(true);
    expect(evidence?.to).toBe((evidence?.from ?? 0) + (evidence?.quote.length ?? 0));
    expect(unregistered?.message).not.toContain('\uFFFD');
  });
});

describe('reviewed scope and the agent’s verdict on uncited findings (#437)', () => {
  it('marks no document reviewed when every requested check was skipped', () => {
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Old text.' }] });
    state.sources = { version: 1, sources: [shelfSource()], annotations: [annotation('h_7K2QX9M4A1', anchor('Gone words.'))] };
    const base = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'full' }, checks: ['citation.unregistered'], now: NOW, detector: detect });
    const reviewedBefore = base.file.reviewState['one']?.lastReviewedRevision;
    expect(reviewedBefore).toBeDefined();
    const doc = state.documents.get('one');
    if (doc === undefined) throw new Error('fixture: missing scene');
    doc.body = 'New [@ghost] text.';
    doc.revision += 1;
    // A changed scan that asks only for a quote check with no projections runs nothing: the edit must stay unreviewed.
    const skipped = runDeterministic(state, base.file, { scope: { mode: 'changed' }, checks: ['citation.quote-mismatch'], now: NOW, detector: detect });
    expect(skipped.run.checkIds).toEqual([]);
    expect(skipped.file.reviewState['one']?.lastReviewedRevision).toBe(reviewedBefore);
    // The next unrestricted changed scan still reads the edited scene and reports its new citation.
    const changed = runDeterministic(state, skipped.file, { scope: { mode: 'changed' }, checks: ['citation.unregistered'], now: NOW, detector: detect });
    expect(changed.run.scope.docIds).toContain('one');
    expect(changed.file.findings.some((finding) => finding.checkId === 'citation.unregistered' && finding.message.includes('[@ghost]'))).toBe(true);
  });

  it('refuses to verify an uncited finding when no document was scanned', () => {
    const entryFixture = entry(KEYED, 'The Act', { type: 'authority', citation: { bibliographyKey: 'act1997' } });
    const state = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'Nothing cited.' }], entries: [entryFixture] });
    const first = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'full' }, checks: ['citation.uncited'], now: NOW, detector: detect });
    const card = first.file.findings.find((finding) => finding.checkId === 'citation.uncited');
    if (card === undefined) throw new Error('fixture: expected an uncited finding');
    const request = { findingId: card.id, status: 'fixed' };
    const empty = buildState({ scenes: [], entries: [entryFixture] });
    const blind = setFindingStatusForAgent(empty, first.file, request, { now: NOW, detector: detect });
    expect(!blind.ok && blind.refusal).toBe('cannot-verify');
    const cited = buildState({ scenes: [{ id: 'one', title: 'Chapter One', body: 'See [@act1997].' }], entries: [entryFixture] });
    const fixed = setFindingStatusForAgent(cited, first.file, request, { now: NOW, detector: detect });
    expect(fixed.ok).toBe(true);
  });
});


