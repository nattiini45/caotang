/**
 * Whether the page a shell draws is on screen. A shell that can hide the page while the editor stays mounted (the windowed desktop's
 * closed or minimised page window, window-manager.md §4) provides `false`, so the editor counts itself hidden: a draft is read only
 * while it is on screen (agent.ts, setEditorVisible), never because a hidden window still holds it.
 */
import { createContext } from 'react';

export const PageShown = createContext(true);
