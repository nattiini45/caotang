/**
 * The hall card's words ([halls.md §5.2](../../docs/architecture/halls.md), H-5): a hall names itself in the project's language, falls back to
 * English once, and falls back to its id rather than showing a writer nothing. A project whose hall this build no longer ships still gets a
 * word here, because the manifest keeps an id it does not know.
 */

import { describe, expect, it } from 'vitest';

import { hallOfHookOrigin, hallTitleOf, previousHallHooks } from '../src/components/hall-details-model.js';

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

describe('hallOfHookOrigin', () => {
  it('reads the hall id from a hall:<id>@<version> tag', () => {
    expect(hallOfHookOrigin('hall:study@1')).toBe('study');
    expect(hallOfHookOrigin('hall:future-hall@12')).toBe('future-hall');
  });

  it('answers nothing for a hook the writer made or a tag this build cannot read', () => {
    for (const bad of [undefined, '', 'study@1', 'hall:Study@1', 'hall:study@0', 'hall:study']) expect(hallOfHookOrigin(bad), String(bad)).toBeUndefined();
  });
});

describe('previousHallHooks', () => {
  const hooks = [
    { id: 'h_0000000001', name: 'Mine' },
    { id: 'h_0000000002', name: 'Study tutor', origin: 'hall:study@1' },
    { id: 'h_0000000003', name: 'Legal check', origin: 'hall:professional@2' },
  ];

  it('offers only hooks a hall other than the current one wrote, never the writer’s own', () => {
    expect(previousHallHooks(hooks, 'study').map((hook) => hook.name)).toEqual(['Legal check']);
    expect(previousHallHooks(hooks, 'professional').map((hook) => hook.name)).toEqual(['Study tutor']);
  });

  it('offers every hall-tagged hook when the project has no hall left', () => {
    expect(previousHallHooks(hooks, undefined).map((hook) => hook.name)).toEqual(['Study tutor', 'Legal check']);
  });

  it('offers nothing when the hooks are the writer’s own or the current hall’s', () => {
    expect(previousHallHooks(hooks.filter((hook) => hook.name === 'Mine'), 'study')).toEqual([]);
    expect(previousHallHooks(hooks.filter((hook) => hook.name === 'Study tutor'), 'study')).toEqual([]);
  });
});
