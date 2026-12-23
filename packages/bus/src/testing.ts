/**
 * `@caotang/bus/testing` — the bus a test builds, so no suite has to wire it by hand.
 *
 * `createTestBus` is the context every hand-built harness assembled: an undo store whose inverse entries dispatch back
 * through the same bus, a fresh activity log and idempotency cache, a view state, and a `notify` that records what it was
 * told. The `expect*` helpers narrow a result or throw a plain `Error` that says what came back, so this file never
 * imports a test runner. No production module imports it.
 */

import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  executeAsync,
  type ActivityLog,
  type BusContext,
  type Command,
  type CommandError,
  type CommandName,
  type CommandProvenance,
  type CommandRegistry,
  type ExecutionOutcome,
  type PermissionContext,
  type Result,
  type UndoOutcome,
  type UndoStore,
  type UndoStoreOptions,
  type ValidationSnapshot,
  type ViewState,
} from './index.js';

/** The envelope fields a test may pin; every one it leaves out gets a neutral default. */
export interface CommandOptions {
  /** Defaults to a fresh `cmd_T…` id, unique within the test file. */
  readonly id?: string;
  readonly issuedBy?: 'user' | 'agent';
  readonly turnId?: string;
  readonly callId?: string;
  /** Defaults to `0`, or to the test bus's own `createdAt` when sent through one. */
  readonly createdAt?: number;
  readonly provenance?: CommandProvenance;
}

let ordinal = 0;

/** A command envelope: `issuedBy: 'user'`, `createdAt: 0` and a fresh id unless `options` says otherwise. */
export function command(name: CommandName, params: Record<string, unknown> = {}, options: CommandOptions = {}): Command {
  ordinal += 1;
  return {
    id: options.id ?? `cmd_T${String(ordinal).padStart(9, '0')}`,
    name,
    params,
    issuedBy: options.issuedBy ?? 'user',
    ...(options.turnId === undefined ? {} : { turnId: options.turnId }),
    ...(options.callId === undefined ? {} : { callId: options.callId }),
    createdAt: options.createdAt ?? 0,
    ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
  };
}

/** A clock that always answers `t`, for a registry whose applies stamp times. */
export const fixedClock = (t: number): { now(): number } => ({ now: () => t });

export interface TestBusOptions {
  /** The validation read. Defaults to the state itself, which a `ProjectState` is (store bus-snapshot.test.ts). */
  readonly read?: () => ValidationSnapshot;
  readonly view?: ViewState;
  /** §4's flow facts for every dispatch; a single send can pass its own instead. */
  readonly permission?: PermissionContext;
  /** Called after the outcome is recorded in `notified`. */
  readonly notify?: (outcome: ExecutionOutcome) => void;
  /** The `createdAt` of every command `send` builds, unless the send pins its own. Defaults to `0`. */
  readonly createdAt?: number;
  readonly newGroupId?: UndoStoreOptions['newGroupId'];
  /**
   * Whether the undo store can dispatch an `inverse` entry (through this bus and registry). Defaults to `true`; `false`
   * builds the store with no dispatcher, so such an entry is refused, as command-bus §5 requires.
   */
  readonly dispatchInverses?: boolean;
}

export interface SendOptions extends CommandOptions {
  /** Replaces the bus's own flow facts for this one dispatch. */
  readonly permission?: PermissionContext;
}

export interface TestBus<S> {
  readonly state: S;
  readonly bus: BusContext<S>;
  readonly registry: CommandRegistry;
  readonly undo: UndoStore;
  readonly log: ActivityLog;
  readonly view: ViewState;
  /** Every outcome the bus notified, oldest first. */
  readonly notified: ExecutionOutcome[];
  /** Dispatches a ready envelope through `execute()`. */
  execute(command: Command, permission?: PermissionContext): Result<ExecutionOutcome, CommandError>;
  /** Dispatches a ready envelope through `executeAsync()`. */
  executeAsync(command: Command, permission?: PermissionContext): Promise<Result<ExecutionOutcome, CommandError>>;
  /** Builds the envelope with {@link command} and dispatches it through `execute()`. */
  send(name: CommandName, params: Record<string, unknown>, options?: SendOptions): Result<ExecutionOutcome, CommandError>;
  sendAsync(name: CommandName, params: Record<string, unknown>, options?: SendOptions): Promise<Result<ExecutionOutcome, CommandError>>;
  /** Undoes the newest group. Throws when there is none or the undo is refused; failed entries are in the outcome. */
  undoLast(): UndoOutcome;
}

