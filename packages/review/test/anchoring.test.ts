/**
 * What the review's third round fixed (review.md §3, §5; issue #439, PR #1191): a deletion follows the text around it
 * instead of keeping a stale offset, a repeated insertion is not dropped for a later valid match, a trailing deletion
 * stays before the common suffix, an emoji is never cut into surrogate halves, an author is credited by the suggestion
 * that survived rather than by its words, a comment keeps the passage the source named, and the diff refuses a table
 * that would stall the renderer.
 *
 * What the fifth round fixed: a repeated insertion is placed where the words the entry kept around it stand rather than at
 * a stale offset that reads the same, a deletion whose context names one side alone goes through the guards that refuse a
 * place where its words already stand, and an entry that keeps no context is still looked for by its words alone.
 *
 * What the sixth round fixed: an occurrence that the identical insertions still to be placed need is left for them, a deletion
 * whose own place, edge and context still stand is kept though its words stand earlier too, and a source whose words were
 * taken out of the body it stood in is not credited with an insertion that still stands.
 *
 * What the seventh round fixed: a mark takes no occurrence a later identical mark needs, so where fewer occurrences than
 * marks stand the later ones keep them and the earlier mark is dropped and counted.
 *
 * What the eighth round fixed: what stands behind an occurrence is counted in occurrences that do not overlap, so a mark
 * takes none that would leave the later identical marks without a place of their own.
 *
 * What the ninth round fixed: an occurrence the entry's own words surround, and that no later identical mark's words name,
 * is that mark's own and is taken before anything is reserved for the later marks.
 *
 * What the tenth round fixed: an occurrence that one later mark's words name and no other mark's words name is left
 * reachable, so a mark placed by distance never pushes that mark onto words that are not its own; and a mark that kept no
 * words around its suggestion names no occurrence and contests none.
 *
 * What the eleventh round fixed: the places a text stands in, the marks that name them and how far each mark may stand
 * are read once for the whole group and backwards from the last mark, so a mark never takes a place that leaves a later
 * mark without one of its own — it is dropped and counted instead — and opening a review of many identical marks stays
 * quick; and a mark that can stand nowhere keeps the place its own words name, so it never costs the marks before it
 * the places they could stand on.
 *
 * What the twelfth round fixed: what a mark passes on to the marks before it is the last place it can stand on itself —
 * within its bound where it has one, else the place its own words name, which replaces what the marks after it asked
 * for — so a middle mark's own words no longer cost a later mark its place, and a mark that can stand nowhere passes
 * nothing on; and an occurrence that only one mark's words name is that mark's own on both sides, so a later mark
 * never lands on the copy of an earlier reviewer's passage.
 *
 * What the thirteenth round fixed: a mark whose bound leaves it no place passes the place its own words name on to the
 * marks before it only where it can stand there — where the cursor has not passed that place and no two of its own
 * places are equally near, the plan is read again without it, so a mark that is dropped never costs a later mark the
 * place it reserved.
 *
 * What the fourteenth round fixed: a mark that is dropped although it passes a bound or a place on to the marks before it
 * — two of the places it may stand on are equally near — is named as well, and the plan is read again without it, so a
 * tied mark never costs an earlier insertion its place; and what a group is read from is read once for the whole
 * re-anchoring, so a review that refuses many marks in one pass does not read the group's occurrences again for each.
 *
 * What the fifteenth round fixed: a tie among the occurrences a mark may stand on is named wherever that mark passes
 * something on — among the occurrences its own words name, among those that stand in its context, and among those left
 * for it by distance — so an ambiguous mark no longer clears a review that can still be marked; only the first refusal
 * of a pass is named, so a refusal that hangs on the cursor is not named before the marks after an earlier one were
 * placed again; and a plan read again is kept only where it drops no more marks than the reading that counted on the
 * mark, so naming a mark never costs a later mark its place.
 *
 * What the sixteenth round fixed: the places a mark may stand on between the cursor and its bound are read by search
 * rather than by walking every occurrence of the text, so a review of many tied marks is read again quickly although the
 * cursor never moves; and a reading names every mark it dropped although that mark passes something on to the marks before
 * it, so the plan is read again along the chain its refusals name first and breadth-first over the states that name one
 * refusal more — the reading that drops fewest marks wins, and among readings that drop as many the one that named fewest
 * refusals, so a recovery in one part of the body never masks a suggestion in another one that never needed to move.
 *
 * What the seventeenth round fixed: a state the chain already read is expanded from what it offered, so a refusal it
 * exposes is not skipped — and it is expanded only once the search over the states the first reading's refusals name is
 * done, so a reading that search found is never pushed out of the reads the plan may be given; among readings that drop
 * as many marks the one that named fewest refusals wins where the earlier search found it later than a larger state; and
 * what a deletion is looked for in is read once for the whole re-anchoring rather than for every reading of the plan.
 *
 * What the eighteenth round fixed: what a deletion is looked for in is read once for every context the entry kept around
 * its deletions — not for every mark and every reading — and holds only the last two places each side stands in, which is
 * all that tells whether one value stands from a place on, so a review of many deletions that kept the same words around
 * them no longer fills the heap.
 */
