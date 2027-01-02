// @vitest-environment jsdom
/**
 * The back coordinator (docs/architecture/mobile.md §6.1): the guard entry it keeps while anything is open, what a popstate
 * closes, and what the hardware back button does. The first half drives the coordinator with a history that keeps the browser's
 * own timing — `pushState` is immediate and drops what stood ahead, `back` and `go` land later, one `popstate` each — so a
 * step that would leave the page can be told from one that stays on it. The second half mounts the hook in the page with the
 * real modal stack and a stand-in for the Android bridge's back event.
 */

import { act, StrictMode, useState, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BackCoordinator, type BackHistory, type BackOpenings } from '../src/app/back-coordinator.js';
import { DialogShell } from '../src/components/modal.js';
import { modalStack } from '../src/components/modal-stack.js';
import { useBackNavigation } from '../src/components/shell/use-back-navigation.js';
import { setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

const CLOSED: BackOpenings = { panel: false, dialogs: 0, accountProject: false };

interface Browser {
  readonly history: BackHistory;
  readonly entries: unknown[];
  readonly pushes: unknown[];
  readonly gos: number[];
  readonly backs: number;
  /** Where the studio's own entry stands in `entries`. */
  readonly page: number;
  /** Where the history stands now. */
  position(): number;
  /** The entries the history can go back through: the studio's own entry and what stands before it, never a guard. */
  under(): readonly unknown[];
  /** Lets every traversal asked for so far land, in order, each with its `popstate`. */
  settle(): void;
  /** The writer's own Back or Forward: a traversal the page did not ask for. */
  traverse(delta: number): void;
}

/**
 * A history with the browser's own timing. `before` puts a page ahead of the studio, so a step that leaves the page can be told
 * from one that stays on it; `refusals` is how many `pushState` calls the browser throws at before it takes one.
 */
function browserHistory(onPop: (state: unknown) => void, before = false, refusals = 0): Browser {
  const page = before ? 1 : 0;
  const entries: unknown[] = before ? ['the page before', null] : [null];
  let index = page;
  let left = refusals;
  let backs = 0;
  const queue: number[] = [];
  const pushes: unknown[] = [];
  const gos: number[] = [];
  const history: BackHistory = {
    pushState: (data: unknown) => {
      if (left > 0) {
        left -= 1;
        throw new Error('SecurityError');
      }
      entries.length = index + 1;
      entries.push(data);
      index += 1;
      pushes.push(data);
    },
    back: () => {
      backs += 1;
      queue.push(-1);
    },
    go: (delta: number) => {
      gos.push(delta);
      queue.push(delta);
    },
    get state(): unknown {
      return entries[index];
    },
  };
  return {
    history,
    entries,
    pushes,
    gos,
    page,
    get backs() {
      return backs;
    },
    position: () => index,
    under: () => entries.slice(0, index + 1),
    settle: () => {
      while (queue.length > 0) {
        const delta = queue.shift() as number;
        const next = index + delta;
        // A traversal that would go nowhere is ignored, as a browser ignores it.
        if (next < 0 || next >= entries.length) continue;
        index = next;
        onPop(entries[index]);
      }
    },
    traverse: (delta: number) => {
      queue.push(delta);
    },
  };
}

/** A coordinator on a browser history made by `make`, with the thing each landing answered. */
function coordinatorOn(make: (onPop: (state: unknown) => void) => Browser): {
  readonly stand: Browser;
  readonly coordinator: BackCoordinator;
  readonly popped: (string | null)[];
} {
  const popped: (string | null)[] = [];
  let coordinator: BackCoordinator | null = null;
  const stand = make((state) => {
    popped.push(coordinator?.popped(state) ?? null);
  });
  coordinator = new BackCoordinator(stand.history);
  return { stand, coordinator, popped };
}

describe('the coordinator and the history', () => {
  it('pushes one guard entry when the first thing opens, and none for the things after it', () => {
    const { stand, coordinator } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true });
    coordinator.sync({ ...CLOSED, panel: true, dialogs: 1 });
    coordinator.sync({ ...CLOSED, panel: true, dialogs: 1, accountProject: true });
    expect(stand.pushes).toHaveLength(1);
    expect(stand.pushes[0]).toMatchObject({ caotangBack: 'guard', index: 1 });
    expect(coordinator.stack.entries).toEqual(['panel', 'dialog', 'account-project']);
    expect(stand.position()).toBe(stand.page + 1);
  });

  it('pushes nothing for a thing that is already open, nor for a second dialog', () => {
    const { stand, coordinator } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true });
    coordinator.sync({ ...CLOSED, panel: true });
    coordinator.sync({ ...CLOSED, panel: true, dialogs: 2 });
    expect(stand.pushes).toHaveLength(1);
    expect(coordinator.stack.entries).toEqual(['panel', 'dialog']);
  });

  it('takes the guard off with history.back() when the last thing closes from the UI, and leaves it while something stays open', () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true, dialogs: 1 });
    // The panel closes from the UI while the dialog stays open: the guard stays, and nothing is left under it.
    coordinator.sync({ ...CLOSED, dialogs: 1 });
    expect(stand.backs).toBe(0);
    expect(stand.pushes).toHaveLength(1);
    coordinator.sync(CLOSED);
    expect(stand.backs).toBe(1);
    stand.settle();
    // The landing of its own history.back() closes nothing.
    expect(popped).toEqual([null]);
    expect(coordinator.stack.entries).toEqual([]);
    expect(stand.position()).toBe(stand.page);
    expect(stand.under()).toHaveLength(stand.page + 1);
  });

  it('answers a back the writer pressed with the topmost open thing, and pushes the guard again while something remains open', () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true, dialogs: 1 });
    stand.traverse(-1);
    stand.settle();
    expect(popped).toEqual(['dialog']);
    expect(coordinator.stack.entries).toEqual(['panel']);
    expect(stand.pushes).toHaveLength(2);
    expect(stand.pushes[1]).toMatchObject({ caotangBack: 'guard', index: 2 });
    expect(stand.backs).toBe(0);
    // The last thing closes with no guard left behind.
    stand.traverse(-1);
    stand.settle();
    expect(popped).toEqual(['dialog', 'panel']);
    expect(coordinator.stack.entries).toEqual([]);
    expect(stand.position()).toBe(stand.page);
    expect(stand.under()).toHaveLength(stand.page + 1);
  });

  it('keeps the one guard when a dialog replaces the last panel, and leaves no entry under it', () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true });
    // The panel closes and a dialog opens in the same turn: the guard it stood on is still the guard.
    coordinator.sync({ ...CLOSED, dialogs: 1 });
    expect(stand.backs).toBe(0);
    expect(stand.pushes).toHaveLength(1);
    expect(coordinator.stack.entries).toEqual(['dialog']);
    expect(stand.position()).toBe(stand.page + 1);
    // Closing the dialog takes that guard off, and the landing stands on the studio's own entry with nothing under it.
    coordinator.sync(CLOSED);
    expect(stand.backs).toBe(1);
    stand.settle();
    expect(popped).toEqual([null]);
    expect(stand.position()).toBe(stand.page);
    expect(stand.under()).toHaveLength(stand.page + 1);
  });

  it('waits for the removal to land before it pushes again when something reopens while it is on its way', () => {
    const { stand, coordinator } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true });
    coordinator.sync(CLOSED);
    expect(stand.backs).toBe(1);
    // A push now would stand on the entry the removal is still leaving.
    coordinator.sync({ ...CLOSED, panel: true });
    expect(stand.pushes).toHaveLength(1);
    stand.settle();
    expect(stand.pushes).toHaveLength(2);
    expect(coordinator.stack.entries).toEqual(['panel']);
    expect(stand.position()).toBe(stand.page + 1);
    expect(stand.under()).toHaveLength(stand.page + 2);
  });

  it('steps back one position out of a Forward into a closed guard after two open-and-close cycles, and stays on the studio', () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop, true));
    for (let cycle = 0; cycle < 2; cycle += 1) {
      coordinator.sync({ ...CLOSED, panel: true });
      coordinator.sync(CLOSED);
      stand.settle();
    }
    expect(stand.position()).toBe(stand.page);
    // The second guard's index is 2, and a step back by it would land on the page before the studio.
    stand.traverse(1);
    stand.settle();
    expect(popped).toEqual([null, null, null, null]);
    expect(stand.gos).toEqual([-1]);
    expect(stand.position()).toBe(stand.page);
    expect(coordinator.stack.entries).toEqual([]);
  });

  it('steps back out of a Forward into a closed guard when the studio is the first entry, where a longer step goes nowhere', () => {
    const { stand, coordinator } = coordinatorOn((onPop) => browserHistory(onPop));
    for (let cycle = 0; cycle < 2; cycle += 1) {
      coordinator.sync({ ...CLOSED, panel: true });
      coordinator.sync(CLOSED);
      stand.settle();
    }
    stand.traverse(1);
    stand.settle();
    expect(stand.gos).toEqual([-1]);
    expect(stand.position()).toBe(stand.page);
    // Nothing was swallowed: the landing of the step back was answered, and the history stands on the studio's own entry.
    stand.traverse(1);
    stand.settle();
    expect(stand.position()).toBe(stand.page);
  });

  it('records a thing again when it stays open after a back closed the one above it', () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, dialogs: 2 });
    stand.traverse(-1);
    stand.settle();
    expect(popped).toEqual(['dialog']);
    coordinator.sync({ ...CLOSED, dialogs: 1 });
    expect(coordinator.stack.entries).toEqual(['dialog']);
    // The back left nothing open, so the dialog that stayed takes a guard of its own.
    expect(stand.pushes).toHaveLength(2);
    stand.traverse(-1);
    stand.settle();
    expect(popped).toEqual(['dialog', 'dialog']);
    expect(coordinator.stack.entries).toEqual([]);
  });

  it("reads a guard another coordinator pushed as the page's own entry", () => {
    const { stand, coordinator: mine } = coordinatorOn((onPop) => browserHistory(onPop));
    const theirs = new BackCoordinator(stand.history);
    mine.sync({ ...CLOSED, panel: true });
    theirs.sync({ ...CLOSED, dialogs: 1 });
    const theirGuard = stand.pushes[1];
    expect(mine.popped(theirGuard)).toBe('panel');
    expect(mine.stack.entries).toEqual([]);
  });

  it('takes the guard off the history when the project closes', () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true, dialogs: 1 });
    coordinator.dispose();
    expect(stand.backs).toBe(1);
    expect(coordinator.stack.entries).toEqual([]);
    stand.settle();
    // The landing of the closed project's step back closes nothing.
    expect(popped).toEqual([null]);
    expect(stand.position()).toBe(stand.page);
  });

  it('leaves the history alone when the project closes after another one has pushed a guard of its own', () => {
    const { stand, coordinator: mine } = coordinatorOn((onPop) => browserHistory(onPop));
    mine.sync({ ...CLOSED, panel: true });
    const next = new BackCoordinator(stand.history);
    next.sync({ ...CLOSED, dialogs: 1 });
    mine.dispose();
    expect(stand.backs).toBe(0);
    expect(next.stack.entries).toEqual(['dialog']);
  });

  it('waits for the microtask before it takes the guard off, and keeps it when the page is mounted again by then', async () => {
    const { stand, coordinator } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true });
    // `open` stands for the page being there when the microtask runs: the effect was mounted again.
    const open = true;
    coordinator.closed(() => open);
    // Nothing yet: the unwind waits for the microtask.
    expect(stand.backs).toBe(0);
    // The effect is mounted again before the microtask runs (StrictMode, a hot reload), so the guard stays and the panel is
    // still what a back closes.
    await Promise.resolve();
    expect(stand.backs).toBe(0);
    expect(coordinator.stack.entries).toEqual(['panel']);
    expect(coordinator.popped(null)).toBe('panel');
    // A project that really closed takes its guard off once the microtask runs.
    const next = new BackCoordinator(stand.history);
    next.sync({ ...CLOSED, dialogs: 1 });
    next.closed(() => false);
    expect(stand.backs).toBe(0);
    await Promise.resolve();
    expect(stand.backs).toBe(1);
    expect(next.stack.entries).toEqual([]);
  });

  it('asks the history for one step on the hardware back button, and answers pending while that step is on its way', () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop));
    coordinator.sync({ ...CLOSED, panel: true });
    expect(coordinator.requestPop()).toBe('asked');
    expect(coordinator.requestPop()).toBe('pending');
    expect(stand.backs).toBe(1);
    stand.settle();
    expect(popped).toEqual(['panel']);
    expect(coordinator.stack.entries).toEqual([]);
    // A press after the landing is a new press.
    coordinator.sync({ ...CLOSED, panel: true });
    expect(coordinator.requestPop()).toBe('asked');
  });

  it("reuses the hardware back button's step when the last thing closes before it lands, and stays on the studio", () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop, true));
    coordinator.sync({ ...CLOSED, panel: true });
    expect(coordinator.requestPop()).toBe('asked');
    // The panel closes from the UI while that step is still on its way: the step takes the guard off, and a second step would
    // stand on the page's own entry and then leave the studio.
    coordinator.sync(CLOSED);
    expect(stand.backs).toBe(1);
    expect(coordinator.requestPop()).toBe('pending');
    stand.settle();
    expect(popped).toEqual([null]);
    expect(coordinator.stack.entries).toEqual([]);
    expect(stand.position()).toBe(stand.page);
    expect(stand.under()).toHaveLength(stand.page + 1);
  });

  it("pushes the guard of a thing that reopens while the hardware back button's step is on its way, after that step lands", () => {
    const { stand, coordinator } = coordinatorOn((onPop) => browserHistory(onPop, true));
    coordinator.sync({ ...CLOSED, panel: true });
    expect(coordinator.requestPop()).toBe('asked');
    coordinator.sync(CLOSED);
    // A push now would stand on the entry that step is still leaving.
    coordinator.sync({ ...CLOSED, dialogs: 1 });
    expect(stand.pushes).toHaveLength(1);
    expect(stand.backs).toBe(1);
    stand.settle();
    expect(stand.pushes).toHaveLength(2);
    expect(coordinator.stack.entries).toEqual(['dialog']);
    expect(stand.position()).toBe(stand.page + 1);
  });

  it("asks for no second step when the project closes while the hardware back button's step is on its way", () => {
    const { stand, coordinator, popped } = coordinatorOn((onPop) => browserHistory(onPop, true));
    coordinator.sync({ ...CLOSED, panel: true });
    expect(coordinator.requestPop()).toBe('asked');
    coordinator.dispose();
    expect(stand.backs).toBe(1);
    stand.settle();
    expect(popped).toEqual([null]);
    expect(stand.position()).toBe(stand.page);
  });

  it('tells a history entry the browser refused from a guard, and tries again on the next sync', () => {
    const { stand, coordinator } = coordinatorOn((onPop) => browserHistory(onPop, false, 1));
    coordinator.sync({ ...CLOSED, panel: true });
    expect(stand.pushes).toHaveLength(0);
    expect(stand.position()).toBe(stand.page);
    // Nothing stands behind the open thing, so the hardware back button's caller closes it itself.
    expect(coordinator.requestPop()).toBe('unguarded');
    expect(stand.backs).toBe(0);
    coordinator.sync({ ...CLOSED, panel: true, dialogs: 1 });
    expect(stand.pushes).toHaveLength(1);
    expect(stand.position()).toBe(stand.page + 1);
    expect(coordinator.requestPop()).toBe('asked');
  });
});

