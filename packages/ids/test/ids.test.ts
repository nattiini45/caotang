import { describe, expect, it } from 'vitest';
import {
  CROCKFORD_ALPHABET,
  CROCKFORD_ALPHABET_ESCAPED,
  ID_BODY_PATTERN,
  ID_LENGTH,
  isFixedRoot,
  isGeneratedId,
  isIdWithPrefix,
  newId,
  seededId,
} from '../src/index.js';

describe('ids', () => {
  it('emits the documented prefix + 10 Crockford base32 chars', () => {
    const id = newId('n');
    expect(id).toMatch(/^n_[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/);
  });

  it('never emits I, L, O or U', () => {
    for (let i = 0; i < 500; i += 1) {
      const body = newId('p').slice(2);
      for (const ch of body) expect(CROCKFORD_ALPHABET).toContain(ch);
    }
  });

  it('re-rolls on collision when a taken set is supplied', () => {
    const first = newId('n');
    const taken = new Set([first]);
    const second = newId('n', { taken });
    expect(second).not.toBe(first);
  });

  // Every consumer checks ten Crockford chars after the prefix, so the exhaustion path keeps the shape too.
  it('re-rolls at the same length when every candidate is taken, and still mints a usable id', () => {
    let draw = 0;
    const source = (n: number): Uint8Array => new Uint8Array(n).fill(draw++ < 8 ? 0 : 1);
    // Pinned: the source switches at draw 8, so only maxAttempts 8 exercises the second round.
    const id = newId('n', { randomBytes: source, taken: new Set(['n_0000000000']), maxAttempts: 8 });
    expect(id).toMatch(/^n_[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/);
    expect(isGeneratedId(id)).toBe(true);
    expect(id).not.toBe('n_0000000000');
  });

  it('fails loudly when every draw is taken, rather than handing back a duplicate or a malformed id', () => {
    const source = (n: number): Uint8Array => new Uint8Array(n).fill(0);
    // Pinned: both rounds (maxAttempts * 2 draws) must be exhausted for the throw.
    expect(() => newId('n', { randomBytes: source, taken: new Set(['n_0000000000']), maxAttempts: 8 })).toThrow(
      /could not mint a unique n_ id/,
    );
  });

  it('is deterministic under a seeded generator', () => {
    expect(seededId('c', 42)).toBe(seededId('c', 42));
    expect(seededId('c', 42)).not.toBe(seededId('c', 43));
  });

  it('recognises the three fixed roots as reserved, not generated', () => {
    expect(isFixedRoot('manuscript')).toBe(true);
    expect(isGeneratedId('manuscript')).toBe(false);
    expect(isGeneratedId(newId('n'))).toBe(true);
  });

  it.each(['f', 'r', 'w', 'k', 'prv', 'task', 't'] as const)('mints the %s_ prefix (coherence, provider, background and recurring tasks) in the documented shape', (prefix) => {
    const id = newId(prefix);
    expect(id).toMatch(new RegExp(`^${prefix}_[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$`));
    expect(isIdWithPrefix(prefix, id)).toBe(true);
  });

  it('refuses an id of another family even when the body is well formed', () => {
    expect(isIdWithPrefix('f', newId('c'))).toBe(false);
    expect(isIdWithPrefix('prv', newId('p'))).toBe(false);
  });

  it('rejects malformed ids', () => {
    expect(isGeneratedId('n_short')).toBe(false);
    expect(isGeneratedId('n_7K2QX9M4AI')).toBe(false); // trailing I is out of alphabet
    expect(isGeneratedId('nope')).toBe(false);
  });

  // Pinned by the rule, not by today's alphabet, which holds no metacharacter and would pass either way.
  it('escapes the alphabet for a character class, and builds the body pattern from it', () => {
    expect(CROCKFORD_ALPHABET_ESCAPED.replace(/\\./g, '')).not.toMatch(/[\]^-]/);
    expect(ID_BODY_PATTERN).toBe(`[${CROCKFORD_ALPHABET_ESCAPED}]{${ID_LENGTH}}`);
    const body = new RegExp(`^${ID_BODY_PATTERN}$`);
    expect(body.test(newId('n').slice(2))).toBe(true);
    expect(body.test('7K2QX9M4A')).toBe(false); // nine chars is not the length
    expect(body.test('7K2QX9M4AI')).toBe(false); // trailing I is out of alphabet
  });
});
