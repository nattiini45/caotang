import type { CodexEntry } from '@caotang/store';
import { describe, expect, it } from 'vitest';

import {
  DETERMINISTIC_CHECK_LABELS,
  assembleInput,
  codexRevisionOf,
  emptyCoherenceFile,
  findingTypeLabel,
  runChecks,
  runDeterministic,
} from '../src/index.js';

import { LATER, NOW, buildState, checkDrafts, detect, entry } from './fixtures.js';

const DEFINITION = 'The party bound by this contract.';

function term(id: string, name: string, extra: Partial<CodexEntry> = {}): CodexEntry {
  return entry(id, name, { type: 'term', details: { definition: DEFINITION }, ...extra });
}

describe('term.used-not-defined (coherence.md §5.1)', () => {
  const state = (): ReturnType<typeof buildState> =>
    buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The Company shall pay the fee.' }],
      entries: [entry('c_COMPANY001', 'Company', { type: 'term' })],
    });

  it('warns when a term entry with no definition is used in the manuscript', () => {
    const out = checkDrafts(state(), emptyCoherenceFile(), ['term.used-not-defined']);
    expect(out.drafts).toHaveLength(1);
    const [finding] = out.drafts;
    expect(finding).toMatchObject({
      checkId: 'term.used-not-defined',
      type: 'used-not-defined',
      severity: 'warning',
      evidence: [],
      factGroup: 'c_company001|term:undefined',
    });
    expect(finding?.message).toBe('"Company" is used in the scanned manuscript but has no definition');
    expect(finding?.messageRef?.id).toBe('coherence.term.usedNotDefined');
    expect(findingTypeLabel(finding?.type ?? '')).toBe('Used but not defined');
  });

  it('is silent when the term has a definition, or is never used, or is not a term entry', () => {
    const defined = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The Company shall pay the fee.' }],
      entries: [term('c_COMPANY001', 'Company')],
    });
    expect(checkDrafts(defined, emptyCoherenceFile(), ['term.used-not-defined']).drafts).toEqual([]);
    const unused = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'Nothing here.' }],
      entries: [entry('c_COMPANY001', 'Company', { type: 'term' })],
    });
    expect(checkDrafts(unused, emptyCoherenceFile(), ['term.used-not-defined']).drafts).toEqual([]);
    const character = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The Company shall pay the fee.' }],
      entries: [entry('c_COMPANY001', 'Company')],
    });
    expect(checkDrafts(character, emptyCoherenceFile(), ['term.used-not-defined']).drafts).toEqual([]);
  });

  it('keeps a confirmed use when another scanned document has no mention counts, and notes the partial coverage', () => {
    const state = buildState({
      scenes: [
        { id: 'a', title: 'A', body: 'The Fee is due.' },
        { id: 'b', title: 'B', body: 'Nothing here.' },
      ],
      entries: [entry('c_FEE0000001', 'Fee', { type: 'term' })],
    });
    const revision = state.documents.get('a')?.revision ?? 0;
    const { input } = assembleInput(state, emptyCoherenceFile(), {
      mentions: (docId) =>
        docId === 'a'
          ? { docRevision: revision, codexRevision: codexRevisionOf(state.manifest.codex ?? []), hits: new Map([['c_FEE0000001', 1]]) }
          : undefined,
    });
    const out = runChecks(input, ['term.used-not-defined']);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]).toMatchObject({ checkId: 'term.used-not-defined', factGroup: 'c_fee0000001|term:undefined' });
    expect(out.notes.join(' ')).toContain('checked 1 of 2 scanned document(s)');
  });
});

