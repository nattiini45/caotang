import { describe, expect, it } from 'vitest';
import { RESEARCH_LIMITS, type ResearchRecord } from '@caotang/sources';
import {
  citationViewOf,
  defaultRecordTitle,
  gapCitationInputOf,
  groupRecords,
  recordCitationInputOf,
  recordExcerpt,
  recordSourceIds,
  supersedesOf,
} from '../src/app/research-model.js';

const STAMP = '2026-01-01T00:00:00.000Z';

function record(over: Partial<ResearchRecord> = {}): ResearchRecord {
  return {
    id: 'r_0123456789',
    kind: 'answer',
    title: 'Dropout measure',
    body: 'The cohort dropout is measured on a different denominator.',
    citations: [{ id: 'c_1', sourceId: 's_0123456789', address: { page: 1 }, start: 0, end: 5, quote: 'first line of the page', status: 'verified', verifiedAt: STAMP }],
    origin: 'agent',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

describe('the research record model', () => {
  it('maps a turn citation to its stored page address and back, and a block citation keeps its block id', () => {
    const input = recordCitationInputOf({ id: 'c_1', sourceId: 's_0123456789', page: 2, start: 0, end: 5, quote: 'first', status: 'verified' });
    expect(input.address).toEqual({ page: 1 });
    expect(input.quote).toBe('first');
    const view = citationViewOf({ id: 'c_1', sourceId: 's_0123456789', address: { page: 1 }, start: 0, end: 5, quote: 'first', status: 'verified', verifiedAt: STAMP });
    expect(view).toMatchObject({ page: 2 });
    expect(view.status).toBe('verified');
    const blockInput = recordCitationInputOf({ id: 'c_2', sourceId: 's_0123456789', block: 'b_00000001', start: 0, end: 5, quote: 'first', status: 'verified' });
    expect(blockInput.address).toEqual({ block: 'b_00000001' });
    const blockView = citationViewOf({ id: 'c_2', sourceId: 's_0123456789', address: { block: 'b_00000001' }, start: 0, end: 5, quote: 'first', status: 'verified', verifiedAt: STAMP });
    expect(blockView).toMatchObject({ block: 'b_00000001' });
  });

  it('copies a record’s citation into a gap without inventing a stance', () => {
    // A gap opened on a selected record cites that record's citations as they stand (sources-and-evidence.md §6.3): a citation
    // whose stance nobody stated must not become counterevidence in the copy.
    const unstated = gapCitationInputOf(record().citations[0]!);
    expect(unstated).not.toHaveProperty('stance');
    expect(unstated).toMatchObject({ id: 'c_1', sourceId: 's_0123456789', address: { page: 1 }, quote: 'first line of the page', status: 'verified', verifiedAt: STAMP });
    const stated = gapCitationInputOf({ ...record().citations[0]!, stance: 'support' });
    expect(stated.stance).toBe('support');
    const annotated = gapCitationInputOf({ ...record().citations[0]!, annotationId: 'h_0123456789' });
    expect(annotated.annotationId).toBe('h_0123456789');
  });

  it('proposes a title from the answer’s first line, clipped', () => {
    expect(defaultRecordTitle('Question', 'First line\nSecond line')).toBe('First line');
    expect(defaultRecordTitle('Question', '')).toBe('Question');
    expect([...defaultRecordTitle('Question', 'x'.repeat(300))].length).toBe(120);
  });

  it('builds a record excerpt within the 2,000-character bound with its title, body and quotes', () => {
    const quote = 'q'.repeat(4_000);
    const long = record({ body: 'b'.repeat(19_000), citations: [{ id: 'c_1', sourceId: 's_0123456789', address: { page: 0 }, start: 0, end: 4000, quote, status: 'verified', verifiedAt: STAMP }] });
    const excerpt = recordExcerpt(long);
    expect([...excerpt].length).toBeLessThanOrEqual(RESEARCH_LIMITS.excerptChars);
    expect(excerpt.startsWith('Dropout measure\n\n')).toBe(true);
    const short = recordExcerpt(record());
    expect(short).toContain('first line of the page');
  });

  it('keeps an excerpt with supplementary characters within the bound the context layer counts', () => {
    // The context layer drops a record excerpt whole when its text is longer than the bound in UTF-16 units
    // (sources-and-evidence.md §4.1), so an excerpt that counts code points alone can lose the whole attachment.
    const long = record({
      title: 'Emoji record',
      body: '🙂'.repeat(1_500),
      citations: [{ id: 'c_1', sourceId: 's_0123456789', address: { page: 0 }, start: 0, end: 10, quote: '🙂'.repeat(600), status: 'verified', verifiedAt: STAMP }],
    });
    const excerpt = recordExcerpt(long);
    expect(excerpt.length).toBeLessThanOrEqual(RESEARCH_LIMITS.excerptChars);
    expect(excerpt.startsWith('Emoji record\n\n')).toBe(true);
    expect(excerpt).toContain('🙂');
    // No surrogate pair is cut in half, so the excerpt the writer sees is the excerpt the model reads.
    expect(excerpt.isWellFormed()).toBe(true);
  });

  it('lists each cited source once, in citation order', () => {
    const many = record({ citations: [
      { id: 'c_1', sourceId: 's_BBBBBBBBBB', address: { page: 0 }, start: 0, end: 3, quote: 'aaa', status: 'verified', verifiedAt: STAMP },
      { id: 'c_2', sourceId: 's_AAAAAAAAAA', address: { page: 0 }, start: 0, end: 3, quote: 'bbb', status: 'verified', verifiedAt: STAMP },
      { id: 'c_3', sourceId: 's_BBBBBBBBBB', address: { page: 1 }, start: 0, end: 3, quote: 'ccc', status: 'verified', verifiedAt: STAMP },
    ] });
    expect(recordSourceIds(many)).toEqual(['s_BBBBBBBBBB', 's_AAAAAAAAAA']);
  });

  it('keeps gaps, findings and answers in three lists with open gaps first', () => {
    const records = [
      record({ id: 'r_AAAAAAAAAA', kind: 'gap', status: 'resolved', updatedAt: '2026-01-03T00:00:00.000Z' }),
      record({ id: 'r_BBBBBBBBBB', kind: 'gap', status: 'open', updatedAt: '2026-01-01T00:00:00.000Z' }),
      record({ id: 'r_CCCCCCCCCC', kind: 'finding', title: 'A finding' }),
      record({ id: 'r_DDDDDDDDDD', kind: 'answer' }),
    ];
    const groups = groupRecords(records);
    expect(groups.gaps.map((item) => item.id)).toEqual(['r_BBBBBBBBBB', 'r_AAAAAAAAAA']);
    expect(groups.findings.map((item) => item.id)).toEqual(['r_CCCCCCCCCC']);
    expect(groups.answers.map((item) => item.id)).toEqual(['r_DDDDDDDDDD']);
    const findingsOnly = groupRecords(records, 'finding');
    expect(findingsOnly.gaps).toEqual([]);
    expect(findingsOnly.findings).toHaveLength(1);
  });

  it('derives the gap side of a supersede link from the one stored field', () => {
    const answer = record({ id: 'r_ANSWER0000' });
    const gap = record({ id: 'r_GAP0000000', kind: 'gap', status: 'resolved', supersededBy: 'r_ANSWER0000' });
    expect(supersedesOf([gap, answer], 'r_ANSWER0000').map((item) => item.id)).toEqual(['r_GAP0000000']);
    expect(supersedesOf([gap, answer], 'r_GAP0000000')).toEqual([]);
  });
});
