/**
 * What every store-side apply shares — [command-bus.md §5 and §8](../../../docs/architecture/command-bus.md).
 *
 * The bus never depends on the store and owns no project state (§1), so a project apply lives next to the state it
 * mutates and the store hands the bus a registry. These are the pieces each family of applies needs to do that: the
 * clock seam, the minted inverse (always issued as a user gesture, because §5's undo is a click and §4's gate never
 * refuses a user), the restore table for what an inverse's params cannot carry, §8's row helpers, and the attachment of
 * applies to the bus's own descriptors.
 */

import { CROCKFORD_ALPHABET, newId } from '@caotang/ids';
import type {
  ApplyContext,
  Command,
  CommandApply,
  CommandName,
  CommandParams,
  CommandRegistration,
  CommandRegistry,
} from '@caotang/bus';

import { nodeById, type ProjectState } from './state.js';
import type { TreeNode } from './manifest.js';

/** A project command's apply: the bus types its state `unknown`, and the store narrows it to its own. */
export type ProjectApply<P> = CommandApply<P, ProjectState>;

/**
 * The clock seam, for §2's `createdAt` and the stamps a write leaves. A parameter rather than `Date.now()` in each
 * apply, so a test controls it and an undo's log row does not carry the timestamp of the command it undoes.
 */
export interface CommandClock {
  now(): number;
}

/** The clock seam under the name the feature applies use. */
export type ApplyClock = CommandClock;

export const systemCommandClock: CommandClock = { now: () => Date.now() };

/** Applies keyed by the command they serve, each typed by that command's params. */
export type ApplyMap = { readonly [K in CommandName]?: ProjectApply<CommandParams[K]> };

/**
 * The one cast the store's applies need: `command.ts` types a project command's state `unknown` because the bus does not
 * own it, and this is the definition site that narrows it. The caller's own `BusContext<ProjectState>` is what typechecks
 * at `execute()`.
 */
export function narrow<P>(apply: ProjectApply<P>): CommandApply<P, unknown> {
  return apply as CommandApply<P, unknown>;
}

/** Gives each named entry of the bus's registry its apply, keeping the bus's own descriptor. */
export function attachApplies(registry: CommandRegistry, applies: ApplyMap): void {
  const entries = registry as Record<CommandName, CommandRegistration<unknown, unknown>>;
  for (const [name, apply] of Object.entries(applies) as [CommandName, ProjectApply<unknown> | undefined][]) {
    if (apply !== undefined) entries[name] = { descriptor: entries[name].descriptor, apply: narrow(apply) };
  }
}

/**
 * The inverse command, minted. `turnId` and `callId` are left out on purpose: §6's dedupe cache is per turn, and an
 * inverse replayed long after its turn must not answer to that turn's call ids. `issuedBy: 'user'` because §5's undo is
 * the user's click, and copying an agent's `issuedBy` would make the reversal of a `never`-class command un-approvable.
 */
export function inverseCommand<P>(name: CommandName, params: P, clock: CommandClock): Command<P> {
  return { id: newId('cmd'), name, params, issuedBy: 'user', createdAt: clock.now() };
}

/**
 * What an inverse command must put back that its parameters cannot carry: a node's `updatedAt`, a record's timestamps.
 * An absent value is a real value here (a legacy node has no stamp), so the fields are optional rather than the entry.
 */
export interface RestoredStamps {
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly finding?: { readonly updatedAt: string; readonly touchedAt: string | undefined; readonly note: string | undefined };
}

/**
 * The restore table. A forward apply records, under the id of the inverse it mints, the stamps that inverse must restore,
 * and the inverse's own apply reads them back by its `commandId`. A forward command's id is new, so it never finds an
 * entry and takes the clock. A table rather than params, because the bus closes the inverse's param lists
 * (`DECLARED_PARAMS`) and an undo scope holds one payload. In memory and bounded, like the undo store it serves.
 */