describe('term.defined-not-used (coherence.md §5.1)', () => {
  const state = (body: string): ReturnType<typeof buildState> =>
    buildState({
      scenes: [{ id: 'clause', title: 'Clause', body }],
      entries: [term('c_INDEMN001', 'Indemnity')],
    });

  it('notes a defined term that is never used in the scanned manuscript', () => {
    const out = checkDrafts(state('The Company shall pay the fee.'), emptyCoherenceFile(), ['term.defined-not-used']);
    expect(out.drafts).toHaveLength(1);
    const [finding] = out.drafts;
    expect(finding).toMatchObject({
      checkId: 'term.defined-not-used',
      type: 'defined-not-used',
      severity: 'info',
      evidence: [],
      factGroup: 'c_indemn001|term:unused',
    });
    expect(finding?.message).toBe('"Indemnity" is defined but never used in the scanned manuscript');
    expect(finding?.messageRef?.id).toBe('coherence.term.definedNotUsed');
    expect(findingTypeLabel(finding?.type ?? '')).toBe('Defined but never used');
  });

  it('is silent when the term is used, and says so when mention counts are unavailable', () => {
    expect(checkDrafts(state('The Indemnity covers the loss.'), emptyCoherenceFile(), ['term.defined-not-used']).drafts).toEqual([]);
    const skipped = checkDrafts(state('The Indemnity covers the loss.'), emptyCoherenceFile(), ['term.defined-not-used'], {});
    expect(skipped.drafts).toEqual([]);
    expect(skipped.notes[0]).toContain('not evaluated: mention counts are unavailable for 1 scanned document(s)');
  });

  it('raises nothing in a project with no term entry', () => {
    const noTerms = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The Company shall pay the fee.' }],
      entries: [entry('c_COMPANY001', 'Company')],
    });
    expect(checkDrafts(noTerms, emptyCoherenceFile(), ['term.defined-not-used']).drafts).toEqual([]);
  });

  it('keeps the complete-count requirement: a defined term with a missing count is not reported', () => {
    const state = buildState({
      scenes: [
        { id: 'a', title: 'A', body: 'Nothing here.' },
        { id: 'b', title: 'B', body: 'Nothing here either.' },
      ],
      entries: [term('c_INDEMN001', 'Indemnity')],
    });
    const revision = state.documents.get('a')?.revision ?? 0;
    const { input } = assembleInput(state, emptyCoherenceFile(), {
      mentions: (docId) =>
        docId === 'a'
          ? { docRevision: revision, codexRevision: codexRevisionOf(state.manifest.codex ?? []), hits: new Map() }
          : undefined,
    });
    const out = runChecks(input, ['term.defined-not-used']);
    expect(out.drafts).toEqual([]);
    expect(out.notes[0]).toContain('not evaluated: mention counts are unavailable for 1 scanned document(s)');
  });
});

describe('term.defined-twice (coherence.md §5.1)', () => {
  it('warns when two defined term entries answer to the same spelling', () => {
    const state = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The Company shall pay.' }],
      entries: [term('c_AAAA000001', 'Company'), term('c_BBBB000002', 'Purchaser', { aliases: ['Company'] })],
    });
    const out = checkDrafts(state, emptyCoherenceFile(), ['term.defined-twice']);
    expect(out.drafts).toHaveLength(1);
    const [finding] = out.drafts;
    expect(finding).toMatchObject({
      checkId: 'term.defined-twice',
      type: 'defined-twice',
      severity: 'warning',
      evidence: [],
      factGroup: 'c_aaaa000001+c_bbbb000002|term:company',
    });
    expect(finding?.message).toBe('"Company" and "Purchaser" both define "Company"');
    expect(finding?.messageRef?.id).toBe('coherence.term.definedTwice');
    expect(findingTypeLabel(finding?.type ?? '')).toBe('Defined twice');
  });

  it('is silent for distinct terms, and for a duplicate spelling that is not defined', () => {
    const distinct = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The Company and the Purchaser shall pay.' }],
      entries: [term('c_AAAA000001', 'Company'), term('c_BBBB000002', 'Purchaser')],
    });
    expect(checkDrafts(distinct, emptyCoherenceFile(), ['term.defined-twice']).drafts).toEqual([]);
    const stub = buildState({
      entries: [term('c_AAAA000001', 'Company'), entry('c_BBBB000002', 'Company', { type: 'term' })],
    });
    expect(checkDrafts(stub, emptyCoherenceFile(), ['term.defined-twice']).drafts).toEqual([]);
    expect(checkDrafts(buildState({ entries: [entry('c_COMPANY001', 'Company')] }), emptyCoherenceFile(), ['term.defined-twice']).drafts).toEqual([]);
  });

  it('treats composed and decomposed accented spellings as the same term', () => {
    const state = buildState({ entries: [term('c_AAAA000001', 'Café'), term('c_BBBB000002', 'Cafe\u0301')] });
    const out = checkDrafts(state, emptyCoherenceFile(), ['term.defined-twice']);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]).toMatchObject({ checkId: 'term.defined-twice', factGroup: 'c_aaaa000001+c_bbbb000002|term:café' });
    expect(out.drafts[0]?.message).toBe('"Café" and "Cafe\u0301" both define "Café"');
  });
});

