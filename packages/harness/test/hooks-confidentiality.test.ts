/**
 * The confidentiality hook — hooks.md §2, §5: the `provider.before` event, its `confidentiality` check and the policy
 * the app reads from a project's hooks for the gateway (provider-gateway.md §10).
 */

import { describe, expect, it } from 'vitest';
import { confidentialityPolicyOf, readHook, type ProjectHook } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';
import { createHookRunner, type HookInput } from '../src/index.js';

const hook = (over: Partial<ProjectHook> = {}): ProjectHook => ({
  id: 'h_0000000000',
  name: 'Confidentiality',
  event: 'provider.before',
  handler: { kind: 'check', check: { kind: 'confidentiality', localOnly: true } },
  onBlock: 'block',
  failClosed: true,
  enabled: true,
  ...over,
});

const run = (spec: ProjectHook, provider: HookInput['provider']) =>
  createHookRunner([spec], { state: {} as ProjectState }).run({ event: 'provider.before', tool: '', params: {}, affected: [], provider });

const raw = (check: unknown, extra: Record<string, unknown> = {}) => ({ id: 'h_0000000000', name: 'Confidentiality', event: 'provider.before', handler: { kind: 'check', check }, enabled: true, ...extra });

describe('reading a confidentiality hook', () => {
  it('accepts localOnly, a party map, or both, and keeps only its own fields', () => {
    const onlyLock = readHook(raw({ kind: 'confidentiality', localOnly: true }), true);
    expect(onlyLock.ok).toBe(true);
    const map = readHook(raw({ kind: 'confidentiality', pseudonyms: [{ from: 'Acme GmbH', to: 'Party A' }] }), true);
    expect(map.ok && map.value.handler.check).toEqual({ kind: 'confidentiality', pseudonyms: [{ from: 'Acme GmbH', to: 'Party A' }] });
  });

  it('refuses a map that holds a key or token, repeats a side, or carries an unknown field', () => {
    expect(readHook(raw({ kind: 'confidentiality', pseudonyms: [{ from: 'sk-live-0123456789abcdef', to: 'Party A' }] }), true).ok).toBe(false);
    expect(readHook(raw({ kind: 'confidentiality', pseudonyms: [{ from: 'Acme', to: 'Bearer abcdef0123456789' }] }), true).ok).toBe(false);
    expect(readHook(raw({ kind: 'confidentiality', pseudonyms: [{ from: 'Acme', to: 'Party A' }, { from: 'Acme', to: 'Party B' }] }), true).ok).toBe(false);
    expect(readHook(raw({ kind: 'confidentiality', localOnly: true, extra: 1 }), true).ok).toBe(false);
  });

  it('refuses names or pseudonyms that repeat under the gateway’s matching fold (case, composition, ß/ss)', () => {
    const map = (...pairs: { from: string; to: string }[]) => readHook(raw({ kind: 'confidentiality', pseudonyms: pairs }), true);
    expect(map({ from: 'Elena', to: 'Party A' }, { from: 'Robert', to: 'PARTY A' }).ok).toBe(false);
    expect(map({ from: 'Elena', to: 'Party A' }, { from: 'ELENA', to: 'Party B' }).ok).toBe(false);
    expect(map({ from: 'Jos\u00E9', to: 'Party A' }, { from: 'Jose\u0301', to: 'Party B' }).ok).toBe(false);
    expect(map({ from: 'Wei\u00DF', to: 'Party A' }, { from: 'WEISS', to: 'Party B' }).ok).toBe(false);
    expect(map({ from: '\u0390', to: 'Party A' }, { from: '\u0390'.toUpperCase(), to: 'Party B' }).ok).toBe(false);
    expect(map({ from: 'Elena', to: 'Party A' }, { from: 'Robert', to: 'Party B' }).ok).toBe(true);
  });

  it('refuses an alias that contains a protected name as a whole word', () => {
    const map = (...pairs: { from: string; to: string }[]) => readHook(raw({ kind: 'confidentiality', pseudonyms: pairs }), true);
    expect(map({ from: 'Elena', to: 'Team Elena' }).ok).toBe(false);
    expect(map({ from: 'Elena', to: 'ELENA Ltd' }).ok).toBe(false);
    expect(map({ from: 'Elena', to: 'Party A' }, { from: 'Robert', to: 'Elena Ltd' }).ok).toBe(false);
    expect(map({ from: 'Elena', to: 'Party A' }, { from: 'Robert', to: 'Party B' }).ok).toBe(true);
    // A larger word is not the protected name itself.
    expect(map({ from: 'Elena', to: 'Party A' }, { from: 'Robert', to: 'Elena2' }).ok).toBe(true);
  });

  it('refuses a pseudonym that is itself a protected name, or a pair that maps a side to itself', () => {
    const map = (...pairs: { from: string; to: string }[]) => readHook(raw({ kind: 'confidentiality', pseudonyms: pairs }), true);
    expect(map({ from: 'Elena', to: 'Elena' }).ok).toBe(false);
    expect(map({ from: 'Elena', to: 'ELENA' }).ok).toBe(false);
    expect(map({ from: 'Wei\u00DF', to: 'WEISS' }).ok).toBe(false);
    // A later pseudonym that is an earlier name, and a later name that is an earlier pseudonym.
    expect(map({ from: 'Elena', to: 'Robert' }, { from: 'Robert', to: 'Party A' }).ok).toBe(false);
    expect(map({ from: 'Elena', to: 'Robert' }, { from: 'Other', to: 'ELENA' }).ok).toBe(false);
    expect(map({ from: 'Elena', to: 'Party A' }, { from: 'Other', to: 'Party B' }).ok).toBe(true);
  });

  it('needs localOnly: true or a party map, and pairs the event with the check kind', () => {
    expect(readHook(raw({ kind: 'confidentiality' }), true).ok).toBe(false);
    expect(readHook(raw({ kind: 'confidentiality', localOnly: false }), true).ok).toBe(false);
    expect(readHook(raw({ kind: 'confidentiality', localOnly: 'yes' }), true).ok).toBe(false);
    // provider.before runs only the confidentiality check, and that check runs only there.
    expect(readHook(raw({ kind: 'deny', reason: 'no' }), true).ok).toBe(false);
    expect(readHook({ ...raw({ kind: 'confidentiality', localOnly: true }), event: 'tool.before' }, true).ok).toBe(false);
    expect(readHook({ ...raw({ kind: 'confidentiality', localOnly: true }), event: 'turn.end' }, true).ok).toBe(false);
  });
});

