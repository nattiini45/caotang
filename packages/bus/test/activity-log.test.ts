/**
 * §8's report surface and the missing-report refusal — the pipeline half (the store half is
 * packages/store/test/activity-log.test.ts). Each refusal test runs beside the same dispatch succeeding with a report.
 * The refusal runs after §5's registration, so it names the undo group and the effect stays recoverable.
 */

import { describe, expect, it } from 'vitest';
import {
  COMMAND_REGISTRY,
  createActivityLog,
  execute,
  ok,
  type ApplyContext,
  type Command,
  type CommandApply,
  type CommandDescriptor,
  type CommandRegistry,
  type ActivityEntry,
} from '@caotang/bus';
import { command, type CommandOptions, createTestBus, expectRefusal } from '../src/testing.js';

import { makeSnapshot, THE_LANDING } from './fixtures.js';

const TICK = 1_760_000_000_000;

/** A bus with no inverse dispatcher, inside an approved plan (§4's flow facts). */
const harness = () =>
  createTestBus(COMMAND_REGISTRY, { name: 'project state, never handed to a view command' }, {
    read: () => makeSnapshot({}),
    permission: { approvedPlan: true },
    dispatchInverses: false,
  });

type FakeApply = (state: unknown, params: Record<string, unknown>, context: ApplyContext) => unknown;

function entryFor(descriptor: Partial<CommandDescriptor>, apply: FakeApply) {
  return {
    descriptor: {
      mutates: 'project' as const,
      agentRisk: 'write-confirm' as const,
      undo: 'none' as const,
      validate: (params: unknown) => ok(params as Record<string, unknown>),
      ...descriptor,
    },
    apply: apply as CommandApply<never, unknown>,
  };
}

/** An apply that reports, the way all sixteen shipped ones do. */
function reporting(
  descriptor: Partial<CommandDescriptor>,
  apply: FakeApply,
): { descriptor: CommandDescriptor; apply: CommandApply<never, unknown> } {
  return entryFor(descriptor, (state, params, context) => {
    const result = apply(state, params, context);
    context.report({ affected: [], summary: `the apply for ${context.name}` });
    return result;
  });
}

/** `entryFor` bare — the entry for an apply that reports **itself**. */
const selfReporting = entryFor;
/** The same, minus the report. §8's refusal subject and nothing else. */
const silent = entryFor;

function registryWith(entry: { descriptor: CommandDescriptor; apply: CommandApply<never, unknown> }): CommandRegistry {
  return { ...COMMAND_REGISTRY, 'doc.write': entry } as CommandRegistry;
}

const cmd = ({ name, params, ...options }: CommandOptions & Pick<Command, 'name' | 'params'>): Command =>
  command(name, params, { createdAt: TICK, ...options });

const wrote = (_s: unknown, p: Record<string, unknown>) => ({ written: p.body });
const captured = (_s: unknown, p: Record<string, unknown>, context: ApplyContext) => {
  context.undo.compensate('restore the previous body', () => undefined);
  return { written: p.body };
};