describe('term.capitalisation (coherence.md §5.1)', () => {
  const state = (body: string, extra: Partial<CodexEntry> = {}): ReturnType<typeof buildState> =>
    buildState({
      scenes: [{ id: 'clause', title: 'Clause', body }],
      entries: [term('c_COMPANY001', 'Company', extra)],
    });

  it('warns when the manuscript writes a term in another capitalisation', () => {
    const out = checkDrafts(state('The company shall pay the fee.'), emptyCoherenceFile(), ['term.capitalisation']);
    expect(out.drafts).toHaveLength(1);
    const [finding] = out.drafts;
    expect(finding).toMatchObject({
      checkId: 'term.capitalisation',
      type: 'inconsistent-capitalisation',
      severity: 'warning',
      factGroup: 'c_company001|term:capitalisation',
    });
    expect(finding?.message).toBe('"Company" is written "company" in "Clause", not "Company"');
    expect(finding?.messageRef?.id).toBe('coherence.term.capitalisation');
    expect(finding?.evidence.map((passage) => passage.docId)).toEqual(['clause']);
    expect(finding?.evidence[0]?.quote).toContain('company');
    expect(finding?.expected).toBe('write the term as its codex entry spells it');
    expect(findingTypeLabel(finding?.type ?? '')).toBe('Inconsistent capitalisation');
  });

  it('accepts the declared spelling and a declared alias, and ignores a case-sensitive entry', () => {
    expect(checkDrafts(state('The Company shall pay the fee.'), emptyCoherenceFile(), ['term.capitalisation']).drafts).toEqual([]);
    expect(
      checkDrafts(state('The Purchaser shall pay the fee.', { aliases: ['Purchaser'] }), emptyCoherenceFile(), ['term.capitalisation']).drafts,
    ).toEqual([]);
    expect(
      checkDrafts(state('The company shall pay the fee.', { caseSensitive: true }), emptyCoherenceFile(), ['term.capitalisation']).drafts,
    ).toEqual([]);
  });

  it('warns for a case variant of a declared alias and asks for the declared spelling', () => {
    const out = checkDrafts(state('The purchaser shall pay the fee.', { aliases: ['Purchaser'] }), emptyCoherenceFile(), ['term.capitalisation']);
    expect(out.drafts).toHaveLength(1);
    const [finding] = out.drafts;
    expect(finding?.message).toBe('"Company" is written "purchaser" in "Clause", not "Purchaser"');
    expect(finding?.expected).toBe('write the term as its codex entry spells it');
    expect(finding?.messageRef?.values).toMatchObject({ found: 'purchaser', declared: 'Purchaser' });
  });

  it('raises nothing in a project with no term entry', () => {
    const noTerms = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The company shall pay the fee.' }],
      entries: [entry('c_COMPANY001', 'Company')],
    });
    expect(checkDrafts(noTerms, emptyCoherenceFile(), ['term.capitalisation']).drafts).toEqual([]);
  });

  it('keeps the codex boundary and exclusion rules', () => {
    expect(checkDrafts(state('The Companytown grew quiet.'), emptyCoherenceFile(), ['term.capitalisation']).drafts).toEqual([]);
    expect(checkDrafts(state('Companytown has a company.'), emptyCoherenceFile(), ['term.capitalisation']).drafts).toHaveLength(1);
    expect(
      checkDrafts(state('The company policy applies.', { exclude: ['Company policy'] }), emptyCoherenceFile(), ['term.capitalisation']).drafts,
    ).toEqual([]);
  });

  it('keeps leftmost-longest: a longer declared alias wins over a shorter match at the same start', () => {
    const overlapping = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The Company Secretary shall act.' }],
      entries: [term('c_COMPANY001', 'company', { aliases: ['Company Secretary'] })],
    });
    expect(checkDrafts(overlapping, emptyCoherenceFile(), ['term.capitalisation']).drafts).toEqual([]);
  });

  it('matches on the codex canonical form: typographic apostrophes and decomposed accents', () => {
    const apostrophe = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The company’s seal is fixed.' }],
      entries: [term('c_COMPANY001', "Company's")],
    });
    const out = checkDrafts(apostrophe, emptyCoherenceFile(), ['term.capitalisation']);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]?.message).toBe('"Company\'s" is written "company\'s" in "Clause", not "Company\'s"');

    const accent = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The cafe\u0301 is open.' }],
      entries: [term('c_CAFE000001', 'Café')],
    });
    const accented = checkDrafts(accent, emptyCoherenceFile(), ['term.capitalisation']);
    expect(accented.drafts).toHaveLength(1);
    expect(accented.drafts[0]?.message).toBe('"Café" is written "café" in "Clause", not "Café"');
    const sameCase = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body: 'The Cafe\u0301 is open.' }],
      entries: [term('c_CAFE000001', 'Café')],
    });
    expect(checkDrafts(sameCase, emptyCoherenceFile(), ['term.capitalisation']).drafts).toEqual([]);
  });

  it('judges only the spans the codex scan awards to the term, not a prefix of a longer entry', () => {
    const overlapping = (body: string): ReturnType<typeof buildState> =>
      buildState({
        scenes: [{ id: 'clause', title: 'Clause', body }],
        entries: [term('c_COMPANY001', 'Company'), term('c_POLICY0001', 'company policy')],
      });
    expect(checkDrafts(overlapping('The company policy applies.'), emptyCoherenceFile(), ['term.capitalisation']).drafts).toEqual([]);
    const mixed = checkDrafts(overlapping('The company policy applies. She said the company agrees.'), emptyCoherenceFile(), ['term.capitalisation']);
    expect(mixed.drafts).toHaveLength(1);
    expect(mixed.drafts[0]?.factGroup).toBe('c_company001|term:capitalisation');
  });

  it('selects its example among the scenes in scope before deduplicating, keeping the full codex for matching', () => {
    const state = buildState({
      scenes: [
        { id: 'outside', title: 'Outside', body: 'The company shall pay.' },
        { id: 'inside', title: 'Inside', body: 'The company agrees.' },
      ],
      entries: [term('c_COMPANY001', 'Company')],
    });
    const { file } = runDeterministic(state, emptyCoherenceFile(), {
      scope: { mode: 'doc', docIds: ['inside'] },
      now: NOW,
      detector: detect,
      checks: ['term.capitalisation'],
    });
    const found = file.findings.filter((finding) => finding.checkId === 'term.capitalisation');
    expect(found).toHaveLength(1);
    expect(found[0]?.evidence.map((passage) => passage.docId)).toEqual(['inside']);
  });

  it('keeps one finding per affected document so a later full scan does not clear one that is still wrong', () => {
    const state = buildState({
      scenes: [
        { id: 'a', title: 'A', body: 'The flux applies.' },
        { id: 'b', title: 'B', body: 'The flux agrees.' },
      ],
      entries: [term('c_FLUX000001', 'Flux')],
    });
    const checks = ['term.capitalisation'] as const;
    const scoped = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'doc', docIds: ['b'] }, now: NOW, detector: detect, checks: [...checks] });
    expect(scoped.file.findings).toHaveLength(1);
    expect(scoped.file.findings[0]?.evidence.map((passage) => passage.docId)).toEqual(['b']);
    const full = runDeterministic(state, scoped.file, { scope: { mode: 'full' }, now: LATER, detector: detect, checks: [...checks] });
    expect(
      full.file.findings
        .filter((finding) => finding.checkId === 'term.capitalisation')
        .map((finding) => finding.evidence[0]?.docId)
        .sort(),
    ).toEqual(['a', 'b']);
  });
});

