/**
 * The review entry and its diff (review.md §3): an entry derived from two texts reads back to the text it came from,
 * a replacement keeps its two halves in order, an author is paired with the change it names, and an entry whose text has
 * moved is re-anchored rather than trusted.
 */
import { describe, expect, it } from 'vitest';

import { REVIEW_TEXT_MAX, diffRegions, entryMatches, orderedSuggestions, pendingSpans, pendingText, readEntry, reanchor, rejectedText, reviewEntryOf, writeEntry } from '../src/index.js';

describe('reviewEntryOf', () => {
  it('places an insertion where the accepted text holds it, and the rejected text reads back', () => {
    const accepted = 'The lighthouse stood bright that night.';
    const rejected = 'The lighthouse stood that night.';
    const entry = reviewEntryOf(accepted, rejected);
    expect(entry).not.toBeNull();
    // The inserted fragment is the words and the space that follows them: without it the two texts would not read alike.
    expect(entry?.suggestions).toEqual([{ id: 's1', kind: 'insert', at: 21, text: 'bright ', before: 'The lighthouse stood ', after: 'that night.' }]);
    expect(rejectedText(accepted, entry!)).toBe(rejected);
    expect(entryMatches(accepted, entry!)).toBe(true);
  });

  it('places a deletion at the offset its words would come back to', () => {
    const accepted = 'The lighthouse stood that night.';
    const rejected = 'The lighthouse stood dark that night.';
    const entry = reviewEntryOf(accepted, rejected);
    expect(entry?.suggestions).toEqual([{ id: 's1', kind: 'delete', at: 21, text: 'dark ', before: 'The lighthouse stood ', after: 'that night.' }]);
    expect(rejectedText(accepted, entry!)).toBe(rejected);
  });

  it('keeps a replacement as a deletion and an insertion at one offset, the deletion first', () => {
    const accepted = 'The lighthouse stood bright that night.';
    const rejected = 'The lighthouse stood dark that night.';
    const entry = reviewEntryOf(accepted, rejected);
    expect(orderedSuggestions(entry!)).toEqual([
      { id: 's1', kind: 'delete', at: 21, text: 'dark', before: 'The lighthouse stood ', after: 'bright that night.' },
      { id: 's2', kind: 'insert', at: 21, text: 'bright', before: 'The lighthouse stood ', after: ' that night.' },
    ]);
    expect(rejectedText(accepted, entry!)).toBe(rejected);
  });

  it('pairs an author and a date with the change the source named', () => {
    const accepted = 'The lighthouse stood bright that night.';
    const rejected = 'The lighthouse stood dark that night.';
    const entry = reviewEntryOf(accepted, rejected, [
      { kind: 'insert', text: 'bright', author: 'M. Reviewer', date: '2026-12-01T10:00:00Z' },
      { kind: 'delete', text: 'dark', author: 'M. Reviewer', date: '2026-12-01T09:59:00Z' },
    ]);
    expect(entry?.suggestions.map((suggestion) => suggestion.author)).toEqual(['M. Reviewer', 'M. Reviewer']);
    expect(entry?.suggestions.map((suggestion) => suggestion.date)).toEqual(['2026-12-01T09:59:00Z', '2026-12-01T10:00:00Z']);
  });

  it('leaves a suggestion the source did not name without an author', () => {
    const entry = reviewEntryOf('one two three', 'one three', [{ kind: 'insert', text: 'nothing like this', author: 'Nobody' }]);
    expect(entry?.suggestions[0]?.author).toBeUndefined();
  });

  it('has no entry when the two texts are the same and nothing was said about them', () => {
    expect(reviewEntryOf('same text', 'same text')).toBeNull();
  });

  it('has no entry when a suggestion would be longer than the cap', () => {
    const long = 'x'.repeat(REVIEW_TEXT_MAX + 1);
    expect(reviewEntryOf(long, '')).toBeNull();
    expect(reviewEntryOf('', long)).toBeNull();
    // A suggestion as long as the cap is kept whole.
    const kept = 'x'.repeat(REVIEW_TEXT_MAX);
    expect(reviewEntryOf(kept, '')?.suggestions[0]?.text).toBe(kept);
  });

  it('places a comment at the passage it was anchored to', () => {
    const body = 'The lighthouse stood bright that night.';
    const entry = reviewEntryOf(body, body, [], [{ text: 'Too bright?', anchor: 'bright', author: 'M. Reviewer' }]);
    expect(entry?.comments).toEqual([{ id: 'c1', at: 21, anchor: 'bright', text: 'Too bright?', author: 'M. Reviewer' }]);
  });

  it('reads the pending text and its spans back from the body', () => {
    const accepted = 'The lighthouse stood bright that night.';
    const rejected = 'The lighthouse stood dark that night.';
    const entry = reviewEntryOf(accepted, rejected)!;
    // The two halves of a replacement stand together, as Word shows them: the deleted words, then the inserted ones.
    expect(pendingText(accepted, entry)).toBe('The lighthouse stood darkbright that night.');
    expect(pendingSpans(accepted, entry)).toEqual([
      { id: 's1', kind: 'delete', from: 21, to: 25, text: 'dark' },
      { id: 's2', kind: 'insert', from: 25, to: 31, text: 'bright' },
    ]);
  });

  it('keeps Markdown that a change sits inside as the characters they are', () => {
    const accepted = 'She said **hello** to him.';
    const rejected = 'She said **hi** to him.';
    const entry = reviewEntryOf(accepted, rejected)!;
    expect(rejectedText(accepted, entry)).toBe(rejected);
  });
});

