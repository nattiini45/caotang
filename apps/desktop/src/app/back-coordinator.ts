/**
 * The back stack kept in step with what is open and with the browser's history (docs/architecture/mobile.md §6.1). The pure rules
 * are app/back-stack.ts; this file is the part that knows about history: one guard entry while anything is open — a narrow panel,
 * a dialog, an account project — so a back press closes the topmost open thing instead of leaving the project, and the guard is
 * pushed again while something remains open. One entry rather than one per open thing: a thing that closes from the UI can then
 * never leave a dead entry under the things that stay open, and no back press has to step over one.
 *
 * Two rules keep the history in step with the browser's own timing. `pushState` is immediate and `back` and `go` land later, so
 * nothing is pushed while a traversal this coordinator asked for is still on its way: a push would change what that traversal
 * lands on. And a guard's index says which guard an entry is, never how far the history stands from the page's own entry, so a
 * step back is always one position.
 * The hook that wires it to the workspace is components/shell/use-back-navigation.ts.
 */

import { back, closed, EMPTY, opened, type BackEntry, type BackStack } from './back-stack.js';

/** The browser's history, as this file uses it: `window.history` in the app and a stand-in in the unit tests. */
export interface BackHistory {
  pushState(data: unknown, unused: string): void;
  back(): void;
  go(delta: number): void;
  /** The state of the position the history stands on now. */
  readonly state: unknown;
}

/** The things the page keeps a history entry for, as the workspace and the modal stack report them now. */
export interface BackOpenings {
  /** A narrow panel or the agent drawer is open over the page, in the narrow layout. */
  readonly panel: boolean;
  /** How many dialogs sit on the modal stack; any number of them is one dialog entry at a time. */
  readonly dialogs: number;
  /** An account project is open in the account document (mobile.md §5; #1196 builds it). */
  readonly accountProject: boolean;
}

/** The state this file pushes: the guard entry, and which page load and which coordinator it belongs to. */
interface GuardState {
  readonly caotangBack: 'guard';
  readonly document: string;
  readonly session: number;
  readonly index: number;
}

/**
 * One token per page load, so a guard an earlier load left in the history is never read as this document's own: its session
 * number starts again at 1 after a reload, and its index says nothing about how many entries stand under it.
 */
const DOCUMENT = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Every coordinator in the page gets its own number, so a guard another coordinator pushed is never read as this one's. */
let sessions = 0;

/** What the hardware back button's request for the history came to. */
export type PopRequest = 'asked' | 'pending' | 'unguarded';

/**
 * The back stack with one guard entry behind it.
 *
 * `sync` brings it in step with what is open: the whole stack first, then the history — the first thing to open pushes the
 * guard, the last thing to close takes it off with `history.back()`, and anything in between leaves it where it is. `popped`
 * answers a `popstate` the browser fired: a back the writer made returns the topmost open thing, for the caller to close
 * without calling `history.back()` again, and pushes the guard again while something remains open; the popstate of this
 * file's own `history.back()` or `history.go()` returns `null` and brings the history in step again, as does a Forward into a
 * guard whose things are closed, which is stepped back out of.
 */
export class BackCoordinator {
  private stackState: BackStack = EMPTY;
  /** What the page has open now, as far as this coordinator has been told. */
  private panel = false;
  private dialog = false;
  private account = false;
  /** The guard's index while one is live; 0 while the history stands on the page's own entry. */
  private guard = 0;
  /** The index the next guard is pushed with. */
  private nextIndex = 1;
  /** How many traversals this coordinator asked for with `history.back()` and `history.go()` that have not landed yet. */
  private ownMoves = 0;
  /** Whether the hardware back button has asked the history to go back and its popstate has not arrived. */
  private hardwarePending = false;
  private readonly session = ++sessions;

  constructor(private readonly history: BackHistory) {}

  /** The open things, oldest first: what `back` answers from. */
  get stack(): BackStack {
    return this.stackState;
  }

  /** Whether a traversal this coordinator asked for is still on its way. */
  get busy(): boolean {
    return this.ownMoves > 0;
  }

  /** Brings the stack, and then the history, in step with what is open now. */
  sync(open: BackOpenings): void {
    // The whole stack first: a dialog that replaces the last panel must not be read as a panel that closed and a dialog that
    // opened, which would take the guard off and push another one over the entry the removal is still on its way from.
    let stack = this.stackState;
    if (open.panel !== this.panel) {
      this.panel = open.panel;
      stack = open.panel ? opened(stack, 'panel') : closed(stack, 'panel');
    }
    // A dialog stack of any depth is one `dialog` entry: the back stack holds one entry per open thing, and back closes one dialog
    // at a time (a dialog that remains after a back is recorded again by the next sync).
    const dialog = open.dialogs > 0;
    if (dialog !== this.dialog) {
      this.dialog = dialog;
      stack = dialog ? opened(stack, 'dialog') : closed(stack, 'dialog');
    }
    if (open.accountProject !== this.account) {
      this.account = open.accountProject;
      stack = open.accountProject ? opened(stack, 'account-project') : closed(stack, 'account-project');
    }
    this.stackState = stack;
    this.reconcile();
  }