describe('the defined-term check words (coherence.md §5.1)', () => {
  it('names a used term without a definition in plain words', () => {
    expect(DETERMINISTIC_CHECK_LABELS['term.used-not-defined']).toBe('A term is used without a definition');
  });
});

describe('term.used-before-definition (coherence.md §5.1)', () => {
  const DEFINITIONS = 'In this agreement, the Effective Date means the day it is signed.';
  const FROM = DEFINITIONS.indexOf('Effective Date');
  const defined = (sources: CodexEntry['sources']): CodexEntry =>
    term('c_EFFECTIVE1', 'Effective Date', {
      sources: sources.map((source) => ({ ...source, quote: 'Effective Date', from: FROM, to: FROM + 'Effective Date'.length })),
    });

  it('warns when a term is used before the source the codex declares as its definition', () => {
    const state = buildState({
      scenes: [
        { id: 'opening', title: 'Opening', body: 'The Effective Date is the first day.' },
        { id: 'definitions', title: 'Definitions', body: DEFINITIONS },
      ],
      entries: [defined([{ docId: 'definitions', quote: '', extractedAt: '2026-10-01T09:00:00.000Z' }])],
    });
    const out = checkDrafts(state, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(out.drafts).toHaveLength(1);
    const [finding] = out.drafts;
    expect(finding).toMatchObject({
      checkId: 'term.used-before-definition',
      type: 'used-before-definition',
      severity: 'warning',
      factGroup: 'c_effective1|term:before-definition',
    });
    expect(finding?.message).toBe('"Effective Date" is used in "Opening" before its definition in "Definitions"');
    expect(finding?.messageRef?.id).toBe('coherence.term.usedBeforeDefinition');
    expect(finding?.evidence.map((passage) => passage.docId)).toEqual(['opening']);
    expect(finding?.evidence[0]?.quote).toContain('Effective Date');
    expect(findingTypeLabel(finding?.type ?? '')).toBe('Used before its definition');
  });

  it('is silent when the definition comes first, and notes a defined term with no source in the scanned documents', () => {
    const ordered = buildState({
      scenes: [
        { id: 'definitions', title: 'Definitions', body: DEFINITIONS },
        { id: 'opening', title: 'Opening', body: 'The Effective Date is the first day.' },
      ],
      entries: [defined([{ docId: 'definitions', quote: '' }])],
    });
    expect(checkDrafts(ordered, emptyCoherenceFile(), ['term.used-before-definition']).drafts).toEqual([]);

    const unsourced = buildState({
      scenes: [{ id: 'opening', title: 'Opening', body: 'The Effective Date is the first day.' }],
      entries: [term('c_EFFECTIVE1', 'Effective Date')],
    });
    const out = checkDrafts(unsourced, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(out.drafts).toEqual([]);
    expect(out.notes).toContain('1 defined term(s) declare no definition source in the scanned document(s); not compared');
  });

  it('uses the full codex scan for the first mention, so a longer entry in an earlier scene is not an early use', () => {
    const definitions = 'In this agreement, Company means the buyer.';
    const state = buildState({
      scenes: [
        { id: 'opening', title: 'Opening', body: 'The Company Policy applies to every purchase.' },
        { id: 'definitions', title: 'Definitions', body: definitions },
      ],
      entries: [
        term('c_COMPANY001', 'Company', {
          sources: [
            {
              docId: 'definitions',
              quote: 'Company',
              from: definitions.indexOf('Company'),
              to: definitions.indexOf('Company') + 'Company'.length,
            },
          ],
        }),
        term('c_POLICY0001', 'Company Policy'),
      ],
    });
    const out = checkDrafts(state, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(out.drafts).toEqual([]);
  });

  it('relocates a stale stored definition offset from its quote before comparing a same-document use', () => {
    const body = 'The Effective Date is today. In this agreement, the Effective Date means the day it is signed.';
    const quote = 'the Effective Date means the day it is signed.';
    const stale = body.indexOf('Effective Date');
    const state = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body }],
      entries: [
        term('c_EFFECTIVE1', 'Effective Date', {
          sources: [{ docId: 'clause', quote, from: stale, to: stale + quote.length }],
        }),
      ],
    });
    const out = checkDrafts(state, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(out.drafts).toHaveLength(1);
    expect(out.drafts[0]?.factGroup).toBe('c_effective1|term:before-definition');
  });

  it('locates a definition whose older source omits the stored offset', () => {
    const body = 'The Effective Date is today. In this agreement, the Effective Date means the day it is signed.';
    const quote = 'the Effective Date means the day it is signed.';
    const state = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body }],
      entries: [term('c_EFFECTIVE1', 'Effective Date', { sources: [{ docId: 'clause', quote }] })],
    });
    const out = checkDrafts(state, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(out.drafts).toHaveLength(1);
  });

  it('compares only document order when the definition position cannot be verified, and notes the same-document case', () => {
    const ambiguousBody = 'Effective Date here. Effective Date there.';
    const entries = [term('c_EFFECTIVE1', 'Effective Date', { sources: [{ docId: 'defs', quote: 'Effective Date' }] })];
    const same = buildState({ scenes: [{ id: 'defs', title: 'Definitions', body: ambiguousBody }], entries });
    const out = checkDrafts(same, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(out.drafts).toEqual([]);
    expect(out.notes.join(' ')).toContain('no verified definition position in the scene that uses them');
    const earlier = buildState({
      scenes: [
        { id: 'opening', title: 'Opening', body: 'The Effective Date is today.' },
        { id: 'defs', title: 'Definitions', body: ambiguousBody },
      ],
      entries,
    });
    const found = checkDrafts(earlier, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(found.drafts).toHaveLength(1);
    expect(found.drafts[0]?.message).toBe('"Effective Date" is used in "Opening" before its definition in "Definitions"');
  });

  it('does not trust an empty quote with a stored offset, so an unverified site raises no warning', () => {
    const body = 'The Effective Date is today. In this agreement, the Effective Date means the day it is signed.';
    const state = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body }],
      entries: [
        term('c_EFFECTIVE1', 'Effective Date', {
          sources: [{ docId: 'clause', quote: '', from: body.indexOf('the Effective Date means') }],
        }),
      ],
    });
    const out = checkDrafts(state, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(out.drafts).toEqual([]);
    expect(out.notes.join(' ')).toContain('no verified definition position in the scene that uses them');
  });

  it('keeps the earliest document unresolved when one of its sites could be earlier than a verified one', () => {
    const body = 'Effective Date here. Effective Date there.';
    const state = buildState({
      scenes: [{ id: 'clause', title: 'Clause', body }],
      entries: [
        term('c_EFFECTIVE1', 'Effective Date', {
          sources: [
            { docId: 'clause', quote: 'Effective Date' },
            { docId: 'clause', quote: 'Effective Date there.', from: body.indexOf('Effective Date there.') },
          ],
        }),
      ],
    });
    const out = checkDrafts(state, emptyCoherenceFile(), ['term.used-before-definition']);
    expect(out.drafts).toEqual([]);
    expect(out.notes.join(' ')).toContain('no verified definition position in the scene that uses them');
  });

  it('keeps an ordering warning when a rescan no longer reads the definition document', () => {
    const definition = 'Flux means flow.';
    const flux = term('c_FLUX000001', 'Flux', { sources: [{ docId: 'definition', quote: definition }] });
    const full = buildState({
      scenes: [
        { id: 'use', title: 'Use', body: 'Flux is useful.' },
        { id: 'definition', title: 'Definition', body: definition },
      ],
      entries: [flux],
    });
    const first = runDeterministic(full, emptyCoherenceFile(), {
      scope: { mode: 'full' },
      now: NOW,
      detector: detect,
      checks: ['term.used-before-definition'],
    });
    expect(first.file.findings.filter((finding) => finding.checkId === 'term.used-before-definition')).toHaveLength(1);
    const restricted = buildState({ scenes: [{ id: 'use', title: 'Use', body: 'Flux is useful.' }], entries: [flux] });
    const second = runDeterministic(restricted, first.file, {
      scope: { mode: 'full' },
      now: LATER,
      detector: detect,
      checks: ['term.used-before-definition'],
    });
    expect(second.file.findings.filter((finding) => finding.checkId === 'term.used-before-definition')).toHaveLength(1);
  });

  it('keeps an unresolved definition position only for a warning quoting the definition document', () => {
    const definition = 'Flux means flow.';
    const flux = term('c_FLUX000001', 'Flux', { sources: [{ docId: 'definition', quote: definition }] });
    const scan = (scenes: Parameters<typeof buildState>[0]['scenes'], file: ReturnType<typeof emptyCoherenceFile>, now: Date) =>
      runDeterministic(buildState({ scenes, entries: [flux] }), file, { scope: { mode: 'full' }, now, detector: detect, checks: ['term.used-before-definition'] });
    const warnings = (file: ReturnType<typeof emptyCoherenceFile>) => file.findings.filter((finding) => finding.checkId === 'term.used-before-definition');
    const use = { id: 'use', title: 'Use', body: 'Flux is useful.' };
    const unresolved = { id: 'definition', title: 'Definition', body: `${definition} ${definition}` };

    const elsewhere = scan([use, { id: 'definition', title: 'Definition', body: definition }], emptyCoherenceFile(), NOW);
    expect(warnings(elsewhere.file)).toHaveLength(1);
    expect(warnings(scan([unresolved, use], elsewhere.file, LATER).file)).toEqual([]);

    const inside = scan(
      [{ id: 'definition', title: 'Definition', body: `Flux is useful. ${definition}` }],
      emptyCoherenceFile(),
      NOW,
    );
    expect(warnings(inside.file)).toHaveLength(1);
    expect(warnings(scan([{ ...unresolved, body: `Flux is useful. ${definition} ${definition}` }], inside.file, LATER).file)).toHaveLength(1);
  });

  it('keeps an unread ordering warning for one term without keeping another term’s corrected warning', () => {
    const alphaDef = 'Alpha means first.';
    const betaDef = 'Beta means second.';
    const alpha = term('c_ALPHA00001', 'Alpha', { sources: [{ docId: 'defA', quote: alphaDef }] });
    const beta = term('c_BETA000001', 'Beta', { sources: [{ docId: 'defB', quote: betaDef }] });
    const initial = buildState({
      scenes: [
        { id: 'useA', title: 'Use A', body: 'Alpha is useful.' },
        { id: 'useB', title: 'Use B', body: 'Beta is useful.' },
        { id: 'defA', title: 'Definition A', body: alphaDef },
        { id: 'defB', title: 'Definition B', body: betaDef },
      ],
      entries: [alpha, beta],
    });
    const first = runDeterministic(initial, emptyCoherenceFile(), {
      scope: { mode: 'full' },
      now: NOW,
      detector: detect,
      checks: ['term.used-before-definition'],
    });
    expect(first.file.findings.map((finding) => finding.factGroup).sort()).toEqual([
      'c_alpha00001|term:before-definition',
      'c_beta000001|term:before-definition',
    ]);
    const corrected = buildState({
      scenes: [
        { id: 'defA', title: 'Definition A', body: alphaDef },
        { id: 'useA', title: 'Use A', body: 'Alpha is useful.' },
        { id: 'useB', title: 'Use B', body: 'Beta is useful.' },
        { id: 'defB', title: 'Definition B', body: betaDef, status: 'archived' },
      ],
      entries: [alpha, beta],
    });
    const second = runDeterministic(corrected, first.file, {
      scope: { mode: 'full' },
      now: LATER,
      detector: detect,
      checks: ['term.used-before-definition'],
    });
    expect(second.file.findings.filter((finding) => finding.checkId === 'term.used-before-definition').map((finding) => finding.factGroup)).toEqual([
      'c_beta000001|term:before-definition',
    ]);
  });

  it('clears an ordering warning when a readable definition proves the use is not premature, even with an unread secondary source', () => {
    const fluxDefOne = 'Flux means flow.';
    const fluxDefTwo = 'Flux means motion.';
    const flux = term('c_FLUX000001', 'Flux', {
      sources: [
        { docId: 'defOne', quote: fluxDefOne },
        { docId: 'defTwo', quote: fluxDefTwo },
      ],
    });
    const initial = buildState({
      scenes: [
        { id: 'use', title: 'Use', body: 'Flux is useful.' },
        { id: 'defOne', title: 'Definition one', body: fluxDefOne },
        { id: 'defTwo', title: 'Definition two', body: fluxDefTwo },
      ],
      entries: [flux],
    });
    const first = runDeterministic(initial, emptyCoherenceFile(), {
      scope: { mode: 'full' },
      now: NOW,
      detector: detect,
      checks: ['term.used-before-definition'],
    });
    expect(first.file.findings.filter((finding) => finding.checkId === 'term.used-before-definition')).toHaveLength(1);
    const corrected = buildState({
      scenes: [
        { id: 'defTwo', title: 'Definition two', body: fluxDefTwo },
        { id: 'use', title: 'Use', body: 'Flux is useful.' },
        { id: 'defOne', title: 'Definition one', body: fluxDefOne, status: 'archived' },
      ],
      entries: [flux],
    });
    const second = runDeterministic(corrected, first.file, {
      scope: { mode: 'full' },
      now: LATER,
      detector: detect,
      checks: ['term.used-before-definition'],
    });
    expect(second.file.findings.filter((finding) => finding.checkId === 'term.used-before-definition')).toEqual([]);
  });
});

