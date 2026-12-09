import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTextSearchWorker } from '../src/app/text-search-worker.js';
import type { TextSearchReply, TextSearchRequest } from '../src/app/text-search-protocol.js';
import { textSearchPort } from '@caotang/harness';
import { CHAPTER_ONE, CHAPTER_TWO, ENTRY, ENTRY_TWO, FRIEND, LANDING, STORM, makeHarness } from '../../../packages/harness/test/fixtures.js';

class HeldWorker {
  static instances: HeldWorker[] = [];
  readonly messages: TextSearchRequest[] = [];
  readonly terminate = vi.fn();
  onmessage: ((event: MessageEvent<TextSearchReply>) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor(readonly url: URL, readonly options: WorkerOptions) { HeldWorker.instances.push(this); }
  postMessage(message: TextSearchRequest): void { this.messages.push(structuredClone(message)); }
  answer(index = 0): void {
    const request = this.messages[index]!;
    this.onmessage?.(new MessageEvent('message', { data: { id: request.id, result: textSearchPort(request.params, request) } }));
  }
}

beforeEach(() => { HeldWorker.instances = []; vi.stubGlobal('Worker', HeldWorker); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('omits binder text from an unconfirmed codex-only worker request under a scoped read-ask', async () => {
  const search = createTextSearchWorker();
  const harness = makeHarness({ asyncPorts: { 'text.search': search.port }, rules: () => ({ rules: [{ source: 'app', tool: 'text.search', effect: 'ask', access: 'read', scope: { subtree: CHAPTER_ONE } }] }) });
  harness.state.manifest.codex![0]!.sources = [{ docId: LANDING, quote: 'The ferry was late, as always.' }];
  const first = harness.callAsync({ callId: 'codex-only', name: 'text.search', params: { query: 'keeper', fields: ['codex'] } }, { turnId: 'search' });
  const worker = HeldWorker.instances[0]!;
  const request = worker.messages[0]!;
  expect(request.state.documents.size).toBe(0);
  expect(request.state.manifest.tree.every((node) => node.synopsis === '' && node.notes === '')).toBe(true);
  expect(Object.keys(request.state.manifest.codex![0]!)).toEqual(['id', 'name', 'aliases', 'description', 'includePolicy']);
  worker.answer();
  expect(await first).toMatchObject({ ok: true, value: { data: { total: 1, hits: [{ field: 'codex' }] } } });
  expect(await harness.callAsync({ callId: 'binder', name: 'text.search', params: { query: 'ferry' } }, { turnId: 'search' })).toMatchObject({ ok: false, error: { code: 'permission-denied' } });
  expect(worker.messages).toHaveLength(1);
  search.dispose();
});

it.each([
  { params: { scope: [CHAPTER_TWO] }, denied: false, ids: [FRIEND] },
  { params: { excludeAfter: LANDING }, denied: false, ids: [LANDING] },
  { params: {}, denied: true, ids: [FRIEND] },
])('transfers only eligible binder text for $params with deny $denied', async ({ params, denied, ids }) => {
  const search = createTextSearchWorker();
  const harness = makeHarness({ asyncPorts: { 'text.search': search.port }, ...(denied ? { rules: () => ({ rules: [{ source: 'app' as const, tool: 'doc.read', effect: 'deny' as const, access: 'read' as const, scope: { subtree: CHAPTER_ONE } }] }) } : {}) });
  harness.state.manifest.codex!.find((entry) => entry.id === ENTRY_TWO)!.includePolicy = 'never';
  const call = harness.callAsync({ callId: 'scoped', name: 'text.search', params: { query: 'keeper', ...params } }, { turnId: 'search' });
  const worker = HeldWorker.instances[0]!;
  const snapshot = worker.messages[0]!.state;
  expect([...snapshot.documents.keys()]).toEqual(ids);
  expect(snapshot.manifest.codex?.some((entry) => entry.id === ENTRY_TWO)).toBe(false);
  for (const id of [LANDING, STORM, FRIEND].filter((id) => !ids.includes(id))) expect(snapshot.manifest.tree.find((node) => node.id === id)).toMatchObject({ synopsis: '', notes: '' });
  expect(Object.keys(snapshot.manifest.tree[0]!)).toEqual(['id', 'parentId', 'type', 'title', 'order', 'synopsis', 'notes']);
  worker.answer();
  expect((await call).ok).toBe(true);
  search.dispose();
});

it('omits a codex entry attached only to withheld nodes from the transferred snapshot', async () => {
  const search = createTextSearchWorker();
  const rules = { rules: [{ source: 'app' as const, tool: 'doc.read', effect: 'deny' as const, access: 'read' as const, scope: { subtree: CHAPTER_ONE } }] };
  const harness = makeHarness({ asyncPorts: { 'text.search': search.port }, rules: () => rules });
  harness.state.manifest.codex!.find((entry) => entry.id === ENTRY)!.attachments = [LANDING];
  const call = harness.callAsync({ callId: 'attached', name: 'text.search', params: { query: 'keeper' } }, { turnId: 'search' });
  const worker = HeldWorker.instances[0]!;
  expect(worker.messages[0]!.state.manifest.codex?.some((entry) => entry.id === ENTRY)).toBe(false);
  expect(JSON.stringify(worker.messages[0]!.state)).not.toContain('The keeper.');
  worker.answer();
  expect((await call).ok).toBe(true);
  search.dispose();
});

it('creates a same-origin module worker lazily, reuses it and sends only search projections', async () => {
  const search = createTextSearchWorker();
  const harness = makeHarness({ asyncPorts: { 'text.search': search.port } });
  expect(HeldWorker.instances).toHaveLength(0);
  expect(harness.tools().find((tool) => tool.name === 'text.search')).toMatchObject({ async: true });
  const call = (callId: string) => harness.callAsync({ callId, name: 'text.search', params: { query: 'ferry' } }, { turnId: 'search' });
  const first = call('first');
  const worker = HeldWorker.instances[0]!;
  expect(worker.url.pathname).toMatch(/text-search\.worker\.ts$/);
  expect(worker.options).toEqual({ type: 'module' });
  expect(Object.keys(worker.messages[0]!.state)).toEqual(['manifest', 'documents']);
  expect(Object.keys(worker.messages[0]!.state.manifest)).toEqual(['project', 'tree', 'codex']);
  expect(Object.keys(worker.messages[0]!.state.manifest.project)).toEqual(['language']);
  worker.answer();
  expect(await first).toMatchObject({ ok: true, value: { data: { total: 1 } } });
  const second = call('second');
  expect(HeldWorker.instances).toHaveLength(1);
  worker.answer(1);
  expect(await second).toEqual(await first);
  search.dispose();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(await call('closed')).toMatchObject({ ok: false, error: { code: 'io-error' } });
  expect(HeldWorker.instances).toHaveLength(1);
});

it('cancels one waiting call without losing another, then terminates an abandoned cold build', async () => {
  const search = createTextSearchWorker();
  const harness = makeHarness({ asyncPorts: { 'text.search': search.port } });
  const a = new AbortController();
  const b = new AbortController();
  const call = (callId: string, signal: AbortSignal) => harness.callAsync({ callId, name: 'text.search', params: { query: 'ferry' } }, { turnId: 'search', signal });
  const first = call('first', a.signal);
  const second = call('second', b.signal);
  const worker = HeldWorker.instances[0]!;
  a.abort();
  expect((await first).ok).toBe(false);
  expect(worker.terminate).not.toHaveBeenCalled();
  worker.answer(0);
  worker.answer(1);
  expect((await second).ok).toBe(true);
  const third = call('third', b.signal);
  b.abort();
  expect((await third).ok).toBe(false);
  expect(worker.terminate).toHaveBeenCalledOnce();
  search.dispose();
});

it.each(['error', 'messageerror', 'close', 'postMessage', 'search'] as const)('settles every pending request on %s without a synchronous fallback', async (kind) => {
  const search = createTextSearchWorker();
  const harness = makeHarness({ asyncPorts: { 'text.search': search.port } });
  if (kind === 'postMessage') vi.spyOn(HeldWorker.prototype, 'postMessage').mockImplementation(() => { throw new Error('clone failed'); });
  const call = (callId: string) => harness.callAsync({ callId, name: 'text.search', params: { query: 'ferry' } }, { turnId: 'search' });
  const first = call('first');
  const second = call('second');
  const worker = HeldWorker.instances[0]!;
  if (kind === 'error') worker.onerror?.();
  if (kind === 'messageerror') worker.onmessageerror?.();
  if (kind === 'close') search.dispose();
  if (kind === 'search') for (const request of worker.messages) worker.onmessage?.(new MessageEvent('message', { data: { id: request.id, result: null } }));
  expect((await first).ok).toBe(false);
  expect((await second).ok).toBe(false);
  expect(worker.terminate).toHaveBeenCalledOnce();
  search.dispose();
});

it('refuses missing worker support and an already-aborted call before doing any indexing', async () => {
  vi.stubGlobal('Worker', undefined);
  const search = createTextSearchWorker();
  const harness = makeHarness({ asyncPorts: { 'text.search': search.port } });
  const controller = new AbortController();
  controller.abort();
  for (const signal of [undefined, controller.signal]) {
    const result = await harness.callAsync({ callId: String(signal), name: 'text.search', params: { query: 'ferry' } }, { turnId: 'search', signal });
    expect(result).toMatchObject({ ok: false, error: { code: 'io-error', target: 'text.search' } });
  }
  expect(HeldWorker.instances).toHaveLength(0);
  search.dispose();
});

it('resends a source index feed whose answer failed, instead of caching it as shipped', async () => {
  const search = createTextSearchWorker();
  const pages = [{ address: { page: 1 }, text: 'The ferry was late, as always.' }];
  const resolve = { revisionOf: () => 'rev-1', unitsOf: async () => pages };
  const first = search.searchSources(['s1'], 'ferry', resolve);
  await vi.waitFor(() => expect(HeldWorker.instances).toHaveLength(1));
  const worker = HeldWorker.instances[0]!;
  await vi.waitFor(() => expect(worker.messages).toHaveLength(1));
  const firstMessage = worker.messages[0]! as unknown as { id: number; index: readonly unknown[] };
  expect(firstMessage.index).toHaveLength(1);
  worker.onmessage?.(new MessageEvent('message', { data: { id: firstMessage.id, hits: null } }));
  expect(await first).toBeNull();
  const second = search.searchSources(['s1'], 'ferry', resolve);
  await vi.waitFor(() => expect(worker.messages.length).toBeGreaterThan(1));
  const secondMessage = worker.messages[1]! as unknown as { id: number; index: readonly unknown[] };
  expect(secondMessage.index).toHaveLength(1);
  worker.onmessage?.(new MessageEvent('message', { data: { id: secondMessage.id, hits: [] } }));
  expect(await second).toEqual([]);
  const third = search.searchSources(['s1'], 'ferry', resolve);
  await vi.waitFor(() => expect(worker.messages.length).toBeGreaterThan(2));
  const thirdMessage = worker.messages[2]! as unknown as { id: number; index: readonly unknown[] };
  expect(thirdMessage.index).toHaveLength(0);
  worker.onmessage?.(new MessageEvent('message', { data: { id: thirdMessage.id, hits: [] } }));
  await third;
  search.dispose();
});

it('resends the source index after an abort terminates the worker, because the index dies with it', async () => {
  const search = createTextSearchWorker();
  const pages = [{ address: { page: 1 }, text: 'The ferry was late, as always.' }];
  const resolve = { revisionOf: () => 'rev-1', unitsOf: async () => pages };
  const first = search.searchSources(['s1'], 'ferry', resolve);
  await vi.waitFor(() => expect(HeldWorker.instances).toHaveLength(1));
  const worker = HeldWorker.instances[0]!;
  await vi.waitFor(() => expect(worker.messages).toHaveLength(1));
  const firstMessage = worker.messages[0]! as unknown as { id: number; index: readonly unknown[] };
  worker.onmessage?.(new MessageEvent('message', { data: { id: firstMessage.id, hits: [] } }));
  expect(await first).toEqual([]);
  // A successful answer ships the revision; then an aborted cold search takes the worker down with it.
  const controller = new AbortController();
  const second = search.searchSources(['s1'], 'ferry', resolve, controller.signal);
  await vi.waitFor(() => expect(worker.messages.length).toBeGreaterThan(1));
  controller.abort();
  expect(await second).toBeNull();
  expect(worker.terminate).toHaveBeenCalled();
  // The replacement worker knows nothing: the feed goes out again even though the revision is unchanged.
  const third = search.searchSources(['s1'], 'ferry', resolve);
  await vi.waitFor(() => expect(HeldWorker.instances.length).toBeGreaterThan(1));
  const replacement = HeldWorker.instances[1]!;
  await vi.waitFor(() => expect(replacement.messages).toHaveLength(1));
  const thirdMessage = replacement.messages[0]! as unknown as { id: number; index: readonly unknown[] };
  expect(thirdMessage.index).toHaveLength(1);
  worker.onmessage = null;
  replacement.onmessage?.(new MessageEvent('message', { data: { id: thirdMessage.id, hits: [] } }));
  await third;
  search.dispose();
});
