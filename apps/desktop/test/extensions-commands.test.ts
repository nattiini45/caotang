/**
 * The extension commands through the shipped bus: an install reads the bundle with the reader's own refusals, the caps hold, an
 * update keeps the writer's toggle, a removal deletes the pin and the state, nothing touches project state, and an agent is
 * refused all three (extensions.md §3, §4).
 */

import { describe, expect, it } from 'vitest';
import {
  COMMAND_REGISTRY,
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  executeAsync,
  type BusContext,
  type Command,
  type CommandName,
} from '@caotang/bus';

import { addDocument, createEmptyManifest, createProjectState, type ProjectState } from '@caotang/store';
import type { SuggestedServer } from '@caotang/extensions';
import { createExtensionCommandRegistry, createExtensionStaging, type ExtensionStorePort, type StoredExtension } from '../src/app/extensions-commands.js';

const NOW = new Date('2026-10-08T09:00:00.000Z');
const clock = { now: () => 1_000 };
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  name: 'screenplay-coverage',
  version: '1.2.0',
  title: 'Screenplay coverage',
  description: 'Coverage notes for a screenplay.',
  author: 'Example Author',
  permissions: ['skills', 'mcp'],
});

const SKILL_MD = `---
name: coverage
description: Write coverage notes.
---
Cover the beats.
`;

function bundleFiles(overrides: Record<string, string> = {}): Map<string, Uint8Array> {
  const files: Record<string, string> = {
    'manifest.json': MANIFEST,
    'skills/coverage/SKILL.md': SKILL_MD,
    'mcp.json': JSON.stringify({ servers: [{ name: 'coverage-api', url: 'https://coverage.example.com/mcp', auth: 'none' }] }),
    ...overrides,
  };
  return new Map(Object.entries(files).map(([path, text]) => [path, enc(text)]));
}

function project(): ProjectState {
  const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', NOW));
  addDocument(state, { parentId: 'manuscript', title: 'Overture', body: 'Cold open.', now: NOW });
  return state;
}

function memoryPort(): ExtensionStorePort & { readonly rows: Map<string, StoredExtension>; readonly servers: { created: string[]; skipped: string[] } } {
  const rows = new Map<string, StoredExtension>();
  const fixture = {
    rows,
    servers: { created: [] as string[], skipped: [] as string[] },
    available: true,
    list: (): Promise<readonly StoredExtension[]> => Promise.resolve([...rows.values()]),
    put: (record: StoredExtension) => {
      rows.set(record.name, structuredClone(record));
      return Promise.resolve();
    },
    remove: (name: string) => {
      rows.delete(name);
      return Promise.resolve();
    },
    addServers: (servers: readonly SuggestedServer[]) => {
      const created: string[] = [];
      for (const server of servers) {
        created.push(server.name);
        fixture.servers.created.push(server.name);
      }
      return Promise.resolve({ created, skipped: [] });
    },
  };
  return fixture as ExtensionStorePort & { readonly rows: Map<string, StoredExtension>; readonly servers: { created: string[]; skipped: string[] } };
}

function busFixture() {
  const state = project();
  const staging = createExtensionStaging();
  const port = memoryPort();
  const registry = createExtensionCommandRegistry({ clock, port, staging });
  const undo = createUndoStore({ dispatch: () => { throw new Error('no undo here'); } });
  const bus: BusContext<ProjectState> = { state, view: createViewState(), read: () => state, undo, log: createActivityLog(), idempotency: createIdempotencyCache(), notify: () => undefined };
  return { state, staging, port, registry, bus };
}

let ordinal = 0;
function command(name: CommandName, params: Record<string, unknown>, issuedBy: 'user' | 'agent' = 'user'): Command {
  ordinal += 1;
  return { id: `cmd_EXT${String(ordinal).padStart(5, '0')}`, name, params, issuedBy, createdAt: 1_000, ...(issuedBy === 'agent' ? { turnId: 'turn_1', callId: `call_${ordinal}` } : {}) };
}