export interface RestoreTable {
  remember(inverseId: string, stamps: RestoredStamps): void;
  recall(inverseId: string): RestoredStamps | undefined;
}

/** The table's capacity: one entry per undoable command, oldest evicted first. */
const RESTORE_CAPACITY = 2048;

export function createRestoreTable(): RestoreTable {
  const entries = new Map<string, RestoredStamps>();
  return {
    remember(inverseId, stamps) {
      entries.set(inverseId, stamps);
      while (entries.size > RESTORE_CAPACITY) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    recall(inverseId) {
      const found = entries.get(inverseId);
      entries.delete(inverseId);
      return found;
    },
  };
}

/** An inverse command, minted with its restore values remembered under its own id. */
export function inverseWith<P>(
  name: CommandName,
  params: P,
  clock: CommandClock,
  restore: RestoreTable,
  stamps: RestoredStamps,
): Command<P> {
  const command = inverseCommand(name, params, clock);
  restore.remember(command.id, stamps);
  return command;
}

/**
 * Stamps a node's `updatedAt` for a change to what it holds (binder-filters §2.1, item 1). Structure ops (`binder.move`)
 * do not call it, so "what I was working on" does not light up every scene an agent moved.
 */
export function stampContent(node: TreeNode, clock: CommandClock): void {
  node.updatedAt = new Date(clock.now()).toISOString();
}

/**
 * The stamp a dispatch leaves on the node: the one its inverse was minted to restore, when this apply is an inverse, and
 * the clock otherwise. An inverse restores its stamp even when it changed nothing, because its forward stamped; a forward
 * that wrote nothing leaves the stamp alone, so `wrote` says what the dispatch did.
 */
export function stampFor(node: TreeNode, commandId: string, clock: CommandClock, restore: RestoreTable, wrote: boolean): void {
  const recalled = restore.recall(commandId);
  if (recalled !== undefined) {
    node.updatedAt = recalled.updatedAt;
    return;
  }
  if (wrote) stampContent(node, clock);
}

/**
 * The summary a write reports. The Undo button and the activity log both show it, so a write an agent made is named in the
 * writer's words (`agentWords`), and a write the writer made keeps the bus's own (`ownWords`) (agent-harness §8, L9).
 */
export function agentWriteSummary(context: ApplyContext, agentWords: string, ownWords: string): string {
  return context.issuedBy === 'agent' ? agentWords : ownWords;
}

/** The node an apply addresses; validate refused a missing one, so reaching here without it is a loud defect. */
export function requireNode(state: ProjectState, id: string): TreeNode {
  const node = nodeById(state, id);
  if (!node) throw new Error(`no node "${id}"`);
  return node;
}

/** §8's `affected` rule — a human title, never a bare id; the id only when nothing resolves it. */
export function nodeTitle(state: ProjectState, id: string): string {
  return nodeById(state, id)?.title ?? id;
}

/**
 * §8's `affected` list, resolved against the tree as it is at the point of knowledge. An id that does not resolve shows
 * as itself, loudly: `test/activity-log.test.ts` asserts that no shipped command produces one.
 */
export function affectedOf(state: ProjectState, ids: readonly string[]): { nodeId: string; title: string }[] {
  return ids.map((id) => ({ nodeId: id, title: nodeTitle(state, id) }));
}

/** "1 keyword" / "3 keywords" — §8's digests count the things that changed. */
export function countOf(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** A random id (`<prefix>_` and ten Crockford characters), unused in `taken`. Only drawn when the caller gave none. */
export function mintPrefixedId(prefix: string, taken: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const bytes = new Uint8Array(10);
    globalThis.crypto.getRandomValues(bytes);
    let body = '';
    for (const byte of bytes) body += CROCKFORD_ALPHABET[byte & 31] ?? '0';
    const id = `${prefix}_${body}`;
    if (!taken.has(id)) return id;
  }
  throw new Error(`could not draw an unused ${prefix}_ id in 16 attempts`);
}
