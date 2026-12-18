/**
 * §6's `callId` dedupe — [command-bus.md](docs/architecture/command-bus.md): replays of the same `callId` within a turn
 * return the cached result without re-execution, and the cache is cleared at turn end.
 *
 * - **The key is the turn.** A `callId` with no turn is not a key: there is no turn end to clear it, and an immortal entry
 *   under a reused id is a write the caller could never perform again.
 * - **Only a dispatch that reached `apply` is stored**, success or post-apply failure: its effect is committed, so a re-run
 *   would apply it twice. A refusal before the apply is never cached, because nothing ran and the gate's answer depends on
 *   context — caching it would make a confirmed write permanently unconfirmable.
 * - **A `callId` reused for a different command is refused, not merged**, naming both calls: returning the first result
 *   would silently swallow the second write.
 * - **The fingerprint is order-insensitive for object keys** (a model's JSON round trip does not promise key order) and
 *   order-sensitive for arrays, which are data.
 */

import type { Command } from './command.js';
import { canMove, type MachineTable } from '@caotang/machine';
import type { ExecutionOutcome } from './pipeline.js';
import { err, type CommandError, type Result } from './result.js';

/** One `callId` inside one turn: what it was, and what it answered. */
interface CacheEntry {
  /** `name` + canonical params, so a reused id is caught rather than merged. */
  readonly fingerprint: string;
  readonly result: Result<ExecutionOutcome, CommandError>;
}

type CallState = { readonly kind: 'unseen' } | { readonly kind: 'in-flight' } | { readonly kind: 'recorded' };
type CallEvent = { readonly type: 'apply' | 'settle' | 'end-turn' };

export const callIdTable: MachineTable<CallState, CallEvent> = {
  id: 'bus.call-id', initial: 'unseen', final: [],
  on: {
    unseen: { apply: ['in-flight', 'recorded'] },
    'in-flight': { settle: ['recorded'], 'end-turn': ['unseen'] },
    recorded: { 'end-turn': ['unseen'] },
  },
};

type CallEntry =
  | ({ readonly kind: 'recorded' } & CacheEntry)
  | { readonly kind: 'in-flight'; readonly fingerprint: string; readonly result: Promise<Result<ExecutionOutcome, CommandError>> };

export interface IdempotencyCache {
  /**
   * The earlier answer for this turn-scoped `callId`, or `undefined` when the id
   * is new, absent or has no turn to be scoped to.
   *
   * A non-`undefined` return is the *whole* result, including a post-apply
   * failure: `execute()` hands it back as-is, so a replay of a committed command
   * reports the same refusal instead of applying the effect twice.
   */
  lookup(command: Command): Result<ExecutionOutcome, CommandError> | undefined;
  lookupAsync(command: Command): Result<ExecutionOutcome, CommandError> | Promise<Result<ExecutionOutcome, CommandError>> | undefined;
  runAsync(command: Command, apply: () => Promise<Result<ExecutionOutcome, CommandError>>): Promise<Result<ExecutionOutcome, CommandError>>;
  /**
   * Record a dispatch that reached `apply`. A command without both a `turnId` and
   * a `callId` records nothing — the one place that decision is made.
   */
  record(command: Command, result: Result<ExecutionOutcome, CommandError>): void;
  /** §6: *"cleared at turn end."* */
  endTurn(turnId: string): void;
  /** How many ids are cached — per turn, or across every live turn. For tests and UI. */
  size(turnId?: string): number;
}

/** The turn the id lives in, plus the id — or `undefined` when §6 does not apply. */
function keyOf(command: Command): { turnId: string; callId: string } | undefined {
  if (command.turnId === undefined || command.callId === undefined) return undefined;
  return { turnId: command.turnId, callId: command.callId };
}

/**
 * The command's identity as a value: keys sorted at every depth, and an `undefined`-valued key the same as an absent one.
 */
function fingerprintOf(command: Command): string {
  try {
    const params = JSON.stringify(command.params, (_key, value: unknown) =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : value,
    );
    return command.name + (params ?? 'undefined');
  } catch {
    // A BigInt or a cycle: `record` runs after the apply, so a throw here would strand an applied effect. Such a command
    // gets a fingerprint nothing else equals, so a replay of it is refused as a mismatch, never merged.
    unserialisableCount += 1;
    return `${command.name}#unserialisable-${unserialisableCount}`;
  }
}

