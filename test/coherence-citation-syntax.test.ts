/**
 * The coherence module's `[@key]` scan mirrors `findCitations` in `@caotang/csl` (csl.md §13): the coherence package cannot depend on
 * the lazy csl engine, so `packages/coherence/src/citation-keys.ts` holds a copy of the reader. This test holds the two to the same
 * keys and spans on one corpus, so a syntax change cannot land in only one of them.
 */
import { describe, expect, it } from 'vitest';

import { citationKeys } from '../packages/coherence/src/citation-keys.js';
import { findCitations } from '../packages/csl/src/citations.js';

const CORPUS = [
  'See [@smith2020].',
  '[-@key] and [@see @key, p. 12] and [@key, §3].',
  'Two: [@a] and [@b], then [@a] again.',
  'A key with marks: [@a_b:c.#$%&+?<>~/-].',
  'Not citations: [at] a [@] bracket, unbalanced [@key.',
  'An inline code span `[@inline]` and [@after].',
  'A fence:\n\n```\n[@fenced]\n```\n\nThen [@after].',
  'An unclosed fence with no closer: ```\n[@after].',
  'A line of ```inline``` is not a fence, so [@after].',
];

describe('the coherence key scan mirrors csl findCitations', () => {
  it('reads the same keys and spans on every body of the corpus', () => {
    for (const body of CORPUS) {
      expect(citationKeys(body), body).toEqual(findCitations(body).map((mark) => ({ key: mark.key, start: mark.start, end: mark.end })));
    }
  });
});
