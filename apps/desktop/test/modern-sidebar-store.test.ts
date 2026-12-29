/**
 * The binder sidebar's store above the components that draw it (components/shell/modern/sidebar-store.ts; modern-interface.md §8.5,
 * #698): what a reset forgets, and the Agent log shown last that outlives the wide sidebar and the drawer taking turns.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import {
  AGENT_OPENER_ID,
  MANUSCRIPT_ID,
  dispatchSidebar,
  focusRequest,
  goalsOpen,
  lastAgent,
  requestSidebarFocus,
  resetSidebar,
  setGoalsOpen,
  setLastAgent,
  setSidebarOpener,
  sidebarOpener,
  sidebarState,
} from '../src/components/shell/modern/sidebar-store.js';

/** Leaves the sidebar as a writer who opened it on the Agent's Trace log and the Goals disclosure would. */
function useSidebar(): void {
  dispatchSidebar({ type: 'open' });
  setSidebarOpener(AGENT_OPENER_ID);
  setGoalsOpen(true);
  requestSidebarFocus('row', 'scene-1');
  setLastAgent('trace');
}

describe('the sidebar store', () => {
  beforeEach(() => {
    resetSidebar(false);
  });

  it('starts afresh when the shell is drawn again: closed, no opener, no open disclosure, no focus request, no Agent log', () => {
    useSidebar();
    resetSidebar(false);
    expect(sidebarState()).toEqual({ kind: 'closed', intent: 'none' });
    expect(sidebarOpener()).toBe(MANUSCRIPT_ID);
    expect(goalsOpen()).toBe(false);
    expect(focusRequest()).toBeNull();
    expect(lastAgent()).toBeNull();
  });

  it('starts pinned when the pin is on', () => {
    resetSidebar(true);
    expect(sidebarState()).toEqual({ kind: 'pinned' });
  });

  it('keeps the Agent log shown last when the wide sidebar and the drawer take turns, and forgets the rest', () => {
    useSidebar();
    resetSidebar(false, { keepAgent: true });
    expect(lastAgent()).toBe('trace');
    expect(sidebarState()).toEqual({ kind: 'closed', intent: 'none' });
    expect(sidebarOpener()).toBe(MANUSCRIPT_ID);
    expect(goalsOpen()).toBe(false);
    expect(focusRequest()).toBeNull();
  });

  it('forgets the Agent log again when the shell is drawn afresh', () => {
    useSidebar();
    resetSidebar(false, { keepAgent: true });
    resetSidebar(false);
    expect(lastAgent()).toBeNull();
  });
});