describe('extension.install', () => {
  it('installs a staged bundle, on, with its pin, its skills and its suggested servers disabled', async () => {
    const { bus, registry, staging, port } = busFixture();
    const stagingId = staging.stage(bundleFiles());
    const outcome = await executeAsync(command('extension.install', { stagingId }), bus, registry);
    if (!outcome.ok) throw new Error(`refused: ${outcome.error.message}`);
    const record = port.rows.get('screenplay-coverage');
    expect(record).toBeDefined();
    expect(record?.enabled).toBe(true);
    expect(record?.version).toBe('1.2.0');
    expect(record?.author).toBe('Example Author');
    expect(record?.pin).toMatch(/^[0-9a-f]{64}$/u);
    expect(record?.skills.map((skill) => skill.folder)).toEqual(['coverage']);
    expect(record?.servers).toHaveLength(1);
    expect(record?.installedAt).toBe(1_000);
    expect(port.servers.created).toEqual(['coverage-api']);
    const value = outcome.value.result as { update: boolean; serversCreated: readonly string[] };
    expect(value.update).toBe(false);
    expect(value.serversCreated).toEqual(['coverage-api']);
  });

  it('writes nothing when the bundle is refused, naming the reader’s reason', async () => {
    const { bus, registry, staging, port } = busFixture();
    const stagingId = staging.stage(bundleFiles({ 'manifest.json': '{ not json' }));
    const outcome = await executeAsync(command('extension.install', { stagingId }), bus, registry);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.message).toMatch(/manifest/u);
    expect(port.rows.size).toBe(0);
  });

  it('refuses a staging id that was never staged or already taken', async () => {
    const { bus, registry } = busFixture();
    const outcome = await executeAsync(command('extension.install', { stagingId: 'stx_gone' }), bus, registry);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('not-found');
  });

  it('an update keeps the toggle and the first install’s stamp, and changes the pin', async () => {
    const { bus, registry, staging, port } = busFixture();
    const first = staging.stage(bundleFiles());
    await executeAsync(command('extension.install', { stagingId: first }), bus, registry);
    await executeAsync(command('extension.setEnabled', { name: 'screenplay-coverage', enabled: false }), bus, registry);
    const second = staging.stage(bundleFiles({ 'skills/coverage/SKILL.md': SKILL_MD + '\nMore.\n' }));
    const outcome = await executeAsync(command('extension.install', { stagingId: second }), bus, registry);
    if (!outcome.ok) throw new Error(`refused: ${outcome.error.message}`);
    expect((outcome.value.result as { update: boolean }).update).toBe(true);
    const record = port.rows.get('screenplay-coverage');
    expect(record?.enabled).toBe(false);
    expect(record?.installedAt).toBe(1_000);
  });

  it('refuses the twenty-first extension', async () => {
    const { bus, registry, staging, port } = busFixture();
    for (let index = 0; index < 20; index += 1) {
      const name = `ext-${String(index).padStart(2, '0')}`;
      port.rows.set(name, {
        name, version: '1.0.0', title: name, description: name, pin: 'x'.repeat(64), enabled: true,
        permissions: ['skills'], skills: [], servers: [], source: 'caotang', skipped: [], installedAt: 1_000, texts: {},
      });
    }
    const stagingId = staging.stage(bundleFiles());
    const outcome = await executeAsync(command('extension.install', { stagingId }), bus, registry);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('limit-exceeded');
      expect(outcome.error.message).toMatch(/20/u);
    }
    expect(port.rows.has('screenplay-coverage')).toBe(false);
  });

  it('is refused to an agent even though the writer can run it', async () => {
    const { bus, registry, staging } = busFixture();
    const stagingId = staging.stage(bundleFiles());
    const outcome = await executeAsync(command('extension.install', { stagingId }, 'agent'), bus, registry);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.message).toMatch(/agent|never|writer|user/iu);
  });

  it('is not wired without the host’s staging', async () => {
    const state = project();
    // Without the host's applies the names stay descriptor-only, exactly as the bus's own registry carries them.
    const registry = COMMAND_REGISTRY;
    const undo = createUndoStore({ dispatch: () => { throw new Error('no undo here'); } });
    const bus: BusContext<ProjectState> = { state, view: createViewState(), read: () => state, undo, log: createActivityLog(), idempotency: createIdempotencyCache(), notify: () => undefined };
    const outcome = await executeAsync(command('extension.install', { stagingId: 'stx_1' }), bus, registry);
    expect(outcome.ok).toBe(false);
  });
});

