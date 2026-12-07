/** Source shelf metadata participates in the session persistence plan without entering the startup persistence path. */

import { describe, expect, it } from 'vitest';
import { createEmptyManifest, createProjectState } from '@caotang/store';
import { planPersistence, shadowOf } from '../src/app/persistence-plan.js';

const OPENED = new Date('2026-12-06T10:00:00.000Z');

function shelf() {
  return {
    version: 1 as const,
    sources: [{
      id: 's_0123456789',
      kind: 'pdf' as const,
      title: 'A paper',
      origin: { importedAt: OPENED.toISOString(), via: 'file' as const },
      addedAt: OPENED.toISOString(),
      updatedAt: OPENED.toISOString(),
    }],
    annotations: [],
  };
}

describe('source shelf persistence planning', () => {
  it('is no work when the shelf object is unchanged', () => {
    const state = createProjectState(createEmptyManifest('Research', OPENED));
    state.sources = shelf();
    expect(planPersistence(shadowOf(state), state).kind).toBe('none');
  });

  it('writes the whole project state when a command replaces the shelf object', () => {
    const state = createProjectState(createEmptyManifest('Research', OPENED));
    state.sources = shelf();
    const shadow = shadowOf(state);
    state.sources = {
      ...state.sources,
      annotations: [{
        id: 'h_0123456789',
        sourceId: 's_0123456789',
        kind: 'highlight',
        anchor: {
          address: { page: 0 },
          from: 0,
          to: 4,
          exact: 'note',
          prefix: '',
          suffix: '',
          sourceSha: 'ABCDEF',
          textSha: 'FEDCBA',
        },
        origin: 'writer',
        createdAt: OPENED.toISOString(),
        updatedAt: OPENED.toISOString(),
      }],
    };
    const plan = planPersistence(shadow, state);
    expect(plan.kind).toBe('full');
    if (plan.kind !== 'full') return;
    expect(plan.state.sources).toEqual(state.sources);
    expect(plan.state.sources).not.toBe(state.sources);
    expect(plan.state.sources?.annotations[0]).not.toBe(state.sources.annotations[0]);
    expect(plan.next.sources).toBe(state.sources);
  });
});