/** Distinguishes the fingerprints of commands whose params have no JSON form. */
let unserialisableCount = 0;

/**
 * The cache: one map per turn, so `endTurn` is a delete. Unbounded within a turn on purpose — §6 names no cap, and the
 * retained values are references the dispatch already held.
 */
export function createIdempotencyCache(): IdempotencyCache {
  const byTurn = new Map<string, Map<string, CallEntry>>();

  function turnOf(turnId: string): Map<string, CallEntry> {
    let turn = byTurn.get(turnId);
    if (turn === undefined) {
      turn = new Map();
      byTurn.set(turnId, turn);
    }
    return turn;
  }

  function lookupAsync(command: Command) {
    const key = keyOf(command);
    if (key === undefined) return undefined;
    const entry = byTurn.get(key.turnId)?.get(key.callId);
    if (entry === undefined) return undefined;
    if (entry.fingerprint !== fingerprintOf(command)) return err(mismatch(command, entry.fingerprint));
    return entry.result;
  }

  return {
    lookup(command) {
      const replay = lookupAsync(command);
      if (replay instanceof Promise) return err({
        code: 'internal',
        message: 'This callId is still applying. Await executeAsync() to receive its result; nothing was applied again.',
        target: command.name,
        correctiveHint: 'await executeAsync() for this callId instead of retrying it synchronously',
      });
      return replay;
    },

    lookupAsync,

    runAsync(command, apply) {
      const replay = lookupAsync(command);
      if (replay !== undefined) return Promise.resolve(replay);
      const key = keyOf(command);
      if (key === undefined) return apply();
      const activeTurn = turnOf(key.turnId);
      const fingerprint = fingerprintOf(command);
      let resolve!: (answer: Result<ExecutionOutcome, CommandError>) => void;
      const result = new Promise<Result<ExecutionOutcome, CommandError>>((accept) => { resolve = accept; });
      const entry: CallEntry = { kind: 'in-flight', fingerprint, result };
      activeTurn.set(key.callId, entry);
      const settle = (answer: Result<ExecutionOutcome, CommandError>): void => {
        if (byTurn.get(key.turnId) === activeTurn && activeTurn.get(key.callId) === entry && canMove(callIdTable, entry.kind, 'settle')) {
          activeTurn.set(key.callId, { kind: 'recorded', fingerprint, result: answer });
        }
        resolve(answer);
      };
      const fail = (): void => settle(err({
        code: 'internal',
        message: `The asynchronous dispatch for "${command.name}" failed after admission. Its effect may already be applied, so this callId will not run again.`,
        target: command.name,
        correctiveHint: 'inspect the project and activity history before making a new call; do not retry this effect blindly',
        details: { commandId: command.id },
      }));
      try {
        void apply().then(settle, fail);
      } catch {
        fail();
      }
      return result;
    },

    record(command, result) {
      const key = keyOf(command);
      if (key === undefined) return;
      turnOf(key.turnId).set(key.callId, { kind: 'recorded', fingerprint: fingerprintOf(command), result });
    },

    endTurn(turnId) {
      byTurn.delete(turnId);
    },

    size(turnId) {
      if (turnId !== undefined) return byTurn.get(turnId)?.size ?? 0;
      let total = 0;
      for (const turn of byTurn.values()) total += turn.size;
      return total;
    },
  };
}

/** The mismatch refusal: `internal`, because two commands under one id is the harness's defect. It names both commands. */
function mismatch(command: Command, first: string): CommandError {
  const second = fingerprintOf(command);
  return {
    code: 'internal',
    message:
      'callId "' + command.callId + '" in turn "' + command.turnId + '" was already used by a different command, so "' +
      command.name + '" was not applied and nothing was written. That id answered for ' + first + ' and now claims ' + second + '.',
    target: command.name,
    correctiveHint:
      'give the second call its own callId — one id names one command; reusing an id would either apply a write twice or silently drop this one',
  };
}