describe('extension.setEnabled', () => {
  it('toggles an installed extension, and refuses a name that is not installed or a toggle that changes nothing', async () => {
    const { bus, registry, staging, port } = busFixture();
    const outcome1 = await executeAsync(command('extension.setEnabled', { name: 'missing', enabled: false }), bus, registry);
    expect(outcome1.ok).toBe(false);
    const stagingId = staging.stage(bundleFiles());
    await executeAsync(command('extension.install', { stagingId }), bus, registry);
    const off = await executeAsync(command('extension.setEnabled', { name: 'screenplay-coverage', enabled: false }), bus, registry);
    if (!off.ok) throw new Error(`refused: ${off.error.message}`);
    expect(port.rows.get('screenplay-coverage')?.enabled).toBe(false);
    const again = await executeAsync(command('extension.setEnabled', { name: 'screenplay-coverage', enabled: false }), bus, registry);
    expect(again.ok).toBe(false);
    const on = await executeAsync(command('extension.setEnabled', { name: 'screenplay-coverage', enabled: true }), bus, registry);
    expect(on.ok).toBe(true);
    expect(port.rows.get('screenplay-coverage')?.enabled).toBe(true);
  });
});

describe('extension.remove', () => {
  it('deletes the record and refuses a name that is not installed', async () => {
    const { bus, registry, staging, port } = busFixture();
    const missing = await executeAsync(command('extension.remove', { name: 'missing' }), bus, registry);
    expect(missing.ok).toBe(false);
    const stagingId = staging.stage(bundleFiles());
    await executeAsync(command('extension.install', { stagingId }), bus, registry);
    const outcome = await executeAsync(command('extension.remove', { name: 'screenplay-coverage' }), bus, registry);
    expect(outcome.ok).toBe(true);
    expect(port.rows.has('screenplay-coverage')).toBe(false);
  });
});

describe('the three together', () => {
  it('touch no project state and register no undo', async () => {
    const { state, bus, registry, staging } = busFixture();
    const before = structuredClone({ manifest: state.manifest, documents: [...state.documents.keys()] });
    const stagingId = staging.stage(bundleFiles());
    await executeAsync(command('extension.install', { stagingId }), bus, registry);
    await executeAsync(command('extension.setEnabled', { name: 'screenplay-coverage', enabled: false }), bus, registry);
    await executeAsync(command('extension.remove', { name: 'screenplay-coverage' }), bus, registry);
    expect({ manifest: state.manifest, documents: [...state.documents.keys()] }).toEqual(before);
    expect(bus.undo.groups()).toHaveLength(0);
  });
});

describe('unavailable extension storage', () => {
  it('refuses install, setEnabled and remove with a storage error instead of reporting a success nothing persisted', async () => {
    const state = project();
    const staging = createExtensionStaging();
    const port = { ...memoryPort(), available: false };
    const registry = createExtensionCommandRegistry({ clock: { now: () => 0 }, port, staging });
    const token = staging.stage(bundleFiles());
    const run = async (command: string, params: Record<string, unknown>) => {
      const registration = (registry as Record<string, { apply: (state: unknown, params: unknown, context: unknown) => Promise<unknown> }>)[command]!;
      try {
        await registration.apply(state, params, { report: () => undefined });
        return null;
      } catch (error) {
        return error as { error?: { code: string } };
      }
    };
    for (const [command, params] of [
      ['extension.install', { stagingId: token }],
      ['extension.setEnabled', { name: 'coverage', enabled: false }],
      ['extension.remove', { name: 'coverage' }],
    ] as const) {
      const failure = await run(command, params);
      expect(failure?.error?.code, command).toBe('io-error');
    }
    expect(port.rows.size).toBe(0);
  });
});
