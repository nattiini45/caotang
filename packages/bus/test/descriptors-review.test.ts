/**
 * The `review.set` descriptor (review.md, issue #439): what the one command that changes a document's pending review
 * accepts and refuses, and the shape it hands the apply. The entry is read by `@caotang/review`'s strict reader, so a
 * payload that arrives here is held to the rule a manifest file is: unknown keys dropped, text clamped, and an entry that
 * cannot be read refused rather than written as an empty review.
 */

import { describe, expect, it } from 'vitest';
import { REVIEW_SUGGESTIONS_MAX, REVIEW_TEXT_MAX } from '@caotang/review';

import { COMMAND_REGISTRY } from '../src/index.js';
import { CHAPTER_ONE, THE_LANDING, UNKNOWN_ID, makeSnapshot } from './fixtures.js';

const set = (params: unknown, snapshot = makeSnapshot()) => COMMAND_REGISTRY['review.set'].descriptor.validate(params, snapshot);

/** A readable entry: one insertion, one deletion and one comment, each carrying a key the reader does not know. */
function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    suggestions: [
      { id: 's1', kind: 'insert', at: 4, text: 'very ', author: 'A. Reader', date: '2026-01-02T03:04:05.000Z', extra: 1 },
      { id: 's2', kind: 'delete', at: 9, text: 'old ', extra: 2 },
    ],
    comments: [{ id: 'c1', at: 4, anchor: 'very late', text: 'Why?', author: 'A. Reader', extra: 3 }],
    junk: true,
    ...overrides,
  };
}

describe('review.set is the writer\'s own command', () => {
  it('is a project mutation the agent may never issue, undone by an inverse', () => {
    const descriptor = COMMAND_REGISTRY['review.set'].descriptor;
    expect(descriptor.mutates).toBe('project');
    expect(descriptor.agentRisk).toBe('never');
    expect(descriptor.undo).toBe('inverse');
    expect(descriptor.params).toEqual(['docId', 'entry']);
  });
});

describe('review.set accepts', () => {
  it('an entry for a document, returned as the reader normalised it', () => {
    const result = set({ docId: THE_LANDING, entry: entry() });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      docId: THE_LANDING,
      entry: {
        suggestions: [
          { id: 's1', kind: 'insert', at: 4, text: 'very ', author: 'A. Reader', date: '2026-01-02T03:04:05.000Z' },
          { id: 's2', kind: 'delete', at: 9, text: 'old ' },
        ],
        comments: [{ id: 'c1', at: 4, anchor: 'very late', text: 'Why?', author: 'A. Reader' }],
      },
    });
  });

  it('a null entry, which clears the document\'s review', () => {
    expect(set({ docId: THE_LANDING, entry: null })).toMatchObject({ ok: true, value: { docId: THE_LANDING, entry: null } });
  });

  it('an entry whose text is longer than the cap, clamped rather than refused', () => {
    const result = set({ docId: THE_LANDING, entry: entry({ suggestions: [{ id: 's1', kind: 'insert', at: 0, text: 'x'.repeat(REVIEW_TEXT_MAX + 10) }] }) });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.entry?.suggestions[0]?.text).toHaveLength(REVIEW_TEXT_MAX);
  });
});

describe('review.set refuses', () => {
  it('an id no node carries, as not-found', () => {
    expect(set({ docId: UNKNOWN_ID, entry: entry() })).toMatchObject({ ok: false, error: { code: 'not-found', target: UNKNOWN_ID } });
  });

  it('a node that is not a document, as invalid params', () => {
    const refused = set({ docId: CHAPTER_ONE, entry: entry() });
    expect(refused).toMatchObject({ ok: false, error: { code: 'invalid-params', target: 'docId' } });
    if (!refused.ok) expect(refused.error.message).toContain('not a document');
  });

  it('a docId that is not a string, or a params object that is not one', () => {
    // A blank id is a string that names nothing, which the bus's own node lookup answers as not-found — the same answer
    // every body command gets from `requireNode`.
    expect(set({ docId: '', entry: entry() })).toMatchObject({ ok: false, error: { code: 'not-found' } });
    for (const docId of [5, null, undefined]) {
      expect(set({ docId, entry: entry() }), String(docId)).toMatchObject({ ok: false, error: { code: 'invalid-params', target: 'docId' } });
    }
    expect(set(null)).toMatchObject({ ok: false });
    expect(set('review')).toMatchObject({ ok: false });
  });

  it('an entry the reader cannot read, or one that holds nothing, as invalid params', () => {
    const unreadable: unknown[] = [
      undefined,
      'pending',
      5,
      [],
      {},
      { suggestions: [] },
      { suggestions: [], comments: [] },
      { suggestions: 'none', comments: [] },
      { suggestions: [{ id: 's1', kind: 'replace', at: 0, text: 'x' }] },
      { suggestions: [{ id: 's1', kind: 'insert', at: -1, text: 'x' }] },
      { suggestions: [{ id: 's1', kind: 'insert', at: 1.5, text: 'x' }] },
      { suggestions: [{ id: '', kind: 'insert', at: 0, text: 'x' }] },
      { suggestions: [{ id: 's1', kind: 'insert', at: 0 }] },
      { comments: [{ id: 'c1', at: 0, text: 'Why?' }] },
    ];
    for (const bad of unreadable) {
      const refused = set({ docId: THE_LANDING, entry: bad });
      expect(refused, JSON.stringify(bad) ?? 'undefined').toMatchObject({ ok: false, error: { code: 'invalid-params', target: 'entry' } });
      if (!refused.ok) expect(refused.error.correctiveHint).toBeTruthy();
    }
  });

  it('an entry past the suggestion cap, which the reader refuses whole', () => {
    const many = Array.from({ length: REVIEW_SUGGESTIONS_MAX + 1 }, (_, i) => ({ id: `s${i + 1}`, kind: 'insert', at: i, text: 'x' }));
    expect(set({ docId: THE_LANDING, entry: { suggestions: many, comments: [] } })).toMatchObject({ ok: false, error: { code: 'invalid-params', target: 'entry' } });
  });

  it('a key it does not declare', () => {
    expect(set({ docId: THE_LANDING, entry: entry(), extra: 1 })).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
  });
});