import { describe, expect, it } from 'vitest';

import { REVIEW_TEXT_MAX, diffRegions, entryMatches, readEntry, reanchor, rejectedText, reviewEntryOf } from '../src/index.js';

/** Whether the text holds a surrogate half with no partner: no XML run can carry one. */
function hasLoneSurrogate(text: string): boolean {
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = at + 1 < text.length ? text.charCodeAt(at + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      at += 1;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

describe('a deletion that no longer stands where the entry says', () => {
  it('follows the text around it, so reopening reads the words back in their place', () => {
    const entry = reviewEntryOf('A B', 'A old B')!;
    expect(entry.suggestions).toEqual([{ id: 's1', kind: 'delete', at: 2, text: 'old ', before: 'A ', after: 'B' }]);
    const moved = 'X A B';
    // The offset is stale: the entry must say so rather than put the words back where they used to stand.
    expect(entryMatches(moved, entry)).toBe(false);
    const reanchored = reanchor(moved, entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions[0]?.at).toBe(4);
    expect(rejectedText(moved, reanchored.entry!)).toBe('X A old B');
  });

  it('refuses a placement it cannot tell apart, rather than guessing', () => {
    // The same context stands twice in the body and both places are as far from where the deletion stood: the deletion
    // is dropped and counted, never put back at a guess.
    const entry = { suggestions: [{ id: 's1', kind: 'delete' as const, at: 4, text: 'old ', before: 'A ', after: 'B' }], comments: [] };
    const reanchored = reanchor('A B A B', entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.droppedComments).toBe(0);
    expect(reanchored.entry).toBeNull();
  });
});

describe('reanchor with a repeated insertion', () => {
  it('keeps both of two identical insertions that still stand, the later match included', () => {
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 20, text: 'ab' },
        { id: 's2', kind: 'insert' as const, at: 40, text: 'ab' },
      ],
      comments: [],
    };
    const body = 'x ab y ab z';
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions.map((suggestion) => suggestion.at)).toEqual([2, 7]);
    expect(rejectedText(body, reanchored.entry!)).toBe('x  y  z');
  });

  it('puts a repeated insertion where the words around it stand, not at a stale offset that reads the same', () => {
    // The reviewer added "red " before pear; the same words already stood before apple, and the entry's offset points there.
    const entry = {
      suggestions: [{ id: 's1', kind: 'insert' as const, at: 2, text: 'red ', before: 'and a ', after: 'pear' }],
      comments: [],
    };
    const body = 'a red apple and a red pear';
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions[0]?.at).toBe(18);
    expect(rejectedText(body, reanchored.entry!)).toBe('a red apple and a pear');
  });

  it('keeps both of two identical insertions whose context no longer stands, the later occurrence reserved for the second', () => {
    // Neither suggestion's words around it stand any more, so both are placed by distance — and the first must not take
    // the occurrence the second one needs.
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 20, text: 'ab', before: 'nothing like this' },
        { id: 's2', kind: 'insert' as const, at: 40, text: 'ab', before: 'nothing like this' },
      ],
      comments: [],
    };
    const body = 'x ab y ab z';
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 2],
      ['s2', 7],
    ]);
    expect(rejectedText(body, reanchored.entry!)).toBe('x  y  z');
  });

  it('leaves the occurrences the later identical insertions need, and drops the first rather than two of the later ones', () => {
    // Three reviewers inserted the same words and only two occurrences still stand: taking one of them for the first mark
    // would cost the other two marks, so the first is dropped and counted instead.
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 20, text: 'ab', before: 'nothing like this' },
        { id: 's2', kind: 'insert' as const, at: 40, text: 'ab', before: 'nothing like this' },
        { id: 's3', kind: 'insert' as const, at: 60, text: 'ab', before: 'nothing like this' },
      ],
      comments: [],
    };
    const body = 'x ab y ab z';
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s2', 2],
      ['s3', 7],
    ]);
    expect(rejectedText(body, reanchored.entry!)).toBe('x  y  z');
  });

  it('counts the occurrences behind a place that do not overlap, so no mark takes one the later ones could not share', () => {
    // Three reviewers inserted the same two characters and the body holds five of them: four occurrences, of which at
    // most two can stand side by side. Counting every occurrence behind a place would let the first mark take the one at
    // the start, which leaves a single place for the two marks after it.
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 20, text: 'aa', before: 'nothing like this' },
        { id: 's2', kind: 'insert' as const, at: 40, text: 'aa', before: 'nothing like this' },
        { id: 's3', kind: 'insert' as const, at: 60, text: 'aa', before: 'nothing like this' },
      ],
      comments: [],
    };
    const body = 'aaaaa';
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s2', 1],
      ['s3', 3],
    ]);
    expect(rejectedText(body, reanchored.entry!)).toBe('a');
  });

  it('keeps a mark on the occurrence its own words surround, though a later identical mark has no copy left', () => {
    // Two reviewers inserted the same words and the second one's copy is gone: the one occurrence that still stands is
    // surrounded by the words the first entry kept, and no later mark's words name it. Reserving places for the second
    // mark would move the first onto another reviewer's copy, or drop it, although its own place never moved.
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 2, text: 'ab', before: 'x ', after: ' y' },
        { id: 's2', kind: 'insert' as const, at: 40, text: 'ab', before: 'nothing like this' },
      ],
      comments: [],
    };
    const body = 'x ab y';
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([['s1', 2]]);
    expect(rejectedText(body, reanchored.entry!)).toBe('x  y');
  });

  it('leaves the occurrence a later mark alone names, though its own words stand nowhere', () => {
    // Two reviewers inserted the same words and the first one's surrounding words are gone. The second one's words still
    // name the occurrence at 82, and the writer has since added an unrelated `ab` at the end. Placed by distance alone the
    // first mark takes the occurrence at 82, and the second mark — its own place now behind the cursor — lands on the
    // writer's own words: rejecting both takes those out and leaves the first reviewed insertion standing.
    const body = `ab${'x'.repeat(80)}ab${'x'.repeat(36)}ab`;
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 80, text: 'ab', before: 'nothing like this' },
        { id: 's2', kind: 'insert' as const, at: 84, text: 'ab', before: 'x'.repeat(80) },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 0],
      ['s2', 82],
    ]);
    expect(rejectedText(body, reanchored.entry!)).toBe(`${'x'.repeat(116)}ab`);
  });

  it('keeps a mark whose own words surround it, though a later mark kept no words around its copy', () => {
    // An entry written before contexts were kept names no occurrence at all, so it must not contest the place a mark's
    // own words surround: that mark keeps its place and the contextless one is dropped and counted.
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 2, text: 'ab', before: 'x ', after: ' y' },
        { id: 's2', kind: 'insert' as const, at: 40, text: 'ab' },
      ],
      comments: [],
    };
    const body = 'x ab y';
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([['s1', 2]]);
    expect(rejectedText(body, reanchored.entry!)).toBe('x  y');
  });

  it('drops a mark whose every place is a later mark’s own, rather than taking it', () => {
    // The first mark's words stand nowhere, and the only place that lies before the second mark is the place the second
    // mark's own words name. Taking it would leave the second mark on words that are not its own — rejecting both would
    // delete the writer's own `ab` and say nothing — so the first mark is dropped and counted.
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 4, text: 'ab', before: 'nothing like this' },
        { id: 's2', kind: 'insert' as const, at: 6, text: 'ab', before: 'x ', after: ' y' },
      ],
      comments: [],
    };
    const body = 'x ab y ab';
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([['s2', 2]]);
    expect(rejectedText(body, reanchored.entry!)).toBe('x  y ab');
  });

  it('reserves the places between an earlier mark and a later mark’s own, so no mark is pushed past it', () => {
    // Three reviewers inserted the same words; the third one's words name the occurrence at 8, and the writer has since
    // added one at the end. The first two marks must each take a place of their own before that occurrence: the first
    // taking the occurrence at 3 would leave the second none before 8, and the second would then land on the writer's
    // own words.
    const body = 'abpabqqqabrrrab';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 4, text: 'ab', before: 'nothing like this' },
        { id: 's2', kind: 'insert' as const, at: 6, text: 'ab', before: 'nothing like this' },
        { id: 's3', kind: 'insert' as const, at: 8, text: 'ab', before: 'qqq' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 0],
      ['s2', 3],
      ['s3', 8],
    ]);
    expect(rejectedText(body, reanchored.entry!)).toBe('pqqqrrrab');
  });

  it('keeps an earlier mark whose place no later mark needs, though a later mark of the group has none', () => {
    // Three reviewers inserted the same word. The writer's edits left the second mark's words around the last occurrence
    // and the third mark's around the middle one, so the second keeps its own place and the third has none left behind
    // it. The first mark kept no words around its copy and its own place is one no later mark names: dropping it would
    // lose a change that could still be marked.
    const body = 'aXbXcXd';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 1, text: 'X' },
        { id: 's2', kind: 'insert' as const, at: 3, text: 'X', before: 'c', after: 'd' },
        { id: 's3', kind: 'insert' as const, at: 5, text: 'X', before: 'b', after: 'c' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 1],
      ['s2', 5],
    ]);
  });

  it('keeps every mark of a group although a middle mark’s own words stand on both sides of the last one’s place', () => {
    // The middle mark's words surround two occurrences, one before and one behind the place the last mark would take. The
    // last mark's own words name no occurrence, so it takes the place no mark names; the middle mark must then keep the
    // occurrence before it and the first mark the one before that, or the last mark is left without a place.
    const body = 'aXbXcXbXde';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 5, text: 'X' },
        { id: 's2', kind: 'insert' as const, at: 7, text: 'X', before: 'b' },
        { id: 's3', kind: 'insert' as const, at: 9, text: 'X' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 1],
      ['s2', 3],
      ['s3', 5],
    ]);
  });

  it('keeps the first mark at its own offset although a later mark of the group has no place of its own', () => {
    // The writer's edits left the second mark's words around the last occurrence and the third mark's around the first
    // one. The second keeps its own place, the third has none left behind it, and the first mark kept no words around
    // its copy: its own offset conflicts with neither of the two, so it must not be dropped as well.
    const body = 'aXbXcXd';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 3, text: 'X' },
        { id: 's2', kind: 'insert' as const, at: 5, text: 'X', before: 'c', after: 'd' },
        { id: 's3', kind: 'insert' as const, at: 6, text: 'X', before: 'a', after: 'b' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 3],
      ['s2', 5],
    ]);
  });

  it('leaves an earlier mark’s own place to it although a later mark’s words stand nowhere', () => {
    // The writer replaced the second reviewer's passage with a copy of the first one's: both occurrences now stand in the
    // first mark's words, and the second mark kept no words around its copy. Its place is the first mark's own, whichever
    // side of it that mark stands, so the second mark is dropped and counted instead of landing on the writer's copy.
    const body = 'p ab q p ab q';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 2, text: 'ab', before: 'p ', after: ' q' },
        { id: 's2', kind: 'insert' as const, at: 9, text: 'ab', before: 'nothing like this' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([['s1', 2]]);
    expect(rejectedText(body, reanchored.entry!)).toBe('p  q p ab q');
  });

  it('re-anchors many identical marks over many places without reading every later mark again for each of them', () => {
    // 1 000 marks of the same words over 1 000 occurrences, none of whose words still stand. Reading what each later mark
    // names again for every place would be billions of comparisons and freeze the editor that opens the scene; the
    // occurrences, their owners and the bounds of the marks after each mark are read once instead.
    const body = 'ab '.repeat(1000);
    const suggestions = Array.from({ length: 1000 }, (_, index) => ({ id: `s${index + 1}`, kind: 'insert' as const, at: index * 3, text: 'ab', before: `zz${index}` }));
    const started = Date.now();
    const reanchored = reanchor(body, { suggestions, comments: [] });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.entry?.suggestions.map((suggestion) => suggestion.at)).toEqual(suggestions.map((suggestion) => suggestion.at));
  });

  it('refuses a repeated insertion whose context stands nowhere and whose places are equally near', () => {
    // Nothing around either place reads as the entry's context, and both are as far from where the suggestion stood:
    // the insertion is dropped and counted, never put back at a guess.
    const entry = {
      suggestions: [{ id: 's1', kind: 'insert' as const, at: 3, text: 'ab', before: 'nothing like this' }],
      comments: [],
    };
    const reanchored = reanchor('ab xy ab', entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry).toBeNull();
  });

  it('keeps the place a later mark reserved when a middle mark’s own place cannot be told', () => {
    // The middle mark's words name two occurrences, one on each side of where it stood, and the bound the last mark's own
    // place leaves it none: it cannot be told which of the two it stands on, so it is dropped and counted. The plan let
    // the first mark stand up to that own place on the middle mark's account, and the first mark then took the occurrence
    // at 3 — the only one the last mark's words name, so the last mark was dropped as well.
    const body = 'aXbXcXdXdXe';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 5, text: 'X' },
        { id: 's2', kind: 'insert' as const, at: 8, text: 'X', before: 'd' },
        { id: 's3', kind: 'insert' as const, at: 10, text: 'X', before: 'b', after: 'c' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 1],
      ['s3', 3],
    ]);
  });

  it('keeps a later mark on its own place when the mark the plan counted on cannot stand there any more', () => {
    // The last mark's words name the occurrence at 6, and the middle mark's words name the occurrence at 13, which lies
    // beyond what that place leaves it: the plan lets the marks before it stand up to 13 on the middle mark's account.
    // Placed that way the first mark takes the occurrence at 8, the deletion beside it can no longer stand where its
    // words stand and lands at 17 — behind the middle mark's own place, which is then dropped although it stands.
    const body = 'XbXddcXaXbbdXXXdcaXbd';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'delete' as const, at: 8, text: 'q', before: 'c', after: 'X' },
        { id: 's2', kind: 'insert' as const, at: 20, text: 'X', after: 'a' },
        { id: 's3', kind: 'insert' as const, at: 6, text: 'X', before: 'aX', after: 'X' },
        { id: 's4', kind: 'insert' as const, at: 13, text: 'X', before: 'X', after: 'X' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s3', 2],
      ['s1', 6],
      ['s4', 13],
    ]);
  });

  it('keeps an earlier insertion when a tied mark with a bound of its own is dropped', () => {
    // The middle mark's words name the occurrences at 1 and 3, both as far from where it stood, so it is dropped and
    // counted rather than guessed. It still has a bound of its own, and that bound leaves the first mark — an entry
    // written without context, which may stand on no occurrence the middle mark's words name — no place at all, although
    // the occurrence at 5 is free and the last mark can stand behind it.
    const body = 'cXcXbXbXb';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 0, text: 'X' },
        { id: 's2', kind: 'insert' as const, at: 2, text: 'X', before: 'c' },
        { id: 's3', kind: 'insert' as const, at: 4, text: 'X', before: 'b', after: 'X' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 5],
      ['s3', 7],
    ]);
  });

  it('reads a group once although every mark of it is named in turn', () => {
    // 1 001 marks whose words name the occurrences in the reverse order, behind an insertion that moves the cursor past
    // every place their own words name: each pass names one of them and the plan is read again without it. Reading the
    // group's occurrences, matches and own places again for each of those refusals is about a billion comparisons and
    // blocks the editor that opens the scene.
    const label = (index: number): string => `p${String(index).padStart(4, '0')}`;
    const count = 1001;
    const body = `${Array.from({ length: count }, (_, index) => `${label(index)}ab`).join('')}Q`;
    const marks = Array.from({ length: count }, (_, index) => ({ id: `s${index + 1}`, kind: 'insert' as const, at: 7 * index + 5, text: 'ab', before: label(count - 1 - index) }));
    const entry = { suggestions: [{ id: 'c1', kind: 'insert' as const, at: 0, text: 'Q', before: label(count - 1) }, ...marks], comments: [] };
    const started = Date.now();
    const reanchored = reanchor(body, entry);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(reanchored.dropped).toBe(count);
  });

  it('keeps the review a tied mark would have cleared, instead of dropping every mark', () => {
    // The second mark's words name the occurrences at 2 and 4, both as far from where it stood, and the first mark's words
    // stand nowhere. Dropped for that tie, the second mark's bound still leaves the first mark no place at all, so the whole
    // review is cleared; named, the plan is read again without it and the first mark keeps a place of its own.
    const body = 'XbXcXcX';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 3, text: 'X', after: 'Xc' },
        { id: 's2', kind: 'insert' as const, at: 3, text: 'X', after: 'cX' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([['s1', 0]]);
  });

  it('names one refusal at a time, so a mark the plan read again can stand on is not named with it', () => {
    // Two marks of one pass are refused. A plan that named both would drop the second one although it can stand once the
    // plan is read again without the first: the middle place then goes to another mark. Naming the first refusal alone and
    // placing the marks after it again keeps the mark whose own words name that place.
    const body = 'dXXdXaabXXb';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 9, text: 'X', after: 'a' },
        { id: 's2', kind: 'insert' as const, at: 6, text: 'X', before: 'bX', after: 'ab' },
        { id: 's3', kind: 'insert' as const, at: 3, text: 'X', before: 'd', after: 'XX' },
        { id: 's4', kind: 'insert' as const, at: 1, text: 'X', after: 'a' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s4', 4],
      ['s2', 8],
      ['s1', 9],
    ]);
  });

  it('keeps a mark in another part of the body that a dropped mark would have cost its place', () => {
    // Two reviewers inserted X and one inserted Y, and the body holds one of each. The Y mark stands, which leaves the
    // cursor behind the only X: the later X mark cannot stand there, and the plan counted on it, so it reserves that place
    // for a mark that will be dropped — and the earlier X mark, whose own place never moved, is dropped with it. Reading
    // the plan again without the mark that cannot stand keeps the two that can.
    const body = 'abXY';
    const entry = {
      suggestions: [
        { id: 'A', kind: 'insert' as const, at: 0, text: 'X' },
        { id: 'Y', kind: 'insert' as const, at: 1, text: 'Y', after: 'a' },
        { id: 'C', kind: 'insert' as const, at: 4, text: 'X', before: 'a' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['A', 2],
      ['Y', 3],
    ]);
  });

  it('reads a review of many tied marks again without walking every place for each of them', () => {
    // 500 marks of the same word over 4 000 occurrences, each standing midway between two of them and none of whose words
    // still stand: every mark is dropped for a tie, so the cursor never moves and the plan is read again for each of them.
    // Walking every place a mark may stand on for each of those readings is thousands of millions of comparisons and
    // freezes the editor that opens the scene; the places it may stand on are read by search instead.
    const body = 'ab'.repeat(2000);
    const suggestions = Array.from({ length: 500 }, (_, index) => ({ id: `s${index + 1}`, kind: 'insert' as const, at: index * 2 + 1, text: 'ab', before: 'nothing like this' }));
    const started = Date.now();
    const reanchored = reanchor(body, { suggestions, comments: [] });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(reanchored.dropped).toBe(500);
  });

  it('expands a state the chain already read, so a refusal it exposes is not skipped', () => {
    // Five reviewers inserted `b` and the body holds seven of them. The first reading names the mark that cannot stand
    // where the plan counted on it, and the plan read again without it drops two marks — among them a mark that is
    // dropped although it passes a place on to the marks before it. Naming that one as well is a state the search only
    // reaches by expanding the state the chain already read, and it drops a single mark. Where an evaluated state is
    // skipped rather than expanded, that refusal is never tried and two marks are dropped.
    const body = 'abababababaaababa';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 2, text: 'b', after: 'b' },
        { id: 's2', kind: 'insert' as const, at: 5, text: 'b', before: 'bab', after: 'nothing like this' },
        { id: 's3', kind: 'insert' as const, at: 5, text: 'b', before: 'aba', after: 'ba' },
        { id: 's4', kind: 'insert' as const, at: 16, text: 'b', before: 'aba', after: 'aaa' },
        { id: 's5', kind: 'insert' as const, at: 6, text: 'b', before: 'ba', after: 'a' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s1', 1],
      ['s2', 9],
      ['s3', 13],
      ['s5', 15],
    ]);
  });

  it('prefers the reading that named fewer refusals when two of them drop as many marks', () => {
    // Six reviewers inserted `X` and the body holds six of them. The chain's reading names three refusals and keeps the
    // mark whose words stand nowhere at the occurrence another mark's own words surround; a reading that names one refusal
    // keeps as many marks and leaves that mark on its own place. Among readings that drop as many marks the one that
    // named fewest refusals wins, so a mark never moves for refusals that recovered nothing.
    const body = 'XYXYXYXXXY';
    const entry = {
      suggestions: [
        { id: 's1', kind: 'insert' as const, at: 4, text: 'X', before: 'XXX', after: 'XY' },
        { id: 's2', kind: 'insert' as const, at: 10, text: 'X', before: 'nothing like this', after: 'nothing like this' },
        { id: 's3', kind: 'insert' as const, at: 3, text: 'X', after: 'Y' },
        { id: 's4', kind: 'insert' as const, at: 14, text: 'X', before: 'Y', after: 'XXY' },
        { id: 's5', kind: 'insert' as const, at: 1, text: 'X', before: 'XY', after: 'XXX' },
        { id: 's6', kind: 'insert' as const, at: 1, text: 'X', after: 'YX' },
      ],
      comments: [],
    };
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(2);
    expect(reanchored.entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.at])).toEqual([
      ['s6', 0],
      ['s1', 2],
      ['s2', 4],
      ['s4', 6],
    ]);
  });

  it('reads a review of many tied marks and deletions without looking for a deletion context again for every reading', () => {
    // 600 tied insertions and 600 deletions whose context stands nowhere in the body: the plan is read again for every
    // tied mark, and every one of those readings used to look for every deletion's context in the whole body again. What
    // a deletion is looked for in is read once for the whole re-anchoring instead.
    const body = 'ab'.repeat(4000);
    const insertions = Array.from({ length: 600 }, (_, index) => ({ id: `s${index + 1}`, kind: 'insert' as const, at: index * 2 + 1, text: 'ab', before: 'nothing like this' }));
    const deletions = Array.from({ length: 600 }, (_, index) => ({ id: `d${index + 1}`, kind: 'delete' as const, at: index * 13 + 1, text: 'q', before: 'zz', after: 'zz' }));
    const started = Date.now();
    const reanchored = reanchor(body, { suggestions: [...insertions, ...deletions], comments: [] });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(reanchored.dropped).toBe(1200);
  });

  it('shares what many deletions are looked for in when their entry kept the same words around them', () => {
    // 800 deletions whose entry kept the same words around them, over a body that holds 8,000 occurrences of that
    // context: read for every mark, what they are looked for in fills the heap (278 MB and 617 ms measured) although the
    // plan is never read again. Read once for the context — with only the last two places each side stands in, which is
    // all that tells whether one value stands from a place on — the same reading takes 4 ms and 31 MB and drops the same
    // marks.
    const body = 'ab'.repeat(8000);
    const deletions = Array.from({ length: 800 }, (_, index) => ({ id: `d${index + 1}`, kind: 'delete' as const, at: index * 5 + 1, text: 'q', before: 'ab', after: 'ab' }));
    const entry = { suggestions: deletions, comments: [] };
    const heapBefore = process.memoryUsage().heapUsed;
    const started = Date.now();
    const reanchored = reanchor(body, entry);
    const ms = Date.now() - started;
    const heap = process.memoryUsage().heapUsed - heapBefore;
    expect(ms).toBeLessThan(300);
    expect(heap).toBeLessThan(100 * 1024 * 1024);
    expect(reanchored.dropped).toBe(399);
  });
});

