import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readSourceFile, writeProjectState } from '@caotang/store';
import { closeOpenedStores, openTestStore } from '@caotang/store/testing';

import { createProject } from '../src/app/lifecycle.js';
import { acquireProjectLease } from '../src/app/project-lease.js';
import { ProjectSession } from '../src/app/session.js';
import * as coherenceIo from '../src/app/coherence-io.js';
import { pendingRows, trayOf, forgetTray } from '../src/app/timeline-tray.js';
import { updateTray } from '../src/app/timeline-tray-update.js';
import { project, IDS } from '../../../e2e/unit/fixtures.js';
import { SaveChannel } from '../src/app/save-channel.js';
import { deferred } from './support/async.js';
import { expectOk } from './support/narrow.js';

vi.mock('../src/source-pdf/host.js', () => ({
  SourcePdfHost: class {
    async extract(): Promise<unknown> {
      return {
        projection: { version: 1, extractor: 'session-test', pages: [{ width: 100, height: 100, lines: ['A passage worth citing.'] }] },
        metadata: { title: 'A staged source' },
        scan: false,
      };
    }
    dispose(): void {}
  },
}));

beforeEach(() => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  const held = new Set<string>();
  vi.stubGlobal('navigator', { locks: { request: (name: string, _options: unknown, callback: () => Promise<void>) => {
    if (held.has(name)) return Promise.reject(new Error('The lease is still held.'));
    held.add(name);
    return callback().finally(() => held.delete(name));
  } } });
});

it('disposes the constructed session when an opening attachment rejects', async () => {
  const store = await openTestStore();
  const failed = new Error('The attachment failed.');
  let opened: ProjectSession | undefined;
  vi.spyOn(coherenceIo, 'attachCoherence').mockImplementationOnce(async (session) => {
    opened = session;
    throw failed;
  });
  const close = vi.spyOn(ProjectSession.prototype, 'closeSafely');
  try {
    await expect(createProject(store, 'An interrupted attachment')).rejects.toBe(failed);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await opened?.close();
  }
});

it('forgets only the closing session’s timeline rows, ticks and suggestion preference', async () => {
  const store = await openTestStore();
  const state = project();
  const session = new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: null });
  const add = (id: string): void => updateTray(id, state, () => ({
    set: { rows: [{ kind: 'meta', id: 'row', nodeId: IDS.sceneA, origin: 'gesture', day: { base: null, to: 4 } }], nextId: 2 },
    ticks: new Map([['row', false]]), suggestions: false,
  }));
  add(session.projectId);
  add('another-open-project');
  try {
    expect(pendingRows(session.projectId)).toBe(1);
    await session.close();
    expect(pendingRows(session.projectId)).toBe(0);
    expect(trayOf(session.projectId)).toMatchObject({ suggestions: true });
    expect(trayOf(session.projectId).ticks.size).toBe(0);
    expect(pendingRows('another-open-project')).toBe(1);
  } finally {
    await session.close();
    forgetTray(session.projectId);
    forgetTray('another-open-project');
  }
});

it('stages a PDF outside command params and imports it through the session registry', async () => {
  const store = await openTestStore();
  const state = project();
  await writeProjectState(store, state);
  const session = new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: null });
  try {
    const bytes = new TextEncoder().encode('%PDF-1.7\na staged source\n%%EOF\n');
    const stagingId = await session.stageSourcePdf(bytes);
    const outcome = await session.importStagedSources([{ stagingId, fileName: 'staged.pdf', via: 'import' }]);
    expectOk(outcome);
    const result = outcome.value.result as { sourceId: string; outcome: string; scan: boolean };
    expect(result).toMatchObject({ outcome: 'imported', scan: false });
    expect(await readSourceFile(store, session.projectId, `sources/${result.sourceId}.pdf`)).toEqual(bytes);
  } finally {
    await session.close();
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  closeOpenedStores();
});

it.each(['removed', 'replaced'] as const)('detaches the original asset event targets after the globals are %s while close settles', async (change) => {
  const store = await openTestStore();
  const state = project();
  const originalWindow = window;
  const originalDocument = document;
  const detachWindow = vi.spyOn(originalWindow, 'removeEventListener');
  const detachDocument = vi.spyOn(originalDocument, 'removeEventListener');
  const session = new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: null });
  const held = deferred();
  const entered = deferred();
  vi.spyOn(session, 'settle').mockImplementation(() => { entered.resolve(); return held.promise; });
  const closing = session.closeSafely();
  await entered.promise;
  vi.stubGlobal('window', change === 'removed' ? undefined : new EventTarget());
  vi.stubGlobal('document', change === 'removed' ? undefined : new EventTarget());
  try {
    held.resolve();
    await expect(closing).resolves.toBeUndefined();
    expect(detachWindow).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(detachDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  } finally {
    held.resolve();
    await closing.catch(() => undefined);
  }
});

it('closes a newly created session when its first settle rejects', async () => {
  const store = await openTestStore();
  const failed = new Error('The asset listing failed.');
  let opened: ProjectSession | undefined;
  const settle = vi.spyOn(ProjectSession.prototype, 'settle').mockRejectedValueOnce(failed);
  const close = vi.spyOn(ProjectSession.prototype, 'closeSafely');
  try {
    await expect(createProject(store, 'A failed open')).rejects.toBe(failed);
    opened = settle.mock.contexts[0];
    expect(close).toHaveBeenCalledOnce();
    const next = await acquireProjectLease(opened!.projectId);
    expect(next).not.toBeNull();
    next?.release();
  } finally {
    await opened?.close();
  }
});

it('disposes autosave and releases the lease even if settlement and cleanup both reject', async () => {
  const store = await openTestStore();
  const state = project();
  const released = vi.fn();
  const session = new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: null, onClosed: released });
  const settleFailure = new Error('The settle failed.');
  vi.spyOn(session, 'settle').mockRejectedValue(settleFailure);
  vi.spyOn(session.autosave, 'flush').mockRejectedValue(new Error('The flush also failed.'));
  const dispose = vi.spyOn(session.autosave, 'dispose');
  try {
    const closing = session.closeSafely();
    expect(session.handle.getSnapshot().kind).toBe('closing');
    expect(session.close()).toBe(closing);
    await expect(closing).rejects.toBe(settleFailure);
    expect(dispose).toHaveBeenCalledOnce();
    expect(released).toHaveBeenCalledOnce();
    expect(session.handle.getSnapshot().kind).toBe('closed');
  } finally {
    await session.close().catch(() => undefined);
  }
});

it('drains later save queues before releasing the lease after an earlier flush rejects', async () => {
  const store = await openTestStore();
  const state = project();
  const released = vi.fn();
  const channel = new SaveChannel('settings');
  const session = new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: null, saveChannels: [channel], onClosed: released });
  const failed = new Error('The initial settle failed.');
  vi.spyOn(session, 'settle').mockRejectedValue(failed);
  vi.spyOn(session.autosave, 'flush').mockRejectedValue(new Error('The flush failed too.'));
  const held = deferred();
  const entered = deferred();
  const drain = vi.spyOn(channel, 'settled').mockImplementation(() => { entered.resolve(); return held.promise; });
  const closing = session.closeSafely();
  try {
    await Promise.race([entered.promise, closing.catch(() => undefined)]);
    expect(drain).toHaveBeenCalledOnce();
    expect(released).not.toHaveBeenCalled();
    expect(session.handle.getSnapshot().kind).toBe('closing');
    held.resolve();
    await expect(closing).rejects.toBe(failed);
    expect(released).toHaveBeenCalledOnce();
  } finally {
    held.resolve();
    await closing.catch(() => undefined);
  }
});
