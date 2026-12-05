/**
 * The hall card's words ([halls.md §5.2](../../docs/architecture/halls.md), H-5): a hall names itself in the project's language, falls back to
 * English once, and falls back to its id rather than showing a writer nothing. A project whose hall this build no longer ships still gets a
 * word here, because the manifest keeps an id it does not know.
 */

import { describe, expect, it } from 'vitest';

import { hallTitleOf } from '../src/components/hall-details-model.js';

const HALL = { id: 'study', titles: { en: { name: 'Study Hall' }, de: { name: 'Studierstube' } } };

describe('hallTitleOf', () => {
  it('names the hall in the project language', () => {
    expect(hallTitleOf(HALL, 'de')).toBe('Studierstube');
    expect(hallTitleOf(HALL, 'de-DE')).toBe('Studierstube');
  });

  it('falls back to English for a language the definition does not carry', () => {
    expect(hallTitleOf(HALL, 'fr')).toBe('Study Hall');
  });

  it('falls back to English when the language names a region the definition lacks', () => {
    expect(hallTitleOf({ id: 'x', titles: { en: { name: 'English only' } } }, '')).toBe('English only');
  });

  it('shows an id, not nothing, for a hall this build does not have', () => {
    expect(hallTitleOf({ id: 'attic', titles: {} }, 'de')).toBe('attic');
    expect(hallTitleOf('attic', 'de')).toBe('attic');
  });
});
