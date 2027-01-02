/**
 * The back button and the back gesture for the open project (docs/architecture/mobile.md §6.1). The hardware back button (and the
 * Android back gesture, which the host reports as the same event) and the browser's own Back go through one stack: a narrow panel,
 * a dialog and an account project are the things a back press closes before it leaves the project, and a browser tab gets the same
 * behaviour as the app. The stack's rules are app/back-stack.ts and the history bookkeeping is app/back-coordinator.ts; this hook
 * is the wiring to the workspace, the modal stack and the host.
 *
 * Nothing here runs without a project: `Workspace` is mounted only while a project is open, so at Home the browser's and the
 * platform's own back stay as they are.
 */

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { back, EMPTY, type BackEntry } from '../../app/back-stack.js';
import { BackCoordinator } from '../../app/back-coordinator.js';
import { onHardwareBack, platformBack } from '../../mobile/host.js';
import { topModal } from '../modal.js';
import { modalStack } from '../modal-stack.js';

export interface BackNavigation {
  /** A narrow panel is open over the page (the binder drawer, the Inspector sheet, the agent sheet or Classic's agent drawer). */
  readonly panelOpen: boolean;
  /** Closes that panel through the shell's own setters. */
  readonly closePanel: () => void;
  /** Whether there are edits not yet saved: the `beforeunload` condition (Workspace). */
  readonly unsentEdits: () => boolean;
  /** The app's own "leave the project" handler. */
  readonly leave: () => void;
  /** Shows the question asked before leaving with unsent edits; the workspace owns the dialog. */
  readonly ask: () => void;
}

type Latest = BackNavigation;

/** Closes the thing a back press popped, the way the page closes it itself. */
function dismiss(entry: BackEntry, latest: Latest): void {
  if (entry === 'panel') latest.closePanel();
  else if (entry === 'dialog') {
    // The way Escape closes a dialog: the cancel event DialogShell's own handler answers.
    topModal()?.dispatchEvent(new Event('cancel', { cancelable: true }));
  } else {
    // An account project is opened in the account document (mobile.md §5), which #1196 builds: until there is an account
    // document to step back to, the pop leaves through the platform the way it would with nothing open.
    void platformBack();
  }
}

/** Tells the coordinator what the page has open at this moment, not what the last render said. */
function syncNow(coordinator: BackCoordinator | null, latest: Latest): void {
  coordinator?.sync({ panel: latest.panelOpen, dialogs: modalStack.getSnapshot().entries.length, accountProject: false });
}

export function useBackNavigation({ panelOpen, closePanel, unsentEdits, leave, ask }: BackNavigation): void {
  const coordinator = useRef<BackCoordinator | null>(null);
  if (coordinator.current === null) coordinator.current = new BackCoordinator(window.history);
  // The listeners outlive a render; they read the latest callbacks from here (`use-store-rebase.ts`'s pattern).
  const latest = useRef({ panelOpen, closePanel, unsentEdits, leave, ask });
  useLayoutEffect(() => {
    latest.current = { panelOpen, closePanel, unsentEdits, leave, ask };
  });
  const dialogs = useSyncExternalStore(modalStack.subscribe, () => modalStack.getSnapshot().entries.length);

  // The guard entry while anything is open, and the last thing to close from the UI takes it off again.
  useEffect(() => {
    coordinator.current?.sync({ panel: panelOpen, dialogs, accountProject: false });
  }, [panelOpen, dialogs]);

  // The browser's Back (and the hardware back's history.back()): close what is open, without calling history.back() again, so a
  // browser tab closes a panel or a dialog instead of leaving the page.
  useEffect(() => {
    const onPop = (event: PopStateEvent): void => {
      const instance = coordinator.current;
      const entry = instance?.popped(event.state) ?? null;
      if (entry === null) return;
      dismiss(entry, latest.current);
      // The pop took the entry off before the thing was asked to close, and a thing may refuse: a dialog whose cancel steps to
      // a list instead of closing, an export that is compiling, a notice that must not be dismissed. Tell the coordinator what
      // is open now, so a guard stands behind a thing that is still open and the next back asks it again instead of leaving
      // the project with it on screen; a thing that closed takes the guard off through the sync that follows its closing.
      syncNow(instance, latest.current);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // The hardware back button, while a project is open: pop the top thing through history, or ask, leave or let the platform close
  // the app with nothing open.
  useEffect(
    () =>
      onHardwareBack(() => {
        const instance = coordinator.current;
        const answer = back(instance?.stack ?? EMPTY, { unsentEdits: latest.current.unsentEdits(), atHome: false });
        switch (answer.kind) {
          case 'pop': {
            const asked = instance?.requestPop() ?? 'unguarded';
            // No guard stands in the history (the browser refused the entry): close the thing the way a popstate would.
            if (asked === 'unguarded') {
              dismiss(answer.entry, latest.current);
              syncNow(instance, latest.current);
            }
            break;
          }
          case 'ask':
            latest.current.ask();
            break;
          case 'leave':
            latest.current.leave();
            break;
          case 'close':
            void platformBack();
            break;
        }
      }),
    [],
  );

  // Leaving the project (the workspace unmounts): the guard it pushed comes off the history. React unmounts and remounts an
  // effect once in development (StrictMode) and on a hot reload, and the project is still open then, so the unwind waits for the
  // microtask and is skipped when the effect is mounted again (app/back-coordinator.ts `closed`).
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      coordinator.current?.closed(() => alive.current);
    };
  }, []);
}