interface ProbeProps {
  readonly panelOpen?: boolean;
  readonly dialogOpen?: boolean;
  readonly unsentEdits?: boolean;
  readonly onClosePanel?: () => void;
  readonly onLeave?: () => void;
  readonly onAsk?: () => void;
  readonly onCancelDialog?: () => void;
}

/** The app's own wiring in miniature: the hook beside a native dialog on the modal stack. */
function Probe({
  panelOpen = false,
  dialogOpen = false,
  unsentEdits = false,
  onClosePanel = () => undefined,
  onLeave = () => undefined,
  onAsk = () => undefined,
  onCancelDialog = () => undefined,
}: ProbeProps): ReactNode {
  useBackNavigation({ panelOpen, closePanel: onClosePanel, unsentEdits: () => unsentEdits, leave: onLeave, ask: onAsk });
  return dialogOpen ? (
    <DialogShell title="Delete this scene?" onCancel={onCancelDialog} actions={<button type="button">Delete</button>}>
      Nothing is written until you answer.
    </DialogShell>
  ) : null;
}

/** A dialog that closes when the cancel a back sends reaches it, as most of the app's own dialogs do. */
function ClosingProbe({ onLeave }: { readonly onLeave: () => void }): ReactNode {
  const [open, setOpen] = useState(true);
  useBackNavigation({ panelOpen: false, closePanel: () => undefined, unsentEdits: () => false, leave: onLeave, ask: () => undefined });
  return open ? (
    <DialogShell title="Delete this scene?" onCancel={() => setOpen(false)} actions={<button type="button">Delete</button>}>
      Nothing is written until you answer.
    </DialogShell>
  ) : null;
}

