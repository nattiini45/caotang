/**
 * The normalisation and classification rules that detection and `codex.read` share.
 */
import { describe, expect, it } from 'vitest';

import { atWordBoundary, canonical, caseFold, estimateTokens, isLatinTerm, tokensForChars } from '../src/text.js';

describe('canonical', () => {
  it.each([
    ['composes decomposed characters to NFC', 'Elená', 'Elená'],
    ['folds typographic apostrophes to the straight one', 'O’Brien ‘quoted’ OʼNeil', "O'Brien 'quoted' O'Neil"],
  ])('%s', (_label, raw, expected) => {
    expect(canonical(raw)).toBe(expected);
  });
});

describe('caseFold', () => {
  it.each([
    ['lowercases ASCII and accented letters', 'ÉLODIE Élodie', 'élodie élodie'],
    ['folds final sigma to sigma, so the two spellings of a Greek word meet', 'ΟΔΥΣΣΕΎΣ', caseFold('Οδυσσεύς')],
    ['folds long s to s', 'ſ', 's'],
    ['keeps dotted capital I, which has no simple fold', 'İ', 'İ'],
  ])('%s', (_label, raw, expected) => {
    expect(caseFold(raw)).toBe(expected);
  });

  it.each(['İstanbul', 'ΟΔΥΣΣΕΎΣ', 'ßtraße', 'plain ASCII', '艾琳 Élodie 𝒜'])('never changes the length of %s, so indices carry across', (sample) => {
    expect(caseFold(sample).length, sample).toBe(sample.length);
  });
});

describe('isLatinTerm', () => {
  it.each([
    ['Elena', true],
    ['Élodie', true],
    ['Dr. Who', true],
    ['Room 101', true],
    ['1984', true],
    ['AT&T', true],
    ['艾琳', false],
    ['Елена', false],
    ['Elena艾', false],
    ['!!!', false],
    ['', false],
  ])('classifies %j as Latin: %s', (term, expected) => {
    expect(isLatinTerm(term)).toBe(expected);
  });
});

describe('atWordBoundary', () => {
  // codex.md §4 rule 2: the neighbour must be a non-letter-or-digit. CJK, kana and Hangul are letters.
  it.each([
    ['a CJK letter next to a Latin term blocks the match', '我用AI写作', 2, 4, false],
    ['a kana letter after a Latin term blocks the match', 'Elenaは', 0, 5, false],
    ['a Hangul letter after a Latin term blocks the match', 'Elena가', 0, 5, false],
    ['CJK punctuation on both sides of a Latin term is a boundary', '「AI」', 1, 3, true],
    ['a combining mark after the term is part of the letter, so it blocks the match', 'Ann\u0331', 0, 3, false],
    ['a combining mark before the term is part of the letter, so it blocks the match', '\u0331Ann', 1, 4, false],
    ['a Latin letter is a word character', 'AIs', 0, 2, false],
    // U+1D49C is MATHEMATICAL SCRIPT CAPITAL A, a letter in an astral plane.
    ['a letter outside the BMP is a word character', 'Ann\u{1D49C}', 0, 3, false],
    ['both ends of the string are boundaries', 'Ann', 0, 3, true],
  ])('%s', (_label, text, start, end, expected) => {
    expect(atWordBoundary(text, start, end)).toBe(expected);
  });
});

describe('token estimate (context-assembly §3)', () => {
  it('is ceil(chars / 4)', () => {
    expect(tokensForChars(0)).toBe(0);
    expect(tokensForChars(4)).toBe(1);
    expect(tokensForChars(5)).toBe(2);
    expect(estimateTokens('abcde')).toBe(2);
  });
});