  /**
   * Handles a `popstate` the browser fired, with its `state`. Returns the thing to close — the topmost open thing, which the
   * writer backed out of — or `null` when there is nothing to close here. The stack is updated first, and the caller closes the
   * thing without `history.back()`, so nothing is popped twice.
   */
  popped(state: unknown): BackEntry | null {
    this.hardwarePending = false;
    if (this.ownMoves > 0) {
      // One of this coordinator's own traversals landed: nothing closes for it, and the history is brought in step again — a
      // thing that reopened while the removal was on its way gets its guard now.
      this.ownMoves -= 1;
      this.reconcile();
      return null;
    }
    const landed = this.landed(state);
    // Nothing moved: the page's own entry while no guard is live, or a Forward back onto the guard that is live.
    if (landed === this.guard) return null;
    if (landed > 0 && this.guard === 0) {
      // A Forward into a guard whose things are closed: nothing opens for it, and the history goes back one position, onto
      // the page's own entry. The guard's index says which guard it is, not how far the history has to step: after two
      // open-and-close cycles the second guard's index is 2, and stepping back by it would leave the page.
      this.ownMoves += 1;
      this.history.go(-1);
      return null;
    }
    const top = this.stackState.entries.at(-1);
    if (top === undefined) return null;
    this.stackState = closed(this.stackState, top);
    if (top === 'panel') this.panel = false;
    else if (top === 'dialog') this.dialog = false;
    else this.account = false;
    // The traversal took the guard's entry: the page stands on its own entry now, and something still open gets a new guard.
    this.guard = 0;
    this.reconcile();
    return top;
  }

  /**
   * The hardware back button with something open: asks the history to go back one position, so the landing closes the topmost
   * open thing. Answers `pending` while a traversal is on its way — one press is one press, and a second one would ask for a
   * second step against one guard — and `unguarded` when no guard stands in the history (a push the browser refused), so the
   * caller closes the thing itself.
   */
  requestPop(): PopRequest {
    if (this.ownMoves > 0) return 'pending';
    if (this.guard === 0) return 'unguarded';
    if (this.hardwarePending) return 'pending';
    this.hardwarePending = true;
    this.history.back();
    return 'asked';
  }

  /**
   * The project closed: the guard it pushed comes off the history once the microtask this queues runs, and not at all when
   * `stillOpen` then says the page is there again. React unmounts and remounts an effect once in development (StrictMode)
   * and on a hot reload while the project is still open, and the guard must survive that.
   */
  closed(stillOpen: () => boolean): void {
    queueMicrotask(() => {
      if (!stillOpen()) this.dispose();
    });
  }

  /** The project closed: the guard it pushed comes off the history, so the next project starts at the page's own entry. */
  dispose(): void {
    const guard = this.guard;
    const pending = this.hardwarePending;
    this.stackState = EMPTY;
    this.panel = false;
    this.dialog = false;
    this.account = false;
    this.guard = 0;
    this.ownMoves = 0;
    this.hardwarePending = false;
    // Only while the history still stands on this project's guard: a project that opened in the same turn has one of its own
    // there, and stepping back would take that one off instead. And not while the hardware back button's step is still on its
    // way from that guard: it takes the guard off, and a second step would leave the page.
    if (guard > 0 && !pending && this.landed(this.history.state) === guard) this.history.back();
  }

  /**
   * The history in step with the stack: a guard behind anything open, none behind nothing. Nothing is pushed while a traversal
   * this coordinator asked for is on its way — the landing calls this again — because a push would change what it lands on.
   */
  private reconcile(): void {
    if (this.ownMoves > 0) return;
    if (this.stackState.entries.length > 0) {
      if (this.guard === 0) this.pushGuard();
      return;
    }
    if (this.guard === 0) return;
    this.guard = 0;
    this.ownMoves += 1;
    // The hardware back button's step is still on its way from the guard to the page's own entry: that step is the removal, so
    // it becomes this coordinator's own move instead of a second request. Two steps would stand on the page's own entry and
    // then leave the studio.
    if (this.hardwarePending) {
      this.hardwarePending = false;
      return;
    }
    this.history.back();
  }

  /** A guard behind the open things, unless the browser refuses the entry; a later sync tries again. */
  private pushGuard(): void {
    const state: GuardState = { caotangBack: 'guard', document: DOCUMENT, session: this.session, index: this.nextIndex++ };
    try {
      this.history.pushState(state, '');
      this.guard = state.index;
    } catch {
      // A history the browser will not write to (too many entries in a row, a document it does not own): nothing stands behind
      // the open thing, so the hardware back button closes it directly and a browser's Back leaves the page.
    }
  }

  /**
   * The index of the history position `state` stands for: this coordinator's guard, or 0 for the page's own entry and for
   * anything it did not push — a guard another coordinator or another page load pushed is read as the page's own entry.
   */
  private landed(state: unknown): number {
    if (typeof state !== 'object' || state === null) return 0;
    const value = state as { caotangBack?: unknown; document?: unknown; session?: unknown; index?: unknown };
    if (value.caotangBack !== 'guard' || value.document !== DOCUMENT || value.session !== this.session || typeof value.index !== 'number') return 0;
    return value.index;
  }
}

/** Re-exported so a caller that only imports the coordinator still has the one question the hardware back asks. */
export { back };
