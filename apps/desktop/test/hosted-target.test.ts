import { expect, it, vi } from 'vitest';
import { createEmptyManifest, createProjectState } from '@caotang/store';
import { HostedTarget, type HostedQueuePort, type HostedReplay, type HostedSaveSession } from '../src/app/hosted-target.js';

const state = createProjectState(createEmptyManifest('The Lighthouse', new Date(0)));
const path = 'docs/a.md';
const change = { path, bytes: new Uint8Array([1]), base: 1, version: 2, represented: true };
const conflict: HostedReplay = { kind: 'conflict', versions: new Map([[path, 2]]) };

async function target(pending: readonly string[] = [], durable = true, beforeExplicitSend?: () => Promise<boolean>) {
  const held = new Set(pending);
  const deferred = new Set<string>();
  const send = vi.fn<HostedQueuePort['send']>(async () => ({ kind: 'accepted', changes: [change] }));
  const queue: HostedQueuePort = {
    held: () => [...held],
    deferred: () => [...deferred],
    opened: () => undefined,
    persisted: () => durable,
    stage: (changes, unread) => {
      for (const one of changes) (unread?.has(one.path) ? deferred : held).add(one.path);
    },
    send: async (...args) => {
      const result = await send(...args);
      if (result.kind === 'accepted') held.clear();
      return result;
    },
  };
  const accepted = vi.fn();
  const changes = vi.fn(async () => [change]);
  const saving = new HostedTarget('p_lighthouse', {} as never, queue, async () => ({
    prepare: async () => ({ changes: await changes(), staged: () => undefined }),
    accepted,
  }), beforeExplicitSend);
  await saving.rememberOpened(state, {});
  return { saving, accepted, changes, send };
}

it('commits on the browser save landing, not on every status it passes through', async () => {
  const { saving, send, accepted } = await target();
  let listener: () => void = () => undefined;
  let status: ReturnType<HostedSaveSession['persistence']['getStatus']> = 'idle';
  saving.attach({
    state,
    assets: async () => ({}),
    saved: async () => {},
    persistence: {
      subscribe: (next) => { listener = next; return () => {}; },
      getStatus: () => status,
    },
  });
  for (status of ['idle', 'writing', 'failed', 'idle', 'writing', 'idle', 'idle'] as const) listener();
  await saving.settled();
  expect(send).toHaveBeenCalledExactlyOnceWith(false, undefined);
  expect(accepted).toHaveBeenCalledExactlyOnceWith([change]);
  expect(saving.state()).toEqual({ kind: 'idle' });
});

it('flushes the editor before deciding if its frame can leave and keeps a memory-only queue', async () => {
  const { saving, send } = await target([], false);
  send.mockResolvedValueOnce({ kind: 'unavailable' });
  saving.attach({
    state,
    assets: async () => ({}),
    persistence: { subscribe: () => () => {}, getStatus: () => 'idle' },
    saved: vi.fn<() => Promise<void>>().mockImplementationOnce(async () => { void saving.save(state); }).mockResolvedValue(undefined),
  });
  expect(await saving.canLeave()).toBe(false);
  expect(saving.state()).toEqual({ kind: 'unsaved', paths: [path], persisted: false });
  expect(await saving.sendQueued()).toEqual({ kind: 'stale' });
  expect(await saving.canLeave()).toBe(true);
});

