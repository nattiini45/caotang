import type { CommandName } from '../../packages/bus/src/index.js';
import { fixedClock } from '../../packages/bus/src/testing.js';
import type { ProjectState } from '../../packages/store/src/index.js';
import { storeHarness } from '../../packages/store/src/testing.js';

import type { ProjectSession } from '../../apps/desktop/src/app/session.js';

/**
 * The part of a session the furniture store and the goal probe read, over the real bus: a dispatch runs through `execute()` and the
 * store's own registry, so a saved filter or goal is what the bus wrote into the manifest, and nothing is faked. Nothing is pending in
 * it: its saves settle at once, and the save state reads as saved. Not a spec file: it is imported.
 */
export function busSession(state: ProjectState, options: { projectId: string; now: number; sittingWords?: number }): ProjectSession {
  const { projectId, now, sittingWords = 0 } = options;
  const harness = storeHarness({ state, clock: fixedClock(now), createdAt: now });
  const listeners = new Set<() => void>();
  return {
    projectId,
    state,
    undo: harness.undo,
    sittingWords: () => sittingWords,
    settle: async () => {},
    saveState: () => 'saved',
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch: (name: CommandName, params: Record<string, unknown>) => {
      const result = harness.send(name, params);
      for (const listener of listeners) listener();
      return result;
    },
  } as unknown as ProjectSession;
}