/** The Android bridge's back event, faked on the page: a listener while one is registered, and a way to press the button. */
function injectHost(): { readonly calls: string[]; readonly press: () => Promise<void>; readonly listening: () => number } {
  const listeners: ((data: unknown) => void)[] = [];
  const calls: string[] = [];
  (window as unknown as { Capacitor?: unknown }).Capacitor = {
    nativePromise: async (plugin: string, method: string) => {
      calls.push(`${plugin}.${method}`);
      return {};
    },
    addListener: (plugin: string, event: string, listener: (data: unknown) => void) => {
      if (plugin === 'AppNav' && event === 'back') listeners.push(listener);
      return {
        remove: async () => {
          const at = listeners.indexOf(listener);
          if (at !== -1) listeners.splice(at, 1);
        },
      };
    },
  };
  return {
    calls,
    listening: () => listeners.length,
    press: async () => {
      await act(async () => {
        for (const listener of [...listeners]) listener({});
      });
    },
  };
}

let pushes: unknown[] = [];
let backs = 0;
let gos: number[] = [];

beforeEach(() => {
  vi.restoreAllMocks();
  delete (window as unknown as { Capacitor?: unknown }).Capacitor;
  pushes = [];
  backs = 0;
  gos = [];
  // The real pushState runs too, so `history.state` reads the guard the coordinator pushed, as it does in the app.
  const realPushState = window.history.pushState.bind(window.history);
  vi.spyOn(window.history, 'pushState').mockImplementation((state: unknown, unused: string) => {
    pushes.push(state);
    realPushState(state, unused);
  });
  vi.spyOn(window.history, 'back').mockImplementation(() => {
    backs += 1;
  });
  vi.spyOn(window.history, 'go').mockImplementation((delta?: number) => {
    gos.push(delta ?? 0);
  });
});

