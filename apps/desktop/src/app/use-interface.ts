/**
 * The interface as a hook (modern-interface.md §4.1, #698).
 *
 * Since both shells arrange one workspace tree, a live switch re-renders the arrangement and no longer remounts the regions inside
 * it, so a region that reads the interface as it renders can no longer count on a remount to read it again. Such a component
 * subscribes here: {@link useInterface} answers the interface on screen and re-renders the caller whenever it changes.
 *
 * `useIsModern` is the same answer as a boolean, for the Classic components Modern restructures (the Stageshow polish, #361). It
 * follows the interface on screen, not `data-shell`, which says what was chosen before Modern's chunk has loaded.
 */
import { useSyncExternalStore } from 'react';

import { currentInterface, subscribeInterface, type Interface } from './interface.js';

/** The interface the workspace lays out now; re-renders the caller whenever it changes. */
export function useInterface(): Interface {
  return useSyncExternalStore(subscribeInterface, currentInterface);
}

/** Whether the interface on screen is Modern; re-renders the caller whenever that changes. */
export function useIsModern(): boolean {
  return useInterface() === 'modern';
}
