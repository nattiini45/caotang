/**
 * Undo groups — [command-bus.md §5](docs/architecture/command-bus.md): one agent turn or one user gesture is one group,
 * and undo executes the group's compensations in reverse order. An `inverse` entry is a command dispatched back through
 * the bus; a `compensable` entry is a restore artifact the apply captured. The store is in memory and per session (A3),
 * so group ids are a counter.
 *
 * Two decisions §5 does not state:
 * 1. **A group is opened by the first command that registers something.** A gesture that registers nothing (`view.*`,
 *    `undo: 'none'`) leaves no group, and an agent turn's group id is decided by its first command and held until
 *    `endTurn`, so one turn cannot land in two groups.
 * 2. **A compensation that fails neither abandons the rest nor discards the group.** Every entry is attempted; the failed
 *    ones are kept in their original order, so a retry undoes exactly what is still undone (docs/decisions.md).
 *
 * `undoFrom(group, callId)` restores to before one step of a turn: the step's first entry (its id is `callId` or starts with
 * `callId:` — a compound's `:idx`, a port's `:port:N`; never `.`, because `p.1` is a prefix of `p.10`) and everything after.
 *
 * While a group is being undone, `targetFor` answers a replay target, so an inverse does not register its own entry (which
 * would make Ctrl+Z toggle) and its log row is stamped with the group being undone.
 */

import { err, ok, type CommandError, type PerOpFailure, type Result } from './result.js';
import type { ActivityReport, ActivityScope } from './activity-log.js';
import type { ApplyContext, Command, CommandName, UndoPayload, UndoScope } from './command.js';

export type UndoGroupKind = 'user-gesture' | 'agent-turn';

/** §5's checkpoint framing: what one click on a group does. */
const GROUP_LABELS: Readonly<Record<UndoGroupKind, string>> = {
  'user-gesture': 'restore to before this action',
  'agent-turn': 'restore to before this turn',
};

interface UndoEntryIdentity {
  readonly commandId: string;
  readonly name: CommandName;
  readonly label: string;
  /** The tool call that registered it, when an agent did: what `undoFrom` selects a step by. */
  readonly callId?: string;
}

/** One compensation inside a group. A union, so `inverse` cannot be read off an entry that has none. */
export type UndoEntry =
  | (UndoEntryIdentity & { readonly kind: 'inverse'; readonly inverse: Command })
  | (UndoEntryIdentity & { readonly kind: 'compensable'; readonly restore: () => void });

/** Whether an entry belongs to the tool call `callId`: its own id, or one that extends it with `:` (see the header). */
export function entryOfCall(entry: UndoEntry, callId: string): boolean {
  return entry.callId !== undefined && (entry.callId === callId || entry.callId.startsWith(`${callId}:`));
}

export interface UndoGroup {
  readonly id: string;
  readonly kind: UndoGroupKind;
  /** the agent turn, when the group is a turn's */
  readonly turnId?: string;
  /** the first command's `createdAt` — display only, like §2's own `createdAt` */
  readonly at: number;
  /** §5's checkpoint framing: what one click on this group does. */
  readonly label: string;
  readonly entries: readonly UndoEntry[];
}

/** Where a dispatch's entry belongs. Computed before apply, materialised by `register`. */
export interface UndoTarget {
  readonly id: string;
  readonly kind: UndoGroupKind;
  readonly turnId?: string;
  /** the dispatch's `createdAt` — display only, like §2's own `createdAt` */
  readonly at: number;
  /** true when this dispatch is an undo replay, so nothing may be registered into it. */
  readonly replay: boolean;
}

export interface UndoOutcome {
  readonly groupId: string;
  /** entries that were compensated, in the order they were compensated (reverse) */
  readonly undone: readonly UndoEntry[];
  /** entries that were not, each with §7's error shape — the group keeps these */
  readonly failures: readonly PerOpFailure[];
}

export type UndoDispatch = (command: Command) => Result<unknown, CommandError>;

export interface UndoStore {
  /** §5's grouping rule, decided per dispatch. Does not create anything. */
  targetFor(command: Command, at: number): UndoTarget;
  /** Appends an entry to the target's group and returns the group id. */
  register(target: UndoTarget, entry: UndoEntry): string;
  group(id: string): UndoGroup | undefined;
  /** Creation order, oldest first. */
  groups(): readonly UndoGroup[];
  /** §6-adjacent: the turn is over, so the next command in it opens a new group. */
  endTurn(turnId: string): void;
  /** §5: compensate every entry in reverse order. */
  undo(id: string): Result<UndoOutcome, CommandError>;
  /**
   * Compensates the entries of the step `callId` (the first entry whose `callId` is that id or starts with `${callId}:`) and every
   * entry registered after it in the group, newest first. The earlier entries stay applied and the group stays. Failed entries stay
   * as in `undo`. An id no entry carries is `not-found`, and nothing changes.
   */
  undoFrom(id: string, callId: string): Result<UndoOutcome, CommandError>;
  /**
   * Drops a group WITHOUT compensating it, for a change the writer did not make and must not lose to Ctrl+Z, such as the
   * one-time move of stored furniture into the manifest (furniture-store.ts). `false` when there is no such group.
   */
  forget(id: string): boolean;
  /** The group currently being undone, or `undefined`. */
  replayingGroupId(): string | undefined;
}