const pop = async (state: unknown): Promise<void> => {
  await act(async () => {
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
  });
};

const view = setupView({ id: 'root', stubs: ['dialog'] });

describe('the back navigation hook', () => {
  it('pushes a guard when the narrow panel opens and closes the panel on a back, without calling history.back() again', async () => {
    const onClosePanel = vi.fn();
    await view.render(<Probe onClosePanel={onClosePanel} />);
    expect(pushes).toEqual([]);
    await view.render(<Probe panelOpen onClosePanel={onClosePanel} />);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ caotangBack: 'guard' });
    await pop(null);
    expect(onClosePanel).toHaveBeenCalledTimes(1);
    expect(backs).toBe(0);
  });

  it('closes the panel when it closes from the UI, and the popstate of its own history.back() closes nothing', async () => {
    const onClosePanel = vi.fn();
    await view.render(<Probe panelOpen onClosePanel={onClosePanel} />);
    expect(pushes).toHaveLength(1);
    await view.render(<Probe onClosePanel={onClosePanel} />);
    expect(backs).toBe(1);
    await pop(null);
    expect(onClosePanel).not.toHaveBeenCalled();
  });

  it('pushes a guard when a dialog opens, and a back cancels it the way Escape closes it', async () => {
    const onCancelDialog = vi.fn();
    await view.render(<Probe dialogOpen onCancelDialog={onCancelDialog} />);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ caotangBack: 'guard' });
    await pop(null);
    expect(onCancelDialog).toHaveBeenCalledTimes(1);
    expect(backs).toBe(0);
  });

  it('closes a dialog dismissed by its own button with no history entry left behind', async () => {
    const onCancelDialog = vi.fn();
    await view.render(<Probe dialogOpen onCancelDialog={onCancelDialog} />);
    expect(pushes).toHaveLength(1);
    await view.render(<Probe dialogOpen={false} onCancelDialog={onCancelDialog} />);
    expect(backs).toBe(1);
    await pop(null);
    expect(onCancelDialog).not.toHaveBeenCalled();
  });

  it('pushes one guard inside StrictMode, and a back closes the panel', async () => {
    const onClosePanel = vi.fn();
    await view.render(
      <StrictMode>
        <Probe panelOpen onClosePanel={onClosePanel} />
      </StrictMode>,
    );
    // The React this suite runs does not remount the effect (its cleanup ran once per case, on unmount), so the microtask
    // unwind is pinned by the coordinator's own case above; here the guard is pushed once and a back closes the panel.
    await act(async () => {
      await Promise.resolve();
    });
    expect(pushes).toHaveLength(1);
    expect(backs).toBe(0);
    expect(gos).toEqual([]);
    await pop(null);
    expect(onClosePanel).toHaveBeenCalledTimes(1);
    expect(backs).toBe(0);
  });

  it('pops the guard with history.back() on the hardware back button', async () => {
    const host = injectHost();
    const onClosePanel = vi.fn();
    await view.render(<Probe panelOpen onClosePanel={onClosePanel} />);
    expect(host.listening()).toBe(1);
    expect(pushes).toHaveLength(1);
    await host.press();
    expect(backs).toBe(1);
    await pop(null);
    expect(onClosePanel).toHaveBeenCalledTimes(1);
  });

  it('asks for one step only while the hardware back button\'s step is on its way', async () => {
    const host = injectHost();
    const onClosePanel = vi.fn();
    await view.render(<Probe panelOpen onClosePanel={onClosePanel} />);
    await host.press();
    await host.press();
    expect(backs).toBe(1);
    await pop(null);
    expect(onClosePanel).toHaveBeenCalledTimes(1);
  });

  it('closes the open panel itself on the hardware back button when the browser refuses the history entry', async () => {
    vi.spyOn(window.history, 'pushState').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const host = injectHost();
    const onClosePanel = vi.fn();
    await view.render(<Probe panelOpen onClosePanel={onClosePanel} />);
    expect(pushes).toEqual([]);
    await host.press();
    expect(onClosePanel).toHaveBeenCalledTimes(1);
    expect(backs).toBe(0);
  });

  it('leaves the project on the hardware back button when nothing is open and nothing is unsent', async () => {
    const host = injectHost();
    const onLeave = vi.fn();
    const onAsk = vi.fn();
    await view.render(<Probe onLeave={onLeave} onAsk={onAsk} />);
    await host.press();
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(onAsk).not.toHaveBeenCalled();
    expect(backs).toBe(0);
  });

  it('asks before leaving with unsent edits, and still pops an open panel first', async () => {
    const host = injectHost();
    const onLeave = vi.fn();
    const onAsk = vi.fn();
    const onClosePanel = vi.fn();
    await view.render(<Probe unsentEdits onLeave={onLeave} onAsk={onAsk} onClosePanel={onClosePanel} />);
    await host.press();
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(onLeave).not.toHaveBeenCalled();
    await view.render(<Probe unsentEdits panelOpen onLeave={onLeave} onAsk={onAsk} onClosePanel={onClosePanel} />);
    await host.press();
    expect(backs).toBe(1);
    expect(onAsk).toHaveBeenCalledTimes(1);
  });

  it('takes the guard off the history when the project closes', async () => {
    await view.render(<Probe panelOpen />);
    expect(pushes).toHaveLength(1);
    await view.unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(backs).toBe(1);
  });

  it('asks a dialog again when it does not close on the cancel a back sends, instead of leaving the project with it open', async () => {
    const onCancelDialog = vi.fn();
    await view.render(<Probe dialogOpen onCancelDialog={onCancelDialog} />);
    expect(pushes).toHaveLength(1);
    await pop(null);
    expect(onCancelDialog).toHaveBeenCalledTimes(1);
    // The dialog refused, so it is still open: a guard stands behind it again and the next back asks it again.
    expect(pushes).toHaveLength(2);
    expect(backs).toBe(0);
    await pop(null);
    expect(onCancelDialog).toHaveBeenCalledTimes(2);
    expect(backs).toBe(0);
  });

  it('leaves no entry to step over after a dialog that closes on the cancel a back sends', async () => {
    await view.render(<ClosingProbe onLeave={() => undefined} />);
    expect(pushes).toHaveLength(1);
    await pop(null);
    expect(modalStack.getSnapshot().entries).toHaveLength(0);
    // Every guard pushed after the pop is taken off again when the dialog closes.
    expect(pushes.length - 1).toBe(backs);
  });
});