/** A bus whose state is a validation snapshot reads that state. */
export function createTestBus<S extends ValidationSnapshot>(registry: CommandRegistry, state: S, options?: TestBusOptions): TestBus<S>;
/** Any other state needs its own `read`. */
export function createTestBus<S>(registry: CommandRegistry, state: S, options: TestBusOptions & { readonly read: () => ValidationSnapshot }): TestBus<S>;
export function createTestBus<S>(registry: CommandRegistry, state: S, options: TestBusOptions = {}): TestBus<S> {
  const view = options.view ?? createViewState();
  const log = createActivityLog();
  const notified: ExecutionOutcome[] = [];
  // The dispatcher only reads `bus` at undo time, long after it is initialised below: the same shape an app has.
  const undo = createUndoStore({
    ...(options.dispatchInverses === false ? {} : { dispatch: (inverse: Command) => execute(inverse, bus, registry) }),
    ...(options.newGroupId === undefined ? {} : { newGroupId: options.newGroupId }),
  });
  const bus: BusContext<S> = {
    state,
    view,
    read: options.read ?? (() => state as ValidationSnapshot),
    ...(options.permission === undefined ? {} : { permission: options.permission }),
    undo,
    log,
    idempotency: createIdempotencyCache(),
    notify: (outcome) => {
      notified.push(outcome);
      options.notify?.(outcome);
    },
  };
  const over = (permission: PermissionContext | undefined): BusContext<S> => (permission === undefined ? bus : { ...bus, permission });
  const build = (name: CommandName, params: Record<string, unknown>, o: SendOptions): Command =>
    command(name, params, { ...o, createdAt: o.createdAt ?? options.createdAt ?? 0 });
  return {
    state,
    bus,
    registry,
    undo,
    log,
    view,
    notified,
    execute: (envelope, permission) => execute(envelope, over(permission), registry),
    executeAsync: (envelope, permission) => executeAsync(envelope, over(permission), registry),
    send: (name, params, o = {}) => execute(build(name, params, o), over(o.permission), registry),
    sendAsync: (name, params, o = {}) => executeAsync(build(name, params, o), over(o.permission), registry),
    undoLast: () => {
      const last = undo.groups().at(-1);
      if (last === undefined) throw new Error('nothing to undo');
      const result = undo.undo(last.id);
      if (!result.ok) throw new Error(`undo refused: ${result.error.message}`);
      return result.value;
    },
  };
}

/** The value of a success (of any member of a union of results); throws, naming the refusal, otherwise. */
export function okValue<R extends Result<unknown, CommandError>>(result: R): Extract<R, { ok: true }>['value'] {
  if (!result.ok) throw new Error(`refused: ${result.error.code}: ${result.error.message}`);
  return result.value;
}

/** {@link okValue} for a dispatch. */
export const expectOk: (result: Result<ExecutionOutcome, CommandError>) => ExecutionOutcome = okValue;

/** The error of a refusal; throws when the result is a success. */
export function refusalOf(result: Result<unknown, CommandError>): CommandError {
  if (result.ok) throw new Error('expected a refusal');
  return result.error;
}

/** {@link refusalOf}, and the refusal's code must be `code` when one is given. */
export function expectRefusal(result: Result<unknown, CommandError>, code?: CommandError['code']): CommandError {
  const error = refusalOf(result);
  if (code !== undefined && error.code !== code) throw new Error(`expected a ${code} refusal, got ${error.code}: ${error.message}`);
  return error;
}
