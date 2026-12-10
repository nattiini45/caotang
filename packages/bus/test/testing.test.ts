/**
 * `@caotang/bus/testing`: the envelope builder, the test bus and the result helpers that the package suites (and every
 * package that dispatches through the bus in its tests) build on.
 */

import { describe, expect, it } from 'vitest';

import { COMMAND_REGISTRY, err, ok, type ApplyContext, type CommandApply, type CommandRegistry, type ExecutionOutcome } from '../src/index.js';
import {
  command,
  createTestBus,
  expectOk,
  expectRefusal,
  fixedClock,
  okValue,
  refusalOf,
} from '../src/testing.js';
import { CHAPTER_ONE, makeSnapshot } from './fixtures.js';

/** A list of lines; `doc.write` appends and captures an inverse `doc.write` that drops them again. */
function linesRegistry(): CommandRegistry {
  return {
    ...COMMAND_REGISTRY,
    'doc.write': {
      descriptor: {
        mutates: 'project',
        agentRisk: 'write-confirm',
        undo: 'inverse',
        validate: (params: unknown) => ok(params as Record<string, unknown>),
      },
      apply: ((state: string[], params: { lines: string[]; drop?: number }, context: ApplyContext) => {
        if (params.drop !== undefined) state.length -= params.drop;
        else state.push(...params.lines);
        context.undo.inverse(command('doc.write', { lines: [], drop: params.drop === undefined ? params.lines.length : 0 }));
        context.report({ affected: [], summary: 'wrote lines' });
        return state.length;
      }) as CommandApply<never, unknown>,
    },
  } as unknown as CommandRegistry;
}

describe('command', () => {
  it('fills the envelope a test does not care about, with an id unique in the file', () => {
    const first = command('view.setSelection', { nodeIds: [] });
    const second = command('view.setSelection', { nodeIds: [] });
    expect(first).toEqual({ id: first.id, name: 'view.setSelection', params: { nodeIds: [] }, issuedBy: 'user', createdAt: 0 });
    expect(first.id).toMatch(/^cmd_T\d{9}$/);
    expect(second.id).not.toBe(first.id);
    expect('turnId' in first).toBe(false);
  });

  it('keeps every field the test pins', () => {
    const pinned = command('codex.upsert', {}, { id: 'cmd_PINNED0001', issuedBy: 'agent', turnId: 't1', callId: 'c1', createdAt: 7, provenance: 'import' });
    expect(pinned).toEqual({ id: 'cmd_PINNED0001', name: 'codex.upsert', params: {}, issuedBy: 'agent', turnId: 't1', callId: 'c1', createdAt: 7, provenance: 'import' });
  });

  it('defaults params to an empty object', () => {
    expect(command('view.setSelection').params).toEqual({});
  });
});

