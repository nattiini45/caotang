/**
 * A hall's suggested checks ([halls.md §10, default 11](../../docs/architecture/halls.md)): offered once per project, only for checks this build
 * has and the writer is not already running, and the question closes on either answer — "not now" is an answer, not a deferral.
 */

import { describe, expect, it } from 'vitest';

import { DETERMINISTIC_CHECK_IDS } from '@caotang/coherence';

import { hallChecksToOffer, withHallChecks } from '../src/app/hall-checks.js';

const PROJECT = 'p_01M90KQNG483SE66BS8XKWZ8MT';
const SUGGESTED = ['codex.alias-collisions', 'timeline.window'];
const ALL_ON = [...DETERMINISTIC_CHECK_IDS];

describe('a hall’s suggested checks', () => {
  it('offers the suggestion’s checks this build has, in registry order', () => {
    expect(hallChecksToOffer(SUGGESTED, [], {}, PROJECT)).toEqual(['codex.alias-collisions', 'timeline.window']);
  });

  it('leaves out a check the writer already runs, and asks nothing when that is all of them', () => {
    expect(hallChecksToOffer(SUGGESTED, ['codex.alias-collisions'], {}, PROJECT)).toEqual(['timeline.window']);
    expect(hallChecksToOffer(SUGGESTED, ALL_ON, {}, PROJECT)).toBeUndefined();
  });

  it('drops a check this build does not have rather than showing a name it cannot run', () => {
    expect(hallChecksToOffer(['codex.alias-collisions', 'av.from-the-future'], [], {}, PROJECT)).toEqual(['codex.alias-collisions']);
    expect(hallChecksToOffer(['av.from-the-future'], [], {}, PROJECT)).toBeUndefined();
  });

  it('asks once: a project the writer answered is closed, whether they said yes or not now', () => {
    expect(hallChecksToOffer(SUGGESTED, [], { [PROJECT]: null }, PROJECT)).toBeUndefined();
    expect(hallChecksToOffer(SUGGESTED, [], { [PROJECT]: ['codex.alias-collisions'] }, PROJECT)).toBeUndefined();
    // Another project's answer is not this one's.
    expect(hallChecksToOffer(SUGGESTED, [], { p_other: null }, PROJECT)).toEqual(['codex.alias-collisions', 'timeline.window']);
  });

  it('turns the offered checks on beside the ones already there, in registry order', () => {
    const on = withHallChecks(['plot.unresolved-thread'], ['timeline.window', 'codex.alias-collisions']);
    expect(on).toEqual(['codex.alias-collisions', 'timeline.window', 'plot.unresolved-thread']);
    expect(withHallChecks(ALL_ON, ['timeline.window'])).toEqual(ALL_ON);
  });
});