describe('a trailing deletion', () => {
  it('stays before the common suffix, so rejecting all reads back to the rejected text', () => {
    const rejected = 'p y w z s';
    const accepted = 'p w s';
    const entry = reviewEntryOf(accepted, rejected)!;
    expect(rejectedText(accepted, entry)).toBe(rejected);
  });
});

describe('an emoji in a tracked change', () => {
  it('is never cut into surrogate halves', () => {
    const accepted = 'a \u{1F600} b';
    const rejected = 'a \u{1F603} b';
    const entry = reviewEntryOf(accepted, rejected)!;
    for (const suggestion of entry.suggestions) expect(hasLoneSurrogate(suggestion.text)).toBe(false);
    expect(rejectedText(accepted, entry)).toBe(rejected);
  });

  it('is not cut in half when a stored fragment is clamped to its cap', () => {
    const text = `${'x'.repeat(REVIEW_TEXT_MAX - 1)}\u{1F600}`;
    const entry = readEntry({ suggestions: [{ id: 's1', kind: 'insert', at: 0, text }] });
    const stored = entry?.suggestions[0]?.text ?? '';
    expect(stored.length).toBeLessThanOrEqual(REVIEW_TEXT_MAX);
    expect(hasLoneSurrogate(stored)).toBe(false);
  });
});

