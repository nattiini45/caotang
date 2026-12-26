/**
 * The two hook descriptors and the structural reader behind them (hooks.md §5, §6): what `hook.save` accepts and refuses. Both commands
 * are `never` for an agent; that is held against the gate in permission.test.ts and, through the store's registry, in the store's
 * exit-gate test.
 */

import { describe, expect, it } from 'vitest';

import { COMMAND_REGISTRY, HOOKS_MAX, HOOK_EVENTS, HOOK_EVENTS_RUN, HOOK_TEXT_MAX, isHookCheckId, isHookId, readHook } from '../src/index.js';
import { makeSnapshot } from './fixtures.js';

const ID = 'h_7K2QX9M4A1';

const DRAFT = {
  name: 'Statuses',
  event: 'tool.before',
  handler: { kind: 'check', check: { kind: 'status', allowed: ['draft', 'revised'] } },
  enabled: true,
};

describe('hook ids and check ids', () => {
  it('reads h_ and ten Crockford characters, and nothing else', () => {
    expect(isHookId(ID)).toBe(true);
    for (const bad of ['m_7K2QX9M4A1', 'h_7K2QX9M4A', 'h_7K2QX9M4AI', 'h_7k2qx9m4a1', '', undefined, 12]) expect(isHookId(bad), String(bad)).toBe(false);
  });

  it('reads a dotted lower-case check id', () => {
    expect(isHookCheckId('pov.coverage')).toBe(true);
    expect(isHookCheckId('timeline.order-drift')).toBe(true);
    for (const bad of ['POV', 'pov coverage', 'pov/coverage', '', 'x'.repeat(61)]) expect(isHookCheckId(bad), bad).toBe(false);
  });
});

describe('readHook', () => {
  it('requires an id only when the load asks for one', () => {
    expect(readHook(DRAFT, false)).toMatchObject({ ok: true });
    expect(readHook(DRAFT, true)).toMatchObject({ ok: false, error: { target: 'hook.id' } });
    expect(readHook({ ...DRAFT, id: ID }, true)).toMatchObject({ ok: true, value: { id: ID } });
    expect(readHook({ ...DRAFT, id: 'nope' }, false)).toMatchObject({ ok: false, error: { target: 'hook.id' } });
  });

  it('defaults enabled to on, and keeps onBlock and failClosed only when given', () => {
    const { enabled: _enabled, ...bare } = DRAFT;
    expect(readHook(bare, false)).toEqual({ ok: true, value: { ...bare, enabled: true } });
    expect(readHook({ ...DRAFT, onBlock: 'block', failClosed: true }, false)).toMatchObject({ ok: true, value: { onBlock: 'block', failClosed: true } });
    expect(readHook({ ...DRAFT, onBlock: 'stop' }, false)).toMatchObject({ ok: false });
  });

  it('keeps a hall origin as hall:<id>@<version>, and refuses a tag that is not one', () => {
    expect(readHook({ ...DRAFT, origin: 'hall:study@1' }, false)).toEqual({ ok: true, value: { ...DRAFT, enabled: true, origin: 'hall:study@1' } });
    // A hall id this build does not know is kept as written, like an unknown hall.id (halls.md §4.1).
    expect(readHook({ ...DRAFT, origin: 'hall:attic@12' }, false)).toMatchObject({ ok: true, value: { origin: 'hall:attic@12' } });
    for (const bad of ['study@1', 'hall:Study@1', 'hall:study@0', 'hall:study', 'hall:study@1.5', 7, 'HALL:study@1', 'hall:study@1@2']) {
      expect(readHook({ ...DRAFT, origin: bad }, false), String(bad)).toMatchObject({ ok: false, error: { target: 'hook.origin' } });
    }
  });

  it('declares and runs every lifecycle event of the spec', () => {
    expect(HOOK_EVENTS).toEqual(['tool.before', 'tool.after', 'export.before', 'export.after', 'project.save', 'turn.submit', 'turn.end', 'provider.before']);
    expect(HOOK_EVENTS_RUN).toEqual(HOOK_EVENTS);
  });

  it('reads a deny check with its reason, and refuses a missing, blank or overlong reason and an unknown key', () => {
    const deny = (check: Record<string, unknown>) => readHook({ ...DRAFT, handler: { kind: 'check', check } }, false);
    expect(deny({ kind: 'deny', reason: 'Tutor mode: write it yourself.' })).toMatchObject({ ok: true, value: { handler: { kind: 'check', check: { kind: 'deny', reason: 'Tutor mode: write it yourself.' } } } });
    expect(deny({ kind: 'deny', reason: 'x'.repeat(HOOK_TEXT_MAX) })).toMatchObject({ ok: true });
    expect(deny({ kind: 'deny' })).toMatchObject({ ok: false, error: { target: 'check.reason' } });
    expect(deny({ kind: 'deny', reason: '  ' })).toMatchObject({ ok: false, error: { target: 'check.reason' } });
    expect(deny({ kind: 'deny', reason: 'x'.repeat(HOOK_TEXT_MAX + 1) })).toMatchObject({ ok: false, error: { target: 'check.reason' } });
    expect(deny({ kind: 'deny', reason: 'No.', tools: ['doc.write'] })).toMatchObject({ ok: false });
  });

  it('refuses a handler that is not a check, and says a project file holds only checks', () => {
    const result = readHook({ ...DRAFT, handler: { kind: 'mcp', serverKey: 's', toolName: 't' } }, false);
    expect(result).toMatchObject({ ok: false, error: { target: 'hook.handler.kind' } });
    if (!result.ok) expect(result.error.correctiveHint).toContain('only "check"');
  });
});

describe('hook.save and hook.delete validate', () => {
  const save = COMMAND_REGISTRY['hook.save'].descriptor;
  const del = COMMAND_REGISTRY['hook.delete'].descriptor;

  it('are never-class, undoable by inverse, and change the project', () => {
    for (const d of [save, del]) expect([d.agentRisk, d.undo, d.mutates]).toEqual(['never', 'inverse', 'project']);
  });

  it('save refuses the 21st hook, unless it replaces one the project holds', () => {
    const held = Array.from({ length: HOOKS_MAX }, (_, i) => ({ id: `h_${String(i).padStart(10, '0')}` }));
    const snapshot = makeSnapshot({ hooks: held });
    expect(save.validate({ hook: DRAFT }, snapshot)).toMatchObject({ ok: false, error: { code: 'limit-exceeded' } });
    expect(save.validate({ hook: { ...DRAFT, id: held[0]?.id } }, snapshot)).toMatchObject({ ok: true });
  });

  it('delete names an id the project holds, and refuses a malformed one and a missing one', () => {
    const snapshot = makeSnapshot({ hooks: [{ id: ID }] });
    expect(del.validate({ hookId: ID }, snapshot)).toMatchObject({ ok: true, value: { hookId: ID } });
    expect(del.validate({ hookId: 'h_ABCDEFGHJK' }, snapshot)).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect(del.validate({ hookId: 'nope' }, snapshot)).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
    expect(del.validate({ hookId: ID, extra: 1 }, snapshot)).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
  });
});