describe('createTestBus', () => {
  it('runs a shipped view command, logs it and records the notification', () => {
    const t = createTestBus(COMMAND_REGISTRY, {}, { read: () => makeSnapshot() });
    const outcome = expectOk(t.send('view.setExpanded', { nodeId: CHAPTER_ONE, expanded: false }));
    expect(t.view.expanded).toEqual({ [CHAPTER_ONE]: false });
    expect(t.bus.view).toBe(t.view);
    expect(t.log.entries().map((entry) => entry.command)).toEqual(['view.setExpanded']);
    expect(t.notified).toEqual([outcome]);
    expect(t.undo.groups()).toEqual([]);
  });

  it('calls the caller’s notify after recording the outcome', () => {
    const seen: ExecutionOutcome[][] = [];
    const t = createTestBus(COMMAND_REGISTRY, {}, { read: () => makeSnapshot(), notify: () => seen.push([...t.notified]) });
    expectOk(t.send('view.setCorkboardScope', { nodeId: null }));
    expect(seen).toEqual([t.notified]);
  });

  it('reads the state itself when the state is a snapshot', () => {
    const snapshot = makeSnapshot();
    const t = createTestBus(COMMAND_REGISTRY, snapshot);
    expect(t.bus.read()).toBe(snapshot);
    expect(t.state).toBe(snapshot);
    expect(t.registry).toBe(COMMAND_REGISTRY);
  });

  it('stamps sent commands with the bus’s createdAt unless the send pins its own', () => {
    const t = createTestBus(linesRegistry(), [] as string[], { read: () => makeSnapshot(), createdAt: 1_000 });
    okValue(t.send('doc.write', { lines: ['a'] }));
    okValue(t.send('doc.write', { lines: ['b'] }, { createdAt: 2_000 }));
    expect(t.undo.groups().map((group) => group.at)).toEqual([1_000, 2_000]);
  });

  it('holds an agent to the bus’s flow facts, and lets one send carry its own', () => {
    const t = createTestBus(linesRegistry(), [] as string[], { read: () => makeSnapshot() });
    const agent = { issuedBy: 'agent', turnId: 't1' } as const;
    expectRefusal(t.send('doc.write', { lines: ['a'] }, agent), 'permission-denied');
    okValue(t.send('doc.write', { lines: ['a'] }, { ...agent, permission: { confirmed: true } }));
    expect(t.state).toEqual(['a']);
    expect(t.bus.permission).toBeUndefined();

    const confirmed = createTestBus(linesRegistry(), [] as string[], { read: () => makeSnapshot(), permission: { confirmed: true } });
    okValue(confirmed.send('doc.write', { lines: ['b'] }, agent));
    expect(confirmed.execute(command('doc.write', { lines: ['c'] }, agent), {}).ok).toBe(false);
    expect(confirmed.state).toEqual(['b']);
  });

  it('dispatches an inverse back through the same bus, so undoLast takes the change back', () => {
    const t = createTestBus(linesRegistry(), [] as string[], { read: () => makeSnapshot() });
    okValue(t.send('doc.write', { lines: ['a', 'b'] }));
    okValue(t.send('doc.write', { lines: ['c'] }));
    expect(t.undoLast().failures).toEqual([]);
    expect(t.state).toEqual(['a', 'b']);
    expect(t.undoLast().failures).toEqual([]);
    expect(t.state).toEqual([]);
    expect(() => t.undoLast()).toThrow('nothing to undo');
  });

  it('builds the undo store with no dispatcher when asked, so an inverse entry fails and stays', () => {
    const t = createTestBus(linesRegistry(), [] as string[], { read: () => makeSnapshot(), dispatchInverses: false, newGroupId: (n) => `g${n}` });
    okValue(t.send('doc.write', { lines: ['a'] }));
    expect(t.undo.groups().map((group) => group.id)).toEqual(['g1']);
    expect(t.undoLast().failures).toHaveLength(1);
    expect(t.state).toEqual(['a']);
  });

  it('dispatches through executeAsync for sendAsync and executeAsync', async () => {
    const t = createTestBus(linesRegistry(), [] as string[], { read: () => makeSnapshot() });
    okValue(await t.sendAsync('doc.write', { lines: ['a'] }));
    okValue(await t.executeAsync(command('doc.write', { lines: ['b'] })));
    expect(t.state).toEqual(['a', 'b']);
    expect(t.log.entries()).toHaveLength(2);
  });
});

describe('the result helpers', () => {
  const refused = err({ code: 'not-found' as const, message: 'no node n_X' });

  it('okValue and expectOk return the value of a success, and name a refusal they were handed', () => {
    expect(okValue(ok(3))).toBe(3);
    expect(() => okValue(refused)).toThrow('refused: not-found: no node n_X');
    expect(() => expectOk(refused)).toThrow('refused: not-found: no node n_X');
  });

  it('refusalOf returns the error of a refusal, and throws for a success', () => {
    expect(refusalOf(refused)).toEqual({ code: 'not-found', message: 'no node n_X' });
    expect(() => refusalOf(ok(1))).toThrow('expected a refusal');
  });

  it('expectRefusal checks the code when one is given', () => {
    expect(expectRefusal(refused).code).toBe('not-found');
    expect(expectRefusal(refused, 'not-found').message).toBe('no node n_X');
    expect(() => expectRefusal(refused, 'invalid-params')).toThrow('expected a invalid-params refusal, got not-found: no node n_X');
    expect(() => expectRefusal(ok(1), 'not-found')).toThrow('expected a refusal');
  });

  it('fixedClock always answers its time', () => {
    const clock = fixedClock(1_760_000_000_000);
    expect(clock.now()).toBe(1_760_000_000_000);
    expect(clock.now()).toBe(1_760_000_000_000);
  });
});