describe('§8 — a dispatch whose apply reported nothing', () => {
  it('is refused as internal, and the refusal says the report is what was missing', () => {
    const { bus, log } = harness();
    const registry = registryWith(silent({ undo: 'compensable' }, captured));

    const result = execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry);

    const error = expectRefusal(result);
    // The effect exists and the bus reports a defect in the apply, which is what `internal` is for.
    expect(error.code).toBe('internal');
    expect(error.message).toContain('doc.write');
    expect(error.message).toContain('did not report');
    expect(error.message).toContain('activity log');
    expect(error.correctiveHint).toContain('context.report');
    // The effect exists, so the command gets its row, with no affected list and a digest that says so.
    expect(log.length).toBe(1);
    expect(log.entries()[0]?.affected).toEqual([]);
    expect(log.entries()[0]?.summary).toContain('did not report');
  });

  it('names the undo group, because the refusal runs after registration', () => {
    const { bus } = harness();
    const registry = registryWith(silent({ undo: 'compensable' }, captured));

    const result = execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry);

    const error = expectRefusal(result);
    expect(error.details?.undoGroupId).toMatch(/^grp_/);
    expect(error.message).toContain('registered for undo');
  });

  it('says plainly that there was no group to name, rather than implying one', () => {
    // A post-apply refusal with nothing to name says so in its own message.
    const { bus, log } = harness();
    const registry = registryWith(silent({}, wrote));

    const result = execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry);

    const error = expectRefusal(result);
    expect(error.details?.undoGroupId).toBeUndefined();
    expect(error.message).toContain('Nothing was registered for undo');
    // The row is written, and it names no group, because there is none.
    expect(log.entries()[0]?.undoGroupId).toBeUndefined();
  });

  it('the same apply, reporting, succeeds — so the refusal is about the report and nothing else', () => {
    // The control for the refusal tests above.
    const { bus, log } = harness();
    const registry = registryWith(reporting({ undo: 'compensable' }, captured));

    const result = execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry);

    expect(result.ok).toBe(true);
    expect(log.length).toBe(1);
    expect(log.entries()[0]?.summary).toBe('the apply for doc.write');
  });
});

describe('§8 — one report per dispatch', () => {
  it('refuses a second report, and the refusal is the apply-threw path with the group intact', () => {
    // `undo.ts`'s scope keeps a single payload, so a second `compensate()` would overwrite the first.
    const { bus, log } = harness();
    const registry = registryWith(
      selfReporting({ undo: 'compensable' }, (_s, _p, context) => {
        context.undo.compensate('restore the previous body', () => undefined);
        context.report({ affected: [], summary: 'the first report' });
        context.report({ affected: [], summary: 'the second, illegal report' });
        return null;
      }),
    );

    const result = execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry);

    const error = expectRefusal(result, 'internal');
    expect(error.message).toContain('twice');
    expect(error.details?.undoGroupId).toMatch(/^grp_/);
    // One row, carrying the group the refusal names: the compensation was captured before the second report threw.
    expect(log.length).toBe(1);
    expect(log.entries()[0]?.undoGroupId).toBe(error.details?.undoGroupId);
    expect(log.entries()[0]?.summary).toBe('the first report');
  });

  it('keeps the report’s summaryRef in the activity row (#951)', () => {
    const ref = { id: 'test.summary', message: 'count {count}', values: { count: 3 } };
    const { bus, log } = harness();
    const registry = registryWith(
      selfReporting({ undo: 'none' }, (_s, _p, context) => {
        context.report({ affected: [], summary: 'count 3', summaryRef: ref });
        return null;
      }),
    );

    const result = execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry);

    expect(result.ok).toBe(true);
    expect(log.entries()[0]?.summaryRef).toBe(ref);
  });

  it('copies the affected list, so an apply that keeps editing it cannot rewrite the row', () => {
    // `createActivityScope.report()` copies the array; nothing else in the suite pins that copy.
    const { bus, log } = harness();
    const shared: { nodeId: string; title: string }[] = [];
    const registry = registryWith(
      selfReporting({ undo: 'none' }, (_s, _p, context) => {
        context.report({ affected: shared, summary: 'reported with an empty list' });
        shared.push({ nodeId: 'n_late', title: 'Added after the report' });
        return null;
      }),
    );

    const result = execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry);

    expect(result.ok).toBe(true);
    expect(log.entries()[0]?.affected).toEqual([]);
    // §3's second consumer reads the same array, so the notification is checked too.
    expect(result.ok ? result.value.affected : 'dispatch failed').toEqual([]);
  });
});