export interface UndoStoreOptions {
  /** How an `inverse` entry gets executed. Without it each inverse entry fails (and stays), never skipped silently. */
  readonly dispatch?: UndoDispatch;
  readonly newGroupId?: (ordinal: number) => string;
}

interface GroupRecord {
  id: string;
  kind: UndoGroupKind;
  turnId?: string;
  at: number;
  entries: UndoEntry[];
}

export function createUndoStore(options: UndoStoreOptions = {}): UndoStore {
  const newGroupId = options.newGroupId ?? ((ordinal: number) => `grp_${ordinal}`);
  const records = new Map<string, GroupRecord>();
  const order: string[] = [];
  /** turnId → the group id that turn's commands share. Held until `endTurn`. */
  const turnGroups = new Map<string, string>();
  const replaying: string[] = [];
  let ordinal = 0;

  function mint(): string {
    ordinal += 1;
    return newGroupId(ordinal);
  }

  function targetFor(command: Command, at: number): UndoTarget {
    const active = replaying[replaying.length - 1];
    if (active !== undefined) {
      const record = records.get(active);
      return {
        id: active,
        kind: record?.kind ?? 'user-gesture',
        turnId: record?.turnId,
        at,
        replay: true,
      };
    }
    // §5: "One agent turn = one undo group". A turn's id is decided by its first
    // command and held, so a second command cannot open a second group for it.
    if (command.issuedBy === 'agent' && command.turnId !== undefined) {
      const existing = turnGroups.get(command.turnId);
      const id = existing ?? mint();
      if (existing === undefined) turnGroups.set(command.turnId, id);
      return { id, kind: 'agent-turn', turnId: command.turnId, at, replay: false };
    }
    // §5: "one user gesture = one undo group" — and §2 says a gesture that
    // registers nothing (a `view.*`) makes no group at all, so the id is minted
    // here and only becomes a group if an entry is registered into it.
    return { id: mint(), kind: 'user-gesture', at, replay: false };
  }

  function register(target: UndoTarget, entry: UndoEntry): string {
    if (target.replay) return target.id;
    let record = records.get(target.id);
    if (record === undefined) {
      record = {
        id: target.id,
        kind: target.kind,
        turnId: target.turnId,
        at: target.at,
        entries: [],
      };
      records.set(target.id, record);
      order.push(target.id);
    }
    record.entries.push(entry);
    return target.id;
  }

  function snapshot(record: GroupRecord): UndoGroup {
    return {
      id: record.id,
      kind: record.kind,
      turnId: record.turnId,
      at: record.at,
      label: GROUP_LABELS[record.kind],
      entries: [...record.entries],
    };
  }

  function compensate(entry: UndoEntry, groupId: string): PerOpFailure | undefined {
    if (entry.kind === 'compensable') {
      entry.restore();
      return undefined;
    }
    if (options.dispatch === undefined) {
      return {
        target: entry.name,
        code: 'internal',
        message: `the undo of "${entry.name}" is an inverse command and no dispatcher is attached to this store, so it was not executed. The group is intact and the other compensations in it were attempted.`,
        correctiveHint:
          'attach a dispatcher with createUndoStore({ dispatch }) that routes the command back through execute() — an inverse is a Command, not a state change this store can make',
      };
    }
    replaying.push(groupId);
    try {
      const result = options.dispatch(entry.inverse);
      if (result.ok) return undefined;
      // A field-less inverse (its forward wrote nothing, so stamped nothing) is refused as changing nothing: a no-op,
      // not a failure of the undo.
      if (result.error.details?.changesNothing === true) return undefined;
      return {
        target: entry.name,
        code: result.error.code,
        message: result.error.message,
        correctiveHint: result.error.correctiveHint,
      };
    } finally {
      replaying.pop();
    }
  }

  function missingGroup(id: string): CommandError {
    return {
      code: 'not-found',
      message: `there is no undo group "${id}" to undo. Nothing was changed.`,
      target: id,
      correctiveHint: 'list the groups with undoStore.groups() and undo one of those ids',
    };
  }

  function undo(id: string): Result<UndoOutcome, CommandError> {
    const record = records.get(id);
    if (record === undefined) return err(missingGroup(id));
    return ok(compensateFrom(record, 0));
  }

  function undoFrom(id: string, callId: string): Result<UndoOutcome, CommandError> {
    const record = records.get(id);
    if (record === undefined) return err(missingGroup(id));
    const from = record.entries.findIndex((entry) => entryOfCall(entry, callId));
    if (from === -1) {
      return err({
        code: 'not-found',
        message: `undo group "${id}" has no step "${callId}", or it was already taken back. Nothing was changed.`,
        target: callId,
        correctiveHint: 'restore a step of a turn that is still on the undo stack, by the call id the turn recorded for it',
      });
    }
    return ok(compensateFrom(record, from));
  }

  /** Compensates `record.entries[from..]` newest first. What fails stays; the group goes only when nothing is left of it. */
  function compensateFrom(record: GroupRecord, from: number): UndoOutcome {
    const id = record.id;
    const kept = record.entries.slice(0, from);
    // A copy, because a successful compensation mutates `record.entries` at the end.
    const ordered = record.entries.slice(from).reverse();
    const undone: UndoEntry[] = [];
    const failures: PerOpFailure[] = [];
    /** Positions in `ordered`, not names: two commands of one turn can share a name. */
    const failedAt: number[] = [];
    ordered.forEach((entry, position) => {
      try {
        const failure = compensate(entry, id);
        if (failure === undefined) undone.push(entry);
        else {
          failures.push(failure);
          failedAt.push(position);
        }
      } catch (thrown) {
        failedAt.push(position);
        failures.push({
          target: entry.name,
          code: 'internal',
          message: `the compensation for "${entry.name}" threw: ${thrown instanceof Error ? thrown.message : String(thrown)}. The rest of the group was still attempted.`,
          correctiveHint:
            'this is a defect in the restore artifact the apply captured; the entry is kept so the undo can be retried',
        });
      }
    });
    // Keep what is still applied: the steps before `from`, and what failed, back in registration order.
    record.entries = [...kept, ...failedAt.map((position) => ordered[position]!).reverse()];
    if (record.entries.length === 0) drop(record);
    return { groupId: id, undone, failures };
  }

  /** Removes a group from the store, and frees its turn so the turn's next command opens a new one. */
  function drop(record: GroupRecord): void {
    records.delete(record.id);
    const at = order.indexOf(record.id);
    if (at !== -1) order.splice(at, 1);
    if (record.turnId !== undefined) turnGroups.delete(record.turnId);
  }

  return {
    targetFor,
    register,
    group: (id) => {
      const record = records.get(id);
      return record === undefined ? undefined : snapshot(record);
    },
    groups: () => order.map((id) => snapshot(records.get(id)!)),
    endTurn: (turnId) => {
      turnGroups.delete(turnId);
    },
    undo,
    undoFrom,
    forget: (id) => {
      const record = records.get(id);
      if (record === undefined) return false;
      drop(record);
      return true;
    },
    replayingGroupId: () => replaying[replaying.length - 1],
  };
}

