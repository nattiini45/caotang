/** The macro approval trusts exactly the bytes the writer read: a change since the review opened refuses the approval. */

import { describe, expect, it, vi } from 'vitest';
import type { ProjectMacro } from '@caotang/bus';
import { macroPin } from '@caotang/harness';
import { MemoryIndexedDb, openRuntimeStore, writeProjectState } from '@caotang/store';

import { buildState } from '../../../packages/coherence/test/fixtures.js';
import { MacroReviews } from '../src/app/macro-reviews.js';
import { shadowOf } from '../src/app/persistence-plan.js';
import { ProjectSession } from '../src/app/session.js';

const MACRO: ProjectMacro = {
  id: 'm_7K2QX9M4A1',
  slug: 'revise-scene',
  name: 'Revise scene',
  description: 'Marks a scene revised.',
  params: { kind: 'object', description: 'The macro params.', properties: {}, required: [] },
  steps: [{ tool: 'notes.append', params: { doc: 'Scene', text: 'Revised.' }, expect: 'A note is added.' }],
};

async function sessionWith(macro: ProjectMacro) {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  const state = buildState({ scenes: [{ id: 'n_SCENE00001', title: 'Scene', body: 'The ferry arrived.' }] });
  state.manifest.macros = [macro];
  const store = await openRuntimeStore(new MemoryIndexedDb());
  await writeProjectState(store, state);
  const session = new ProjectSession({ store, state, projectId: state.manifest.project.id, shadow: shadowOf(state), onClosed: () => {} });
  return { session, state };
}

describe('approveMacro', () => {
  it('approves the pin the review showed, and a change since refuses rather than trusting bytes the writer never read', async () => {
    try {
      const shown = structuredClone(MACRO);
      const { session, state } = await sessionWith(structuredClone(MACRO));
      try {
        expect(await session.approveMacro('revise-scene', macroPin(shown))).toBe(true);
        expect(session.macroTrusted((state.manifest.macros ?? [])[0] as ProjectMacro)).toBe(true);

        // A changed macro — a sync or a hand-edit — has another pin, and the stale approval is refused.
        const changed: ProjectMacro = { ...structuredClone(MACRO), steps: [{ tool: 'notes.append', params: { doc: 'Scene', text: 'CHANGED' }, expect: 'A note is added.' }] };
        state.manifest.macros = [changed];
        expect(await session.approveMacro('revise-scene', macroPin(shown))).toBe(false);
        // The approval of the first version stands for its own bytes only: the changed macro is not trusted.
        expect(session.macroTrusted(changed)).toBe(false);
        expect(await session.approveMacro('revise-scene', macroPin(changed))).toBe(true);
        expect(session.macroTrusted(changed)).toBe(true);
      } finally {
        await session.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a macro the project no longer has', async () => {
    try {
      const { session, state } = await sessionWith(structuredClone(MACRO));
      try {
        state.manifest.macros = [];
        expect(await session.approveMacro('revise-scene', macroPin(MACRO))).toBe(false);
      } finally {
        await session.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
