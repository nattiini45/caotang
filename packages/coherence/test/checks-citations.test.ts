/**
 * The citation and authority register checks (#437) — coherence.md §5.4, sources-and-evidence.md §5.6.
 *
 * The register is the keys the codex's source and authority entries declare and the keys the shelf's sources declare; a body's
 * `[@key]` marks are read with csl.md §13's syntax; a shelf citation annotation is verified with `verifyAnchor`.
 */

import type { ReadingProjection, Source, SourceAnchor, SourceAnnotation } from '@caotang/store';
import { describe, expect, it } from 'vitest';

import { assembleInput, emptyCoherenceFile, runChecks, type DeterministicCheckId } from '../src/index.js';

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
