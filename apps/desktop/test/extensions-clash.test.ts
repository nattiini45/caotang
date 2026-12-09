/**
 * The clash report of extensions.md §5: a skill name two enabled extensions carry is offered from the first in install order,
 * and the collision is reported in the Extensions list and on the install card — never resolved silently. The helpers here are
 * what both surfaces read, and they resolve exactly the way the harness's merge does.
 */
import { describe, expect, it } from 'vitest';

import type { Skill } from '@caotang/skills';

import { candidateClashes, extensionClashes } from '../src/app/extensions.js';
import type { StoredExtension } from '../src/app/extensions-commands.js';

function skill(name: string): Skill {
  return { frontMatter: { name, description: `${name}.` }, body: '', files: [], pin: '' } as unknown as Skill;
}

function row(name: string, skills: readonly string[], enabled = true): StoredExtension {
  return {
    name,
    version: '1.0.0',
    title: `The ${name} extension`,
    description: '',
    pin: 'pin',
    enabled,
    permissions: ['skills'],
    skills: skills.map(skill),
    servers: [],
    source: 'caotang',
    skipped: [],
    installedAt: 0,
    texts: {},
  };
}

describe('the extension skill clash report (extensions.md §5)', () => {
  it('a name two enabled extensions carry is the first carrier’s, and the later one is the loser', () => {
    const installed = [row('alpha', ['coverage', 'beats']), row('beta', ['coverage'])];
    expect(extensionClashes(installed)).toEqual([{ skill: 'coverage', loser: 'beta', winner: 'alpha' }]);
  });

  it('distinct names never clash, and a disabled extension takes no part', () => {
    expect(extensionClashes([row('alpha', ['coverage']), row('beta', ['beats'])])).toEqual([]);
    // The winner disabled means nothing is silently resolved: the later extension's skill is simply offered.
    expect(extensionClashes([row('alpha', ['coverage'], false), row('beta', ['coverage'])])).toEqual([]);
    // The loser disabled means the collision cannot take effect either, so there is nothing to report.
    expect(extensionClashes([row('alpha', ['coverage']), row('beta', ['coverage'], false)])).toEqual([]);
  });

  it('install order decides: the rows are read in the order the harness merges them', () => {
    const installed = [row('beta', ['coverage']), row('alpha', ['coverage'])];
    expect(extensionClashes(installed)).toEqual([{ skill: 'coverage', loser: 'alpha', winner: 'beta' }]);
  });

  it('a candidate bundle clashes against what is installed, but never against the row it would update', () => {
    const installed = [row('alpha', ['coverage']), row('beta', ['beats'])];
    expect(candidateClashes(installed, { name: 'gamma', skills: [skill('coverage'), skill('pacing')] })).toEqual([
      { skill: 'coverage', loser: 'gamma', winner: 'alpha' },
    ]);
    // The same bundle as an update of alpha itself: alpha's own row is left out, so nothing is reported.
    expect(candidateClashes(installed, { name: 'alpha', skills: [skill('coverage')] })).toEqual([]);
    // No collision at all.
    expect(candidateClashes(installed, { name: 'gamma', skills: [skill('pacing')] })).toEqual([]);
  });
});
