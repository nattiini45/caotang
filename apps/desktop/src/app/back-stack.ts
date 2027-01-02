/**
 * What the hardware back button and the back gesture pop (docs/architecture/mobile.md §6.1): the things the page keeps a history
 * entry for, newest last, and the answer a back press gets from them. Pure: the coordinator (app/back-coordinator.ts) keeps the
 * entries in step with what is open and with the browser's history; this file only says what is open and what back does.
 */

/** One thing the page keeps a history entry for: an open narrow panel, a dialog, or an account project. */
export type BackEntry = 'panel' | 'dialog' | 'account-project';

/** The open things, oldest first: the top of the stack is what a back press pops. */
export interface BackStack {
  readonly entries: readonly BackEntry[];
}

export const EMPTY: BackStack = { entries: [] };

/**
 * Pushes one entry. Pushing the thing already on top changes nothing: the stack has an entry per open thing, not per notice that
 * it opened (a narrow panel that changes from the drawer to the Inspector is the same thing).
 */
export function opened(stack: BackStack, entry: BackEntry): BackStack {
  if (stack.entries.at(-1) === entry) return stack;
  return { entries: [...stack.entries, entry] };
}

/** Removes the topmost entry of that kind: the thing that closed. Closing something that is not open changes nothing. */
export function closed(stack: BackStack, entry: BackEntry): BackStack {
  const at = stack.entries.lastIndexOf(entry);
  if (at === -1) return stack;
  return { entries: stack.entries.filter((_, index) => index !== at) };
}

export type BackAnswer =
  /** Something is open: pop its entry and close it. */
  | { readonly kind: 'pop'; readonly entry: BackEntry; readonly stack: BackStack }
  /** Nothing is open and there are unsent edits: ask before leaving the project. */
  | { readonly kind: 'ask' }
  /** Nothing is open and nothing is unsent, inside a project: leave for Home. */
  | { readonly kind: 'leave' }
  /** Nothing is open at Home: the platform closes the app. */
  | { readonly kind: 'close' };

/**
 * What a back press does: pops the top entry while something is open; with nothing open, asks before leaving a project with
 * unsent edits, leaves the project when nothing is unsent, and lets the platform close the app at Home.
 */
export function back(stack: BackStack, state: { readonly unsentEdits: boolean; readonly atHome: boolean }): BackAnswer {
  const entry = stack.entries.at(-1);
  if (entry !== undefined) return { kind: 'pop', entry, stack: closed(stack, entry) };
  if (state.unsentEdits) return { kind: 'ask' };
  if (state.atHome) return { kind: 'close' };
  return { kind: 'leave' };
}
