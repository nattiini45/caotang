/**
 * The back stack kept in step with what is open and with the browser's history (docs/architecture/mobile.md §6.1). The pure rules
 * are app/back-stack.ts; this file is the part that knows about history: one guard entry while anything is open — a narrow panel,
 * a dialog, an account project — so a back press closes the topmost open thing instead of leaving the project, and the guard is
 * pushed again while something remains open. One entry rather than one per open thing: a thing that closes from the UI can then
 * never leave a dead entry under the things that stay open, and no back press has to step over one.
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

/** The state this file pushes: the guard entry, and which coordinator and which push it belongs to. */
interface GuardState {
  readonly caotangBack: 'guard';
  readonly session: number;
  readonly index: number;
}

/** Every coordinator in the page gets its own number, so a guard another project pushed is never read as this one's. */
let sessions = 0;

/**
 * The back stack with one guard entry behind it.
 *
 * `sync` brings it in step with what is open: the first thing to open pushes the guard, the last thing to close takes it off
 * with `history.back()`, and anything in between leaves it where it is. `popped` answers a `popstate` the browser fired: a back
 * the writer made returns the topmost open thing, for the caller to close without calling `history.back()` again, and pushes the
 * guard again while something remains open; the popstate of this file's own `history.back()` returns `null`, as does a Forward
 * into a guard whose things are already closed, which is stepped back out of.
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
  /** How many popstate events this coordinator caused itself with `history.back()` and `history.go()`. */
  private ownMoves = 0;
  private readonly session = ++sessions;

  constructor(private readonly history: BackHistory) {}

  /** The open things, oldest first: what `back` answers from. */
  get stack(): BackStack {
    return this.stackState;
  }

  /** Brings the stack in step with what is open now. */
  sync(open: BackOpenings): void {
    if (open.panel !== this.panel) {
      this.panel = open.panel;
      if (open.panel) this.record('panel');
      else this.release('panel');
    }
    // A dialog stack of any depth is one `dialog` entry: the back stack holds one entry per open thing, and back closes one dialog
    // at a time (a dialog that remains after a back is recorded again by the next sync).
    const dialog = open.dialogs > 0;
    if (dialog !== this.dialog) {
      this.dialog = dialog;
      if (dialog) this.record('dialog');
      else this.release('dialog');
    }
    if (open.accountProject !== this.account) {
      this.account = open.accountProject;
      if (open.accountProject) this.record('account-project');
      else this.release('account-project');
    }
  }

  /**
   * Handles a `popstate` the browser fired, with its `state`. Returns the thing to close — the topmost open thing, which the
   * writer backed out of — or `null` when there is nothing to close here. The stack is updated first, and the caller closes the
   * thing without `history.back()`, so nothing is popped twice.
   */
  popped(state: unknown): BackEntry | null {
    if (this.ownMoves > 0) {
      this.ownMoves -= 1;
      return null;
    }
    const moved = this.landed(state) - this.guard;
    // A Forward into a guard whose things are closed: nothing opens for it, and the history goes back to where the page stood.
    if (moved > 0) {
      this.ownMoves += 1;
      this.history.go(-moved);
      return null;
    }
    const top = this.stackState.entries.at(-1);
    if (top === undefined || moved === 0) return null;
    this.stackState = closed(this.stackState, top);
    if (top === 'panel') this.panel = false;
    else if (top === 'dialog') this.dialog = false;
    else this.account = false;
    if (this.stackState.entries.length > 0) this.pushGuard();
    else this.guard = 0;
    return top;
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
    this.stackState = EMPTY;
    this.panel = false;
    this.dialog = false;
    this.account = false;
    this.guard = 0;
    this.ownMoves = 0;
    // Only while the history still stands on this project's guard: a project that opened in the same turn has one of its own
    // there, and stepping back would take that one off instead.
    if (guard > 0 && this.landed(this.history.state) === guard) this.history.back();
  }

  /** A thing opened: the stack takes it, and the guard is pushed when nothing was open before it. */
  private record(entry: BackEntry): void {
    this.stackState = opened(this.stackState, entry);
    if (this.guard === 0) this.pushGuard();
  }

  /** A thing closed from the UI: the stack loses it, and the guard goes with `history.back()` when nothing is left open. */
  private release(entry: BackEntry): void {
    this.stackState = closed(this.stackState, entry);
    if (this.stackState.entries.length > 0 || this.guard === 0) return;
    this.ownMoves += 1;
    this.guard = 0;
    this.history.back();
  }

  private pushGuard(): void {
    const index = this.nextIndex++;
    const state: GuardState = { caotangBack: 'guard', session: this.session, index };
    this.history.pushState(state, '');
    this.guard = index;
  }

  /**
   * The index of the history position `state` stands for: this coordinator's guard, or 0 for the page's own entry and for
   * anything it did not push — a guard another coordinator pushed is read as the page's own entry.
   */
  private landed(state: unknown): number {
    if (typeof state !== 'object' || state === null) return 0;
    const value = state as { caotangBack?: unknown; session?: unknown; index?: unknown };
    if (value.caotangBack !== 'guard' || value.session !== this.session || typeof value.index !== 'number') return 0;
    return value.index;
  }
}

/** Re-exported so a caller that only imports the coordinator still has the one question the hardware back asks. */
export { back };