describe('§3 and §8 — one declaration, two consumers', () => {
  it('the notification carries the apply’s affected nodes, and it is the row’s array', () => {
    // §3: subscribers get "command id + affected node ids" and re-render from the store.
    const affected = [{ nodeId: THE_LANDING, title: 'The Landing' }];
    const { bus, log, notified } = harness();
    const registry = registryWith(
      selfReporting({}, (_s, _p, context) => {
        context.report({ affected, summary: 'wrote the body of "The Landing"' });
        return null;
      }),
    );
    const command = cmd({ name: 'doc.write', params: { body: 'x' } });

    execute(command, bus, registry);

    const row = log.entries()[0]!;
    expect(row.affected).toEqual(affected);
    const outcome = notified[0]!;
    // §3's "command id + affected node ids" — both halves, and the ids are the row's array rather than a re-derivation.
    expect(outcome.commandId).toBe(command.id);
    expect(outcome.affected).toBe(row.affected);
  });

  it('a postcondition failure still writes the row, so a failed command is auditable', () => {
    // The log is the audit (§1), and a command whose postcondition failed is the one a reader most needs to find.
    const { bus, log } = harness();
    const registry = registryWith(
      reporting(
        {
          postconditions: [{ describe: 'the body is longer', assert: () => false }],
        },
        wrote,
      ),
    );

    const result = execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry);

    expectRefusal(result, 'postcondition');
    expect(log.length).toBe(1);
    expect(log.entries()[0]?.summary).toBe('the apply for doc.write');
  });
});

describe('§8 — the log itself', () => {
  it('carries a copy per call, so a subscriber cannot rewrite history', () => {
    const log = createActivityLog();
    log.append({ at: TICK, command: 'doc.write', issuedBy: 'user', source: 'native', affected: [], summary: 'one' });
    // `entries()` is typed `readonly`, so the cast is the only way to attempt the mutation.
    const first = log.entries() as ActivityEntry[];
    first.push({ at: TICK, command: 'binder.rename', issuedBy: 'user', source: 'native', affected: [], summary: 'two' });
    expect(log.length).toBe(1);
    expect(log.entries()[0]?.summary).toBe('one');
  });

  it('entriesForGroup returns one group’s rows in append order, and no other group’s', () => {
    // §5's checkpoint row needs the turn's commands in order, and nothing from the next turn.
    const { bus, log } = harness();
    // `compensable` and a capturing apply, because §5 makes one agent turn one undo group.
    const registry = registryWith(reporting({ undo: 'compensable' }, captured));
    const first = execute(
      cmd({ name: 'doc.write', params: { body: 'a' }, issuedBy: 'agent', turnId: 'turn_1' }),
      bus,
      registry,
    );
    if (!first.ok) throw new Error('expected the first dispatch to succeed');
    execute(
      cmd({ name: 'doc.write', params: { body: 'b' }, issuedBy: 'agent', turnId: 'turn_1' }),
      bus,
      registry,
    );
    execute(
      cmd({ name: 'doc.write', params: { body: 'c' }, issuedBy: 'agent', turnId: 'turn_2' }),
      bus,
      registry,
    );

    const group = first.value.undoGroupId!;
    expect(log.entriesForGroup(group).map((entry) => entry.summary)).toEqual([
      'the apply for doc.write',
      'the apply for doc.write',
    ]);
    expect(log.length).toBe(3);
  });
});

describe('the caller names the source, and a refusal that left an effect is logged', () => {
  it('stamps the source the caller names, and native when it names none', () => {
    const { bus, log } = harness();
    const registry = registryWith(reporting({ undo: 'compensable' }, captured));

    expect(execute(cmd({ name: 'doc.write', params: { body: 'x' } }), bus, registry, 'mcp').ok).toBe(true);
    expect(execute(cmd({ name: 'doc.write', params: { body: 'y' } }), bus, registry).ok).toBe(true);

    expect(log.entries().map((entry) => entry.source)).toEqual(['mcp', 'native']);
  });

  it('names the command on a registration refusal, so the refusal can be traced to its dispatch', () => {
    // A registration refusal names no group, because none was registered — but the command it refused is always named.
    const { bus } = harness();
    const registry = registryWith(silent({ undo: 'compensable' }, () => undefined));
    const command = cmd({ name: 'doc.write', params: { body: 'x' } });

    const result = execute(command, bus, registry);

    const error = expectRefusal(result);
    expect(error.details?.commandId).toBe(command.id);
    expect(error.details?.undoGroupId).toBeUndefined();
  });
});