describe('who a surviving suggestion is credited to', () => {
  it('is the reviewer whose own suggestion still stands, not the first source with the same words', () => {
    const accepted = 'one bright two bright three';
    const rejected = 'one bright two three';
    const entry = reviewEntryOf(accepted, rejected, [
      { id: 's1', kind: 'insert', text: 'bright', author: 'A', at: 4 },
      { id: 's2', kind: 'insert', text: 'bright', author: 'B', at: 16 },
    ])!;
    expect(entry.suggestions).toHaveLength(1);
    expect(entry.suggestions[0]?.author).toBe('B');
    expect(entry.suggestions[0]?.id).toBe('s2');
  });

  it('is the reviewer who made a change that is nothing but whitespace', () => {
    // The words the reviewer changed are a single space; the diff reads the whole phrase as the change, and the space
    // stands inside it.
    const entry = reviewEntryOf('ice cream', 'icecream', [{ kind: 'insert', text: ' ', author: 'M. Reviewer' }])!;
    // The diff reads the pair as a replacement: the one word taken out, the two words and the space put in.
    expect(entry.suggestions.map((suggestion) => suggestion.kind)).toEqual(['delete', 'insert']);
    expect(entry.suggestions.find((suggestion) => suggestion.kind === 'insert')?.author).toBe('M. Reviewer');
    expect(entry.suggestions.find((suggestion) => suggestion.kind === 'delete')?.author).toBeUndefined();
  });

  it('is nobody when two sources name the same words and neither says where it stood', () => {
    const entry = reviewEntryOf('one bright two bright three', 'one bright two three', [
      { kind: 'insert', text: 'bright', author: 'A' },
      { kind: 'insert', text: 'bright', author: 'B' },
    ])!;
    expect(entry.suggestions[0]?.author).toBeUndefined();
  });
});