/**
 * A per-dispatch registration surface (§3's undo-registration step), created fresh per dispatch, handed to the apply and
 * read back by the pipeline. Its window is the apply's: once the pipeline has read the payload it calls `settle`, and a
 * capture after that (an apply that stashed the scope and captured from a timer) cannot join any group and would reach
 * no caller if it threw, so it is handed to `onLateCapture` and dropped.
 */
export interface SettledUndoScope extends UndoScope {
  /** Ends the apply window: later captures go to `onLateCapture` and are dropped, never registered or thrown. */
  settle(): void;
}

/**
 * A scope for one dispatch. **One capture per dispatch, and the second throws** rather than silently overwriting the
 * first (§5 registers one entry per command); a synchronous second capture lands in the pipeline's apply-threw path,
 * which registers the first. The message does not name the command, because the pipeline's refusal already does.
 * A reporter that throws is swallowed — there is no second surface — so a late capture never escapes the bus.
 */
export function createUndoScope(
  kind: ApplyContext['undo']['kind'],
  onLateCapture: (payload: UndoPayload) => void,
): SettledUndoScope {
  let payload: UndoPayload | undefined;
  let settled = false;

  const capture = (next: UndoPayload): void => {
    if (settled) {
      try {
        onLateCapture(next);
      } catch {
        // A reporter that cannot report has no second surface to write to; a late capture must not escape the bus.
      }
      return;
    }
    if (payload !== undefined) {
      throw new Error(
        'a second undo payload was captured, and §5 registers one entry per command. The first capture is kept; the second is refused.',
      );
    }
    payload = next;
  };

  return {
    kind,
    inverse(command) {
      capture({ kind: 'inverse', inverse: command });
    },
    compensate(label, restore) {
      capture({ kind: 'compensable', label, restore });
    },
    captured: () => payload,
    settle: () => {
      settled = true;
    },
  };
}

/** §3's per-dispatch context: the command's identity, and the two surfaces (`undo`, `report`) the pipeline reads back. */
export function applyContext(
  command: Command,
  scope: UndoScope,
  activity: ActivityScope,
): ApplyContext {
  return {
    commandId: command.id,
    name: command.name,
    turnId: command.turnId,
    issuedBy: command.issuedBy,
    ...(command.provenance === undefined ? {} : { provenance: command.provenance }),
    undo: scope,
    report: (report: ActivityReport) => activity.report(report),
  };
}
