/**
 * The three extension descriptors (extensions.md §4): what each accepts and refuses. All three are `never` for an agent, `mutates:
 * 'none'` and `undo: 'none'` exactly as `mcp.invoke` is, because an extension lives in app scope and the host injects the applies.
 */

import { describe, expect, it } from 'vitest';

import { COMMAND_REGISTRY } from '../src/index.js';
import { makeSnapshot } from './fixtures.js';

const validate = (name: 'extension.install' | 'extension.setEnabled' | 'extension.remove', params: unknown) =>
  COMMAND_REGISTRY[name].descriptor.validate(params, makeSnapshot());

describe('every extension command is user-only and touches no project state', () => {
  it('is agentRisk never, mutates none, undo none, and its apply is asynchronous', () => {
    for (const name of ['extension.install', 'extension.setEnabled', 'extension.remove'] as const) {
      expect(COMMAND_REGISTRY[name].descriptor.agentRisk, name).toBe('never');
      expect(COMMAND_REGISTRY[name].descriptor.mutates, name).toBe('none');
      expect(COMMAND_REGISTRY[name].descriptor.undo, name).toBe('none');
      expect(COMMAND_REGISTRY[name].descriptor.asyncApply, name).toBe(true);
    }
  });
});

describe('extension.install', () => {
  it('accepts a staging id and nothing else', () => {
    expect(validate('extension.install', { stagingId: 'stg_abc' }).ok).toBe(true);
    expect(validate('extension.install', { stagingId: 'stg_abc', files: [] })).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
  });

  it('refuses a missing, empty or over-long staging id', () => {
    for (const bad of [undefined, '', '   ', 'x'.repeat(65), 7, null]) {
      expect(validate('extension.install', { stagingId: bad }), String(bad)).toMatchObject({ ok: false, error: { target: 'stagingId' } });
    }
  });
});

describe('extension.setEnabled', () => {
  it('accepts a bundle name and a boolean', () => {
    expect(validate('extension.setEnabled', { name: 'screenplay-coverage', enabled: true }).ok).toBe(true);
    expect(validate('extension.setEnabled', { name: 'screenplay-coverage', enabled: false }).ok).toBe(true);
  });

  it('refuses a name that is not a bundle name, and says what one is', () => {
    for (const bad of ['', 'Close', 'a b', '-a', 'a-', 'a/b', '..', 'x'.repeat(65), 5, null]) {
      expect(validate('extension.setEnabled', { name: bad, enabled: true }), String(bad)).toMatchObject({ ok: false, error: { target: 'name' } });
    }
    expect(validate('extension.setEnabled', { name: 'Close', enabled: true })).toMatchObject({ error: { correctiveHint: expect.stringMatching(/lower-case/u) } });
  });

  it('refuses a non-boolean enabled', () => {
    for (const bad of ['true', 1, undefined, null]) {
      expect(validate('extension.setEnabled', { name: 'screenplay-coverage', enabled: bad }), String(bad)).toMatchObject({ ok: false, error: { target: 'enabled' } });
    }
  });
});

describe('extension.remove', () => {
  it('accepts a bundle name and refuses other shapes', () => {
    expect(validate('extension.remove', { name: 'screenplay-coverage' }).ok).toBe(true);
    expect(validate('extension.remove', { name: 'x'.repeat(65) }).ok).toBe(false);
    expect(validate('extension.remove', {}).ok).toBe(false);
  });
});