describe('a comment the source placed', () => {
  it('stands at the passage the source named, not at an earlier one that reads the same', () => {
    const body = 'bright and bright';
    const entry = reviewEntryOf(body, body, [], [{ text: 'Which one?', anchor: 'bright', at: 11 }])!;
    expect(entry.comments).toEqual([{ id: 'c1', at: 11, anchor: 'bright', text: 'Which one?' }]);
  });

  it('makes an entry stop matching when its passage no longer stands there', () => {
    const entry = reviewEntryOf('The lighthouse stood bright.', 'The lighthouse stood bright.', [], [{ text: 'Why?', anchor: 'bright' }])!;
    expect(entryMatches('The lighthouse stood dark.', entry)).toBe(false);
  });
});

describe('a deletion whose words already stand in the body', () => {
  it('is dropped and counted, never placed where rejecting it would put those words twice', () => {
    const entry = reviewEntryOf('The ferry came at noon.', 'The ferry left at dawn came at noon.')!;
    // The deletion was settled somewhere the entry was not told: its words are back in the body, and the entry no longer matches it.
    const body = 'The ferry left at dawn came at noon.';
    expect(entryMatches(body, entry)).toBe(false);
    const reanchored = reanchor(body, entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry).toBeNull();
  });

  it('is kept when the text beside it repeats its words, because that is the entry\'s own context', () => {
    // The reviewer deleted one of two identical words: the other still stands right before the place, and the entry says so.
    const entry = reviewEntryOf('the cat', 'the the cat')!;
    const reanchored = reanchor('the cat', entry);
    expect(reanchored.dropped).toBe(0);
    expect(rejectedText('the cat', reanchored.entry!)).toBe('the the cat');
  });

  it('is kept at the edge of the body where its own place, edge and context still stand, though its words stand earlier too', () => {
    // A stale comment makes the entry stale; the trailing deletion still stands at the end of the body, and its words
    // stand once before it as well.
    const entry = {
      suggestions: [{ id: 's1', kind: 'delete' as const, at: 11, text: ' one', before: 'one two one', after: '' }],
      comments: [{ id: 'c1', at: 3, anchor: 'two', text: 'Which one?' }],
    };
    const reanchored = reanchor('one two one', entry);
    expect(reanchored.dropped).toBe(0);
    expect(reanchored.droppedComments).toBe(0);
    expect(reanchored.entry?.suggestions[0]?.at).toBe(11);
    expect(rejectedText('one two one', reanchored.entry!)).toBe('one two one one');
    expect(reanchored.entry?.comments[0]?.at).toBe(4);
  });

  it('is dropped when only one side of its context names the place, rather than put back beside its own words', () => {
    // The reviewer deleted the opening words: nothing stood before them, so one side alone names the place, and the words
    // it would put back already stand there.
    const entry = { suggestions: [{ id: 's1', kind: 'delete' as const, at: 0, text: 'Hello ', before: '', after: 'world' }], comments: [] };
    const reanchored = reanchor('Hello world', entry);
    expect(reanchored.dropped).toBe(1);
    expect(reanchored.entry).toBeNull();
  });
});

describe('a comment whose passage no longer stands where the entry says', () => {
  it('is dropped and counted when the body holds that passage in several places', () => {
    const entry = { suggestions: [], comments: [{ id: 'c1', at: 5, anchor: 'A B', text: 'Which one?' }] };
    const reanchored = reanchor('A B. first A B came at dawn.', entry);
    expect(reanchored.droppedComments).toBe(1);
    expect(reanchored.entry).toBeNull();
  });

  it('is placed when the body holds that passage exactly once', () => {
    const entry = { suggestions: [], comments: [{ id: 'c1', at: 5, anchor: 'A B', text: 'Which one?' }] };
    const reanchored = reanchor('first A B came at dawn.', entry);
    expect(reanchored.droppedComments).toBe(0);
    expect(reanchored.entry?.comments[0]?.at).toBe(6);
  });
});

describe('the diff budget', () => {
  it('refuses a changed middle that would stall the renderer instead of diffing it', () => {
    const words = (prefix: string, count: number): string => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(' ');
    // 3 000 words a side with nothing in common: about 36 million cells of table.
    expect(diffRegions(words('a', 3000), words('b', 3000))).toBeNull();
  });
});