describe('count-based term findings under incomplete coverage (coherence.md §6.1)', () => {
  it('keeps existing term findings on a partial scan while still upserting confirmed drafts', () => {
    const state = buildState({
      scenes: [
        { id: 'a', title: 'A', body: 'The Charge applies.' },
        { id: 'b', title: 'B', body: 'The Fee is due.' },
      ],
      entries: [
        entry('c_FEE0000001', 'Fee', { type: 'term' }),
        entry('c_CHARGE0001', 'Charge', { type: 'term' }),
        term('c_INDEMN001', 'Indemnity'),
      ],
    });
    const checks = ['term.used-not-defined', 'term.defined-not-used'] as const;
    const first = runDeterministic(state, emptyCoherenceFile(), { scope: { mode: 'full' }, now: NOW, detector: detect, checks: [...checks] });
    const ids = first.file.findings.map((finding) => finding.id).sort();
    expect(first.file.findings).toHaveLength(3);
    const revision = state.documents.get('a')?.revision ?? 0;
    const second = runDeterministic(state, first.file, {
      scope: { mode: 'full' },
      now: LATER,
      checks: [...checks],
      mentions: (docId) =>
        docId === 'a'
          ? { docRevision: revision, codexRevision: codexRevisionOf(state.manifest.codex ?? []), hits: new Map([['c_CHARGE0001', 1]]) }
          : undefined,
    });
    expect(second.run.status).toBe('partial');
    expect(second.file.findings.map((finding) => finding.id).sort()).toEqual(ids);
    expect(second.file.findings.filter((finding) => finding.status === 'open')).toHaveLength(3);
  });

  it('keeps a manuscript-wide term finding when a full scan withholds the only document that uses the term', () => {
    const state = buildState({
      scenes: [
        { id: 'a', title: 'A', body: 'The Fee is due.' },
        { id: 'b', title: 'B', body: 'Nothing here.' },
      ],
      entries: [entry('c_FEE0000001', 'Fee', { type: 'term' })],
    });
    const complete = runDeterministic(state, emptyCoherenceFile(), {
      scope: { mode: 'full' },
      now: NOW,
      detector: detect,
      checks: ['term.used-not-defined'],
    });
    expect(complete.file.findings).toHaveLength(1);
    const withheld = runDeterministic(state, complete.file, {
      scope: { mode: 'full' },
      now: LATER,
      detector: detect,
      checks: ['term.used-not-defined'],
      excludedDocIds: ['a'],
      isExcluded: (node) => node.id === 'a',
    });
    expect(withheld.file.findings.filter((finding) => finding.checkId === 'term.used-not-defined')).toHaveLength(1);
  });
});
