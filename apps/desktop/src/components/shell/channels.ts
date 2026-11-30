/**
 * A request from one part of the shell to another, by name rather than by import: the listener is whichever shell is showing, and
 * a request nobody listens to returns false so the sender can do the plain thing instead. Kept outside `modern/` so a module both
 * shells load can send one without loading Modern's code.
 */

import type { RailTab } from './regions.js';

export interface Channel<T> {
  /** Sends the request to every listener; true when at least one took it. */
  send(request: T): boolean;
  /** Listens until the returned function is called. */
  listen(listener: (request: T) => void): () => void;
}

export function createChannel<T>(): Channel<T> {
  const listeners = new Set<(request: T) => void>();
  return {
    send(request) {
      for (const listener of [...listeners]) listener(request);
      return listeners.size > 0;
    },
    listen(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Open the sidebar on a tab (#307 listens). */
export const sidebarChannel: Channel<{ readonly tab: RailTab | 'agent' }> = createChannel<{ readonly tab: RailTab | 'agent' }>();