describe('reanchor', () => {
  it('drops a deletion whose surrounding text is gone and follows an insertion whose text moved', () => {
    const accepted = 'The lighthouse stood bright that night.';
    const rejected = 'The lighthouse stood dark that night.';
    const entry = reviewEntryOf(accepted, rejected)!;
    const moved = 'The lighthouse, bright and old, stood that night.';
    const reanchored = reanchor(moved, entry);
    // The words the deletion stood between are gone, so it is dropped rather than put back at an offset that no longer
    // means anything; the insertion still stands, and is found again where it is now.
    expect(reanchored.dropped).toBe(1);
    expect(orderedSuggestions(reanchored.entry!).map(({ id, kind, at, text }) => ({ id, kind, at, text }))).toEqual([{ id: 's2', kind: 'insert', at: 16, text: 'bright' }]);
    expect(entryMatches(moved, reanchored.entry!)).toBe(true);
  });

  it('follows an insertion whose text moved', () => {
    const entry = reviewEntryOf('one two three four', 'one three four')!;
    const moved = 'one, two three four';
    const reanchored = reanchor(moved, entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions.map(({ id, kind, at, text }) => ({ id, kind, at, text }))).toEqual([{ id: 's1', kind: 'insert', at: 5, text: 'two ' }]);
    expect(entryMatches(moved, reanchored.entry!)).toBe(true);
  });

  it('drops an insertion whose text is gone', () => {
    const entry = reviewEntryOf('one two three', 'one three')!;
    expect(reanchor('nothing here at all', entry)).toEqual({ entry: null, dropped: 1, droppedComments: 0 });
  });
});

describe('readEntry and writeEntry', () => {
  it('round-trips an entry through the manifest shape', () => {
    const entry = reviewEntryOf('The lighthouse stood bright that night.', 'The lighthouse stood dark that night.', [{ kind: 'insert', text: 'bright', author: 'A', date: '2026-12-01T10:00:00Z' }], [{ text: 'Why?', anchor: 'bright' }])!;
    expect(readEntry(writeEntry(entry))).toEqual(entry);
  });

  it('drops a suggestion it cannot read and refuses a value that is not an entry', () => {
    expect(readEntry({ suggestions: [{ id: 's1', kind: 'move', at: 0, text: 'x' }] })).toBeNull();
    expect(readEntry('review')).toBeNull();
    expect(readEntry({ suggestions: [{ id: 's1', kind: 'insert', at: 1.5, text: 'x' }] })).toBeNull();
  });
});

describe('diffRegions', () => {
  it('reports the equal text and the change between two texts', () => {
    const regions = diffRegions('a b c', 'a x c');
    expect(regions?.map((region) => region.kind)).toEqual(['equal', 'delete', 'insert', 'equal']);
  });

  it('turns one text into the other when it is added to or taken from nothing', () => {
    expect(diffRegions('', 'added')?.map((region) => region.kind)).toEqual(['insert']);
    expect(diffRegions('removed', '')?.map((region) => region.kind)).toEqual(['delete']);
  });

  it('refuses a table larger than a scene should need', () => {
    const words = (prefix: string, count: number): string => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(' ');
    // 8 193 words and the spaces between them: 16 385 tokens a side, none in common, so all of both texts is the changed middle — far past the interactive budget.
    expect(diffRegions(words('a', 8193), words('b', 8193))).toBeNull();
    // A table a scene does need is still diffed.
    expect(diffRegions(words('a', 1000), words('b', 1000))).not.toBeNull();
  });
});