describe('running the confidentiality check at provider.before', () => {
  it('blocks a cloud provider with the writer’s words and allows a server on this computer', () => {
    const blocked = run(hook(), { local: false, product: 'Anthropic' });
    expect(blocked[0]?.decision.action).toBe('block');
    expect(blocked[0]?.decision.action === 'block' ? blocked[0].decision.reason : '').toContain('Ollama, LM Studio or llama.cpp');
    const allowed = run(hook(), { local: true, preset: 'ollama' });
    expect(allowed[0]?.decision.action).toBe('allow');
  });

  it('blocks a non-local call whatever onBlock says, and fails closed only when asked for missing provider facts', () => {
    const warned = run(hook({ onBlock: 'warn' }), { local: false, product: 'Anthropic' });
    expect(warned[0]?.decision.action).toBe('block');
    const missingFacts = run(hook(), undefined);
    expect(missingFacts[0]?.decision.action).toBe('block');
    const openFacts = run(hook({ failClosed: false }), undefined);
    expect(openFacts[0]?.decision.action).toBe('warn');
  });

  it('arms the local lock from any enabled provider.before confidentiality hook, whatever onBlock says, and carries the party map', () => {
    const map = { from: 'Acme GmbH', to: 'Party A' };
    expect(confidentialityPolicyOf([hook({ onBlock: 'warn' })])).toEqual({ localOnly: true, pseudonyms: [] });
    expect(confidentialityPolicyOf([hook({ onBlock: undefined })])).toEqual({ localOnly: true, pseudonyms: [] });
    expect(confidentialityPolicyOf([hook({ onBlock: 'warn', handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [map] } } })])).toEqual({ localOnly: false, pseudonyms: [map] });
    expect(confidentialityPolicyOf([hook({ enabled: false })])).toBeUndefined();
    expect(confidentialityPolicyOf([hook({ event: 'tool.before' })])).toBeUndefined();
    const repeated = confidentialityPolicyOf([hook(), hook({ id: 'h_1111111111', handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [map, map] } } })]);
    expect(repeated).toEqual({ localOnly: true, pseudonyms: [map], refusal: expect.stringContaining('party map') });
    // Two hooks whose destinations collide under the matching fold must refuse cloud calls, not silently drop the second rule.
    const conflicting = confidentialityPolicyOf([
      hook({ handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [{ from: 'Elena', to: 'Party A' }] } } }),
      hook({ id: 'h_1111111111', handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [{ from: 'Robert', to: 'PARTY A' }] } } }),
    ]);
    expect(conflicting?.refusal).toContain('party map');
    expect(conflicting?.refusal).not.toContain('Elena');
    expect(conflicting?.refusal).not.toContain('Robert');
    expect(conflicting?.refusal).not.toContain('PARTY A');
    // A merged pseudonym that is another hook’s protected name is refused too.
    const cross = confidentialityPolicyOf([
      hook({ handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [{ from: 'Elena', to: 'Party A' }] } } }),
      hook({ id: 'h_1111111111', handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [{ from: 'Robert', to: 'ELENA' }] } } }),
    ]);
    expect(cross?.refusal).toContain('party map');
    expect(cross?.refusal).not.toContain('Elena');
    // An alias from one hook that contains another hook’s protected name is refused after merging too.
    const alias = confidentialityPolicyOf([
      hook({ handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [{ from: 'Elena', to: 'Party A' }] } } }),
      hook({ id: 'h_1111111111', handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [{ from: 'Robert', to: 'Team ELENA' }] } } }),
    ]);
    expect(alias?.refusal).toContain('party map');
  });
});