it('allows frame teardown with a durable queue and refuses when the local save fails', async () => {
  const { saving, send } = await target([path]);
  expect(await saving.canLeave()).toBe(true);
  saving.attach({
    state,
    assets: async () => ({}),
    persistence: { subscribe: () => () => {}, getStatus: () => 'idle' },
    saved: async () => { throw new Error('local save failed'); },
  });
  expect(await saving.canLeave()).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

it('checks an expired lease only on explicit send and holds the queue if another device is editing', async () => {
  const renew = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const { saving, send } = await target([path], true, renew);
  await saving.save(state);
  expect(renew).not.toHaveBeenCalled();
  expect(await saving.sendQueued()).toEqual({ kind: 'unsaved', paths: [path], persisted: true });
  expect(send).not.toHaveBeenCalled();
  expect(await saving.sendQueued()).toEqual({ kind: 'stale' });
  expect(renew.mock.invocationCallOrder[1]).toBeLessThan(send.mock.invocationCallOrder[0]!);
  expect(send).toHaveBeenCalledExactlyOnceWith(true, undefined);
});

it('sends a held batch by itself when the connection comes back, through the same lease check as an explicit send', async () => {
  const lease = vi.fn(async () => true);
  const { saving, send } = await target([path], true, lease);
  const events = new EventTarget();
  vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
  vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events));
  try {
    const detach = saving.attach({ state, assets: async () => ({}), saved: async () => {}, persistence: { subscribe: () => () => {}, getStatus: () => 'idle' } });
    expect(send).not.toHaveBeenCalled();
    events.dispatchEvent(new Event('online'));
    events.dispatchEvent(new Event('online'));
    await saving.settled();
    expect(lease).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledExactlyOnceWith(true, undefined);
    expect(saving.state()).toEqual({ kind: 'stale' });
    detach();
    await saving.save(state);
    send.mockClear();
    events.dispatchEvent(new Event('online'));
    await saving.settled();
    expect(send).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('sends nothing on reconnect while a conflict waits for the writer or another device holds the lease', async () => {
  const { saving, send } = await target([path], true, async () => false);
  expect(await saving.reconnected()).toEqual({ kind: 'unsaved', paths: [path], persisted: true });
  expect(send).not.toHaveBeenCalled();
  const other = await target([path]);
  other.send.mockResolvedValueOnce(conflict);
  await other.saving.sendQueued();
  other.send.mockClear();
  expect((await other.saving.reconnected()).kind).toBe('conflict');
  expect(other.send).not.toHaveBeenCalled();
});

it('does not send a batch whose latest edits could not be staged when the connection returns', async () => {
  const { saving, send, changes } = await target([path]);
  changes.mockRejectedValueOnce(new Error('could not prepare'));
  await saving.save(state);
  expect(saving.state()).toMatchObject({ kind: 'unsaved', stageFailed: true });
  await saving.reconnected();
  expect(send).not.toHaveBeenCalled();
});

it('a no-op save does not write anything', async () => {
  const { saving, send, changes } = await target();
  changes.mockResolvedValueOnce([]);
  await saving.save(state);
  expect(send).not.toHaveBeenCalled();
});

it('does not report the account saved while it is preparing the files', async () => {
  const { saving, changes, send } = await target();
  let prepared: (value: typeof change[]) => void = () => undefined;
  changes.mockImplementationOnce(() => new Promise((resolve) => { prepared = resolve; }));
  const writing = saving.save(state);
  await vi.waitFor(() => expect(changes).toHaveBeenCalledOnce());
  expect(saving.state()).toEqual({ kind: 'saving' });
  expect(send).not.toHaveBeenCalled();
  prepared([change]);
  await writing;
  expect(saving.state()).toEqual({ kind: 'idle' });
});

it('an open that finds a queue offers send; a later save stages work without sending it', async () => {
  const { saving, send } = await target(['docs/earlier.md']);
  expect(saving.state()).toEqual({ kind: 'unsaved', paths: ['docs/earlier.md'], persisted: true });
  await saving.save(state);
  expect(saving.state()).toEqual({ kind: 'unsaved', paths: ['docs/earlier.md', path], persisted: true });
  expect(send).not.toHaveBeenCalled();
  expect(await saving.sendQueued()).toEqual({ kind: 'stale' });
  expect(send).toHaveBeenCalledExactlyOnceWith(true, undefined);
});

it('a send that cannot refresh keeps an in-memory batch and its action available', async () => {
  const { saving, send } = await target([], false);
  send.mockResolvedValueOnce({ kind: 'unavailable' }).mockResolvedValueOnce({ kind: 'unavailable' });
  await saving.save(state);
  expect(saving.state()).toEqual({ kind: 'unsaved', paths: [path], persisted: false });
  expect(await saving.sendQueued()).toEqual({ kind: 'unsaved', paths: [path], persisted: false });
  expect(await saving.sendQueued()).toEqual({ kind: 'stale' });
});

it('keeps the question if refreshing an answer fails, and holds subsequent local saves', async () => {
  const { saving, send } = await target();
  send.mockResolvedValueOnce(conflict).mockResolvedValueOnce({ kind: 'unavailable' });
  await saving.save(state);
  const asked = { kind: 'conflict', paths: [path], persisted: true };
  expect(saving.state()).toEqual(asked);
  await saving.save(state);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await saving.sendQueued()).toEqual(asked);
  expect(await saving.keepMine()).toEqual(asked);
  expect(send).toHaveBeenLastCalledWith(true, conflict.versions);
  expect(await saving.keepMine()).toEqual({ kind: 'stale' });
});

it('honours an approval for the remaining path when a queued save shrinks the question', async () => {
  const other = 'docs/b.md';
  const { saving, send } = await target([path, other]);
  send.mockResolvedValueOnce({ kind: 'conflict', versions: new Map([[path, 2], [other, 3]]) });
  expect(await saving.sendQueued()).toMatchObject({ kind: 'conflict', paths: [path, other] });
  vi.spyOn(saving.queue, 'held').mockReturnValueOnce([path]);
  const writing = saving.save(state);
  const approval = saving.keepMine();
  await writing;
  expect(await approval).toEqual({ kind: 'stale' });
  expect(send).toHaveBeenLastCalledWith(true, new Map([[path, 2]]));
});

it('does not apply an earlier approval to a new version of the same file', async () => {
  const { saving, send } = await target([path]);
  send.mockResolvedValueOnce(conflict).mockResolvedValueOnce({ kind: 'conflict', versions: new Map([[path, 3]]) });
  await saving.sendQueued();
  const first = saving.keepMine();
  const repeat = saving.keepMine();
  await first;
  expect(await repeat).toMatchObject({ kind: 'conflict', paths: [path] });
  expect(send).toHaveBeenCalledTimes(2);
  await saving.keepMine();
  expect(send).toHaveBeenLastCalledWith(true, new Map([[path, 3]]));
});

it('a new save during a send is staged after the accepted batch, without replaying the old book', async () => {
  const { saving, send, accepted } = await target([path]);
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => { finish = resolve; });
  send.mockImplementationOnce(async () => {
    await waiting;
    return { kind: 'accepted', changes: [{ ...change, represented: false }] };
  });
  const sending = saving.sendQueued();
  const writing = saving.save(state);
  finish();
  await Promise.all([sending, writing]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(accepted).not.toHaveBeenCalled();
  expect(saving.state()).toEqual({ kind: 'stale', waiting: { paths: [path], persisted: true } });
});
