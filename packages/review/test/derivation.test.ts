/**
 * What a derivation reports beside its entry (review.md §3; issue #439, PR #1191): the comments it could not place, and
 * why it refused when it derived nothing at all — so an import can say what it kept and what it dropped instead of
 * importing accepted text and staying silent. A source whose own words were taken out of the body it stood in is told apart
 * from one whose place cannot be told, so an insertion that still stands is never credited to the change that was undone,
 * and a source that keeps part of its words is placed at the first of them that still stands. A source whose words were
 * replaced by other words is not undone: the words that survived the replacement place it, and where none did its place
 * cannot be told rather than gone. A replacement the span runs into is read before a character of it that still stands
 * further on, so a mark that carries its trailing space keeps the place of the words that survived.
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

  it('drops a comment whose passage reads the same in several places and no longer stands where the source said', () => {
    const body = 'A B. first A B came at dawn.';
    const derived = deriveReview(body, body, [], [{ text: 'Which one?', anchor: 'A B', at: 5 }]);
    expect(derived.entry).toBeNull();
    expect(derived.droppedComments).toBe(1);
  });

  it('is what reviewEntryOf answers with, so a caller that needs no report is unchanged', () => {
    const accepted = 'The lighthouse stood bright that night.';
    const rejected = 'The lighthouse stood dark that night.';
    expect(reviewEntryOf(accepted, rejected)).toEqual(deriveReview(accepted, rejected).entry);
  });
});

describe('sources whose offsets stand in an earlier body', () => {
  const previous = 'one two the three the four';
  const sources = [
    { id: 's2', kind: 'insert' as const, text: 'the ', at: 8, author: 'A' },
    { id: 's3', kind: 'insert' as const, text: ' the', at: 17, author: 'B' },
  ];
  const accepted = `xxxxxxxxx ${previous}`;
  const rejected = 'xxxxxxxxx one two three four';

  it('credits each surviving suggestion to the reviewer who made it, though the body has shifted', () => {
    // Both sources name words that read the same, and the body has grown in front of both: an offset of the earlier body
    // must be brought into this one before it is compared, or the nearer raw number credits the wrong reviewer.
    const derived = deriveReview(accepted, rejected, sources, [], { body: previous });
    expect(derived.entry?.suggestions.map((suggestion) => suggestion.author)).toEqual(['A', 'B']);
    expect(derived.entry?.suggestions.map((suggestion) => suggestion.id)).toEqual(['s2', 's3']);
  });

  it('credits no insertion to a source whose own words were taken out of the body they stood in', () => {
    // Two reviewers each inserted the same word; the first one's words are gone from the accepted text, the second one's
    // still stand. The change that was undone is not the source of the change that is pending.
    const earlier = 'one the two the three';
    const derived = deriveReview('one two the three', 'one two three', [
      { id: 's1', kind: 'insert', text: 'the ', at: 4, author: 'A' },
      { id: 's2', kind: 'insert', text: 'the ', at: 12, author: 'B' },
    ], [], { body: earlier });
    expect(derived.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.text, suggestion.author])).toEqual([['s2', 'the ', 'B']]);
  });

  it('credits a partly retained insertion to the reviewer who made it, though its first word is gone', () => {
    // A inserted "the red " and B inserted "red ". The first word of A's insertion was deleted, so what still stands is
    // A's; only an insertion none of whose words stands any more may be left out.
    const earlier = 'x the red y red z';
    const derived = deriveReview('x red y red z', 'x y red z', [
      { id: 's1', kind: 'insert', text: 'the red ', at: 2, author: 'A' },
      { id: 's2', kind: 'insert', text: 'red ', at: 12, author: 'B' },
    ], [], { body: earlier });
    expect(derived.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.text, suggestion.author])).toEqual([['s1', 'red ', 'A']]);
  });

  it('credits a pending insertion to the reviewer whose words were shortened, not to the one whose change was accepted', () => {
    // A's insertion "cats" was shortened to "cat" by an edit, and B's own insertion of "cat" stands further down and was
    // accepted. The words that survived the replacement are A's, so the pending change at that place keeps A's id and author.
    const earlier = 'x cats y cat z';
    const derived = deriveReview('x cat y cat z', 'x y cat z', [
      { id: 's1', kind: 'insert', text: 'cats', at: 2, author: 'A' },
      { id: 's2', kind: 'insert', text: 'cat', at: 9, author: 'B' },
    ], [], { body: earlier });
    expect(derived.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.text, suggestion.author])).toEqual([['s1', 'cat ', 'A']]);
  });

  it('leaves a suggestion without an author when a source whose words were replaced cannot be told from another', () => {
    // A's insertion was rewritten as other words and B's still stands; both name the words the pending insertion holds. A's
    // place cannot be told, so the suggestion is left without an author rather than credited to B.
    const earlier = 'x ab y ab z';
    const derived = deriveReview('x zz y ab z', 'x y z', [
      { id: 's1', kind: 'insert', text: 'ab', at: 2, author: 'A' },
      { id: 's2', kind: 'insert', text: 'ab', at: 7, author: 'B' },
    ], [], { body: earlier });
    expect(derived.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.text, suggestion.author])).toEqual([
      ['s1', 'zz ', undefined],
      ['s2', ' ab', undefined],
    ]);
  });

  it('credits a pending insertion to the reviewer whose words were shortened, though the mark carries its trailing space', () => {
    // A's insertion "elephants " was shortened to "elephant " by an edit, and B's own insertion of "ele " stands right
    // before it and was accepted. The space after A's word still stands, but the words that survived the replacement are
    // A's, so the pending change at that place keeps A's id and author.
    const earlier = 'x ele elephants z';
    const derived = deriveReview('x ele elephant z', 'x ele z', [
      { id: 's1', kind: 'insert', text: 'elephants ', at: 6, author: 'A' },
      { id: 's2', kind: 'insert', text: 'ele ', at: 2, author: 'B' },
    ], [], { body: earlier });
    expect(derived.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.text, suggestion.author])).toEqual([['s1', 'elephant ', 'A']]);
  });

  it('keeps no author when the body they stood in cannot be named', () => {
    const derived = deriveReview(accepted, rejected, sources, [], { unknown: true });
    expect(derived.entry?.suggestions.map((suggestion) => suggestion.author)).toEqual([undefined, undefined]);
  });

  it('places a comment on the passage it was written against, though the body has shifted', () => {
    const derived = deriveReview('first A B. A B came at dawn.', 'first A B. A B came at dawn.', [], [{ text: 'Which one?', anchor: 'A B', at: 5 }], { body: 'A B. A B came at dawn.' });
    expect(derived.entry?.comments).toEqual([{ id: 'c1', at: 11, anchor: 'A B', text: 'Which one?' }]);
  });
});

describe('a source offset that stands at the edge of a change', () => {
  it('keeps a comment on the first character that still stands after a deletion', () => {
    // The accepted text lost its opening words; the comment was anchored to the first word that is still there, and the
    // passage it names reads the same twice, so only its offset can place it.
    const derived = deriveReview('cat sat. The cat ran.', 'The cat sat. The cat ran.', [], [{ text: 'Which cat?', anchor: 'cat', at: 4 }], { body: 'The cat sat. The cat ran.' });
    expect(derived.droppedComments).toBe(0);
    expect(derived.entry?.comments).toEqual([{ id: 'c1', at: 0, anchor: 'cat', text: 'Which cat?' }]);
  });

  it('maps the end of the source body to the end of the accepted one', () => {
    const derived = deriveReview('The cat sat', 'The cat sat.', [], [{ text: 'A note on the scene', anchor: '', at: 12 }], { body: 'The cat sat.' });
    expect(derived.droppedComments).toBe(0);
    expect(derived.entry?.comments).toEqual([{ id: 'c1', at: 11, anchor: '', text: 'A note on the scene' }]);
  });
});
