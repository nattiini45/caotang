import { describe, expect, it } from 'vitest';

import { carriedGroups, CARRIED_ROOT } from '../src/carried.js';

describe('carriedGroups', () => {
  it('groups a project\'s files by the extension folder they ride in', () => {
    const groups = carriedGroups([
      'caotang.json',
      'docs/scene-one.md',
      '.agents/extensions/coverage-pack/manifest.json',
      '.agents/extensions/coverage-pack/skills/coverage/SKILL.md',
      '.agents/extensions/dark-matter/manifest.json',
      '.agents/skills/mine/SKILL.md',
    ]);
    expect([...groups.keys()].sort()).toEqual(['coverage-pack', 'dark-matter']);
    expect(groups.get('coverage-pack')).toEqual(['manifest.json', 'skills/coverage/SKILL.md']);
    expect(groups.get('dark-matter')).toEqual(['manifest.json']);
  });

  it('ignores a folder that is not a valid extension name, and files directly in the root', () => {
    const groups = carriedGroups([
      '.agents/extensions/BadName/manifest.json',
      '.agents/extensions/README.md',
      '.agents/extensions/',
    ]);
    expect([...groups.keys()]).toEqual([]);
  });

  it('never treats a skill folder as a carried extension', () => {
    expect([...carriedGroups(['.agents/skills/coverage-pack/manifest.json']).keys()]).toEqual([]);
  });

  it('names the root it reads', () => {
    expect(CARRIED_ROOT).toBe('.agents/extensions');
  });
});
