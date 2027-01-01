/**
 * What a derivation reports beside its entry (review.md §3; issue #439, PR #1191): the comments it could not place, and
 * why it refused when it derived nothing at all — so an import can say what it kept and what it dropped instead of
 * importing accepted text and staying silent.
 */
import { describe, expect, it } from 'vitest';

import { deriveReview, reviewEntryOf } from '../src/index.js';

describe('deriveReview', () => {
  it('drops a comment whose anchored passage is gone and counts it, rather than placing it at a guess', () => {
    const body = 'The ferry left at dawn.';
    const derived = deriveReview(body, body, [], [{ text: 'Why?', anchor: 'the lighthouse' }]);
    expect(derived.entry).toBeNull();
    expect(derived.droppedComments).toBe(1);
    expect(derived.refused).toBeNull();
  });

  it('drops a comment that anchored nothing and was given no place, rather than putting it at the start', () => {
    const body = 'The ferry left at dawn.';
    const derived = deriveReview(body, body, [], [{ text: 'A note on the scene', anchor: '' }]);
    expect(derived.entry).toBeNull();
    expect(derived.droppedComments).toBe(1);
  });

  it('keeps a comment the source placed when the body is unchanged', () => {
    const body = 'The ferry left at dawn.';
    const derived = deriveReview(body, body, [], [{ text: 'Why?', anchor: 'ferry', at: 4 }]);
    expect(derived.entry?.comments).toEqual([{ id: 'c1', at: 4, anchor: 'ferry', text: 'Why?' }]);
    expect(derived.droppedComments).toBe(0);
  });

  it('says nothing is pending when the two texts are alike and no comment is left to place', () => {
    const derived = deriveReview('same text', 'same text');
    expect(derived).toEqual({ entry: null, droppedComments: 0, refused: null });
  });

  it('names why it derived nothing when the pair is too long to diff', () => {
    const words = (prefix: string, count: number): string => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(' ');
    const derived = deriveReview(words('a', 3000), words('b', 3000));
    expect(derived.entry).toBeNull();
    expect(derived.refused).toBe('too-long');
  });

  it('names why it derived nothing when a suggestion would exceed a cap', () => {
    const long = 'x'.repeat(20_001);
    expect(deriveReview(long, '').refused).toBe('caps');
  });

  it('is what reviewEntryOf answers with, so a caller that needs no report is unchanged', () => {
    const accepted = 'The lighthouse stood bright that night.';
    const rejected = 'The lighthouse stood dark that night.';
    expect(reviewEntryOf(accepted, rejected)).toEqual(deriveReview(accepted, rejected).entry);
  });
});