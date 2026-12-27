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
  'Nested marks: [[@inner]] and [pre [@key]] and [@outer, p. 1].',
  'A nested code span: ``a `[@inside]` b`` and [@after].',
  'Many openers: [[[[[@deep]]]]] and [not @ a citation].',
  'Keys that differ by case: [@Smith] and [@smith].',
];

/** A deterministic sample of short bodies over the syntax's own characters, so every overlap of brackets, @ and commas is compared. */
function sampleBodies(count: number): string[] {
  const alphabet = ['[', ']', '@', ',', '-', 'k', 'e', 'y', ' ', '\n', '`'];
  let state = 0x2f6e2b1;
  const next = (): number => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state >>> 16;
  };
  const bodies: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const length = next() % 18;
    let body = '';
    for (let at = 0; at < length; at += 1) body += alphabet[next() % alphabet.length] ?? '';
    bodies.push(body);
  }
  return bodies;
}

describe('the coherence key scan mirrors csl findCitations', () => {
  it('reads the same keys and spans on every body of the corpus', () => {
    for (const body of CORPUS) {
      expect(citationKeys(body), body).toEqual(findCitations(body).map((mark) => ({ key: mark.key, start: mark.start, end: mark.end })));
    }
  });

  it('reads the same keys and spans on a deterministic sample of overlapping brackets, @ and commas', () => {
    for (const body of sampleBodies(400)) {
      expect(citationKeys(body), JSON.stringify(body)).toEqual(findCitations(body).map((mark) => ({ key: mark.key, start: mark.start, end: mark.end })));
    }
  });

  it('reads unmatched and malformed opening brackets in linear time', () => {
    expect(citationKeys('['.repeat(100_000))).toEqual([]);
    expect(citationKeys('['.repeat(50_000) + ']'.repeat(50_000))).toEqual([]);
    const one = citationKeys('['.repeat(50_000) + '[@key]');
    expect(one.map((mark) => mark.key)).toEqual(['key']);
  });
});
