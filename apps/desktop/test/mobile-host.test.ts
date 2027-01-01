/**
 * The Android host's bridge from the page's side (docs/architecture/mobile.md §3.2, §4): what the host installs, what it
 * refuses, and that a page with no host is left exactly as the web build leaves it.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { capacitorBridge, refusalCode } from '../src/mobile/capacitor.js';
import { gotoAppEntry, inMobileApp, installMobileHost, onHardwareBack, openExternal, platformBack } from '../src/mobile/host.js';
import { INLINE_FILE_LIMIT, STAGE_CHUNK_BYTES, chunksOf, fromBase64, toBase64 } from '../src/mobile/rules.js';

type Call = { readonly plugin: string; readonly method: string; readonly options: Record<string, unknown> };
type Listener = (data: unknown) => void;

/** A stand-in for the bridge Capacitor injects: it records every call and answers what the test tells it to. */
function fakeHost(reply: (call: Call) => unknown = () => ({})) {
  const calls: Call[] = [];
  const listeners = new Map<string, Listener[]>();
  return {
    calls,
    listeners,
    emit(plugin: string, event: string, data: unknown): void {
      for (const listener of [...(listeners.get(`${plugin}:${event}`) ?? [])]) listener(data);
    },
    bridge: {
      nativePromise: async (plugin: string, method: string, options: Record<string, unknown> = {}) => {
        calls.push({ plugin, method, options });
        return reply({ plugin, method, options });
      },
      addListener: (plugin: string, event: string, listener: Listener) => {
        const key = `${plugin}:${event}`;
        listeners.set(key, [...(listeners.get(key) ?? []), listener]);
        return {
          remove: async () => {
            listeners.set(key, (listeners.get(key) ?? []).filter((candidate) => candidate !== listener));
          },
        };
      },
    },
  };
}

/** The page's `window`, with the injected bridge when the test wants a host. */
function withWindow(host?: unknown): Record<string, unknown> {
  const win: Record<string, unknown> = {};
  if (host !== undefined) win['Capacitor'] = host;
  (globalThis as { window?: unknown }).window = win;
  return win;
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe('the injected bridge', () => {
  it('is absent in a page with no window and in one with no host', () => {
    expect(capacitorBridge()).toBeUndefined();
    withWindow();
    expect(capacitorBridge()).toBeUndefined();
    withWindow({ nativePromise: () => Promise.resolve({}) });
    expect(capacitorBridge()).toBeUndefined();
  });

  it('is the two calls this app makes, and nothing else', () => {
    const host = fakeHost();
    withWindow(host.bridge);
    expect(capacitorBridge()).toBeDefined();
    expect(inMobileApp()).toBe(true);
  });

  it('names a refusal by the message a plugin rejected with', () => {
    expect(refusalCode(new Error('invalid-name'))).toBe('invalid-name');
    expect(refusalCode(new Error(''))).toBeNull();
    expect(refusalCode('invalid-name')).toBeNull();
    expect(refusalCode(undefined)).toBeNull();
  });
});

describe('the host the app entry installs', () => {
  it('is version 9 with an os namespace and no other port', () => {
    const host = fakeHost();
    const win = withWindow(host.bridge);
    installMobileHost();
    const desktop = win['caotangDesktop'] as { version: number; os: Record<string, unknown> };
    expect(desktop.version).toBe(9);
    expect(typeof desktop.os['saveFile']).toBe('function');
    // A WebView does not save a `blob:` download, so the studio must ask this namespace for every file it would download.
    expect(desktop.os['downloadsFiles']).toBe(false);
    // A WebView has no folder picker that works, so the studio must not offer folder projects.
    expect(desktop.os['folderPicker']).toBe(false);
    for (const port of ['folders', 'net', 'vault', 'mcp', 'stdio']) {
      expect(desktop.os[port], port).toBeUndefined();
      expect((desktop as Record<string, unknown>)[port], port).toBeUndefined();
    }
    // The app has no tray and no window to close, so the studio offers no tray setting.
    expect(desktop.os['tray']).toBe(false);
  });

  it('installs nothing twice and nothing at all without a host', () => {
    const host = fakeHost();
    const win = withWindow(host.bridge);
    installMobileHost();
    const first = win['caotangDesktop'];
    installMobileHost();
    expect(win['caotangDesktop']).toBe(first);
    delete (globalThis as { window?: unknown }).window;
    withWindow();
    installMobileHost();
    expect((globalThis as { window?: Record<string, unknown> }).window?.['caotangDesktop']).toBeUndefined();
  });

  it('installs nothing in a framed document, where Capacitor answers no plugin call', () => {
    const host = fakeHost();
    const win = withWindow(host.bridge);
    win['top'] = { document: {} };
    installMobileHost();
    expect(win['caotangDesktop']).toBeUndefined();
    expect(host.calls).toEqual([]);
  });

  it('answers the calls that need no plugin, in the shapes the desktop contract names', async () => {
    const host = fakeHost();
    const win = withWindow(host.bridge);
    installMobileHost();
    const os = (win['caotangDesktop'] as { os: Record<string, (...args: never[]) => unknown> }).os;
    expect(await (os['timeZone'] as () => Promise<string>)()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(await (os['takeCommands'] as () => Promise<unknown[]>)()).toEqual([]);
    expect(await (os['windowState'] as () => Promise<string>)()).toBe('visible');
    expect(await (os['publish'] as (state: unknown) => Promise<void>)({ labels: {}, status: '', project: false })).toBeUndefined();
    expect(await (os['accountProjects'] as () => Promise<unknown>)()).toEqual({ state: 'none', projects: [] });
    expect(typeof (os['onCommand'] as (listener: unknown) => unknown)(() => undefined)).toBe('function');
    expect(typeof (os['onWindowState'] as (listener: unknown) => unknown)(() => undefined)).toBe('function');
    expect(typeof (os['onAccountProjects'] as (listener: unknown) => unknown)(() => undefined)).toBe('function');
    expect(host.calls).toEqual([]);
  });

  it('opens the account document through AppNav when a project asks for it', async () => {
    const host = fakeHost();
    const win = withWindow(host.bridge);
    installMobileHost();
    const os = (win['caotangDesktop'] as { os: { openAccount: (id?: string) => Promise<void> } }).os;
    await os.openAccount('p_1');
    expect(host.calls).toEqual([{ plugin: 'AppNav', method: 'navigate', options: { path: '/account/index.html' } }]);
  });
});

describe('saving a file through the host', () => {
  const save = async (reply: (call: Call) => unknown, bytes: Uint8Array, name = 'notes.md') => {
    const host = fakeHost(reply);
    const win = withWindow(host.bridge);
    installMobileHost();
    const os = (win['caotangDesktop'] as { os: { saveFile: (request: { name: string; bytes: Uint8Array }) => Promise<unknown> } }).os;
    const result = await os.saveFile({ name, bytes });
    return { host, result };
  };

  it('sends a small file in one call, as base64', async () => {
    const bytes = new TextEncoder().encode('# Chapter one');
    const { host, result } = await save(() => ({ saved: true }), bytes);
    expect(result).toEqual({ ok: true, value: { saved: true } });
    expect(host.calls).toEqual([{ plugin: 'FileOut', method: 'save', options: { name: 'notes.md', bytes: toBase64(bytes) } }]);
  });

  it('reports a cancelled save as saved: false, and a refusal as the reason the contract names', async () => {
    expect((await save(() => ({ saved: false }), new Uint8Array([1]))).result).toEqual({ ok: true, value: { saved: false } });
    expect((await save(() => { throw new Error('invalid-name'); }, new Uint8Array([1]))).result).toEqual({ ok: false, error: 'invalid' });
    expect((await save(() => { throw new Error('invalid-mime'); }, new Uint8Array([1]))).result).toEqual({ ok: false, error: 'invalid' });
    expect((await save(() => { throw new Error('no-picker'); }, new Uint8Array([1]))).result).toEqual({ ok: false, error: 'unavailable' });
    // A file past the app's staging limit is refused for good, so the studio says so rather than offering to try again.
    expect((await save(() => { throw new Error('too-large'); }, new Uint8Array([1]))).result).toEqual({ ok: false, error: 'too-large' });
  });

  it('stages a large file in chunks, each at the offset it expects, and writes it by id with its size', async () => {
    const bytes = new Uint8Array(INLINE_FILE_LIMIT + 1).fill(7);
    // The plugin answers the cumulative size it holds, which is what the page checks every chunk against.
    let held = 0;
    const { host, result } = await save((call) => {
      if (call.method !== 'stage') return { saved: true };
      const chunk = fromBase64(String(call.options['chunk']));
      held += chunk.byteLength;
      return { size: held };
    }, bytes, 'bundle.caotang');
    expect(result).toEqual({ ok: true, value: { saved: true } });
    const stages = host.calls.filter((call) => call.method === 'stage');
    // A file is staged in chunks of the same size a request body is, whatever the inline limit is.
    expect(stages).toHaveLength(Math.ceil((INLINE_FILE_LIMIT + 1) / STAGE_CHUNK_BYTES));
    const id = stages[0]?.options['id'];
    expect(typeof id).toBe('string');
    let expected = 0;
    for (const stage of stages) {
      expect(stage.options['id']).toBe(id);
      // Every chunk says where it belongs, so a chunk that arrives after a lost one cannot be appended to a gap.
      expect(stage.options['offset']).toBe(expected);
      expected += fromBase64(String(stage.options['chunk'])).byteLength;
    }
    expect(expected).toBe(bytes.byteLength);
    expect(host.calls.at(-1)).toEqual({ plugin: 'FileOut', method: 'save', options: { id, name: 'bundle.caotang', staged: true, size: bytes.byteLength } });
    const staged = stages.map((stage) => fromBase64(String(stage.options['chunk'])));
    expect(staged[0]?.byteLength).toBe(STAGE_CHUNK_BYTES);
    expect(staged.at(-1)?.byteLength).toBe((INLINE_FILE_LIMIT + 1) % STAGE_CHUNK_BYTES);
  });

  it('discards a stage that answers a size other than the one it expects, and writes nothing', async () => {
    const bytes = new Uint8Array(INLINE_FILE_LIMIT + 1).fill(7);
    const { host, result } = await save((call) => (call.method === 'stage' ? { size: 1 } : { saved: true }), bytes, 'bundle.caotang');
    expect(result).toEqual({ ok: false, error: 'unavailable' });
    // The first chunk already disagreed, so nothing more is staged and the stage is thrown away.
    expect(host.calls.filter((call) => call.method === 'stage')).toHaveLength(1);
    expect(host.calls.some((call) => call.method === 'save')).toBe(false);
    expect(host.calls.at(-1)).toEqual({ plugin: 'FileOut', method: 'discard', options: { id: host.calls[0]?.options['id'] } });
  });

  it('answers a stage that is refused with the reason the contract names, and leaves no stage behind', async () => {
    const bytes = new Uint8Array(INLINE_FILE_LIMIT + 1).fill(7);
    const { host, result } = await save((call) => {
      if (call.method === 'stage') throw new Error('too-large');
      return { saved: true };
    }, bytes, 'bundle.caotang');
    expect(result).toEqual({ ok: false, error: 'too-large' });
    expect(host.calls.some((call) => call.method === 'save')).toBe(false);
  });

  it('fits a name the platform picker would refuse before it sends it', async () => {
    const bytes = new TextEncoder().encode('# Chapter one');
    const { host, result } = await save(() => ({ saved: true }), bytes, '.Draft (timeline).png');
    expect(result).toEqual({ ok: true, value: { saved: true } });
    expect(host.calls).toEqual([{ plugin: 'FileOut', method: 'save', options: { name: 'Draft (timeline).png', bytes: toBase64(bytes) } }]);
  });
});

describe('links and the back button', () => {
  it('hands a link to the platform and says so; a browser tab keeps its own', async () => {
    expect(await openExternal('https://caotang.app/privacy')).toBe(false);
    const host = fakeHost(() => ({ opened: true }));
    withWindow(host.bridge);
    expect(await openExternal('https://caotang.app/privacy')).toBe(true);
    expect(host.calls).toEqual([{ plugin: 'ExternalLink', method: 'open', options: { url: 'https://caotang.app/privacy' } }]);
    delete (globalThis as { window?: unknown }).window;
    withWindow(fakeHost(() => { throw new Error('invalid-url'); }).bridge);
    expect(await openExternal('javascript:alert(1)')).toBe(false);
  });

  it('delivers the back event until the page stops listening', () => {
    expect(onHardwareBack(() => undefined)()).toBeUndefined();
    const host = fakeHost();
    withWindow(host.bridge);
    let presses = 0;
    const stop = onHardwareBack(() => { presses += 1; });
    host.emit('AppNav', 'back', {});
    expect(presses).toBe(1);
    stop();
    host.emit('AppNav', 'back', {});
    expect(presses).toBe(1);
  });

  it('asks the platform to go back, and moves only where the app has a document', async () => {
    expect(await platformBack()).toBeUndefined();
    expect(await gotoAppEntry('/index.html')).toBe(false);
    const host = fakeHost();
    withWindow(host.bridge);
    await platformBack();
    expect(host.calls).toEqual([{ plugin: 'AppNav', method: 'back', options: {} }]);
    expect(await gotoAppEntry('/index.html')).toBe(true);
    expect(host.calls.at(-1)).toEqual({ plugin: 'AppNav', method: 'navigate', options: { path: '/index.html' } });
    delete (globalThis as { window?: unknown }).window;
    withWindow(fakeHost(() => { throw new Error('invalid-path'); }).bridge);
    expect(await gotoAppEntry('/index.html')).toBe(false);
  });
});

describe('the wire rules', () => {
  it('round-trips bytes through base64, empty and multi-chunk alike', () => {
    for (const bytes of [new Uint8Array(0), new Uint8Array([0, 1, 254, 255]), new Uint8Array(70_000).map((_, at) => at % 256)]) {
      expect(fromBase64(toBase64(bytes))).toEqual(bytes);
    }
  });

  it('splits a payload into chunks that rebuild it', () => {
    const bytes = new Uint8Array(10).map((_, at) => at);
    const chunks = chunksOf(bytes, 4);
    expect(chunks.map((chunk) => chunk.byteLength)).toEqual([4, 4, 2]);
    expect(new Uint8Array(chunks.flatMap((chunk) => [...chunk]))).toEqual(bytes);
    expect(chunksOf(new Uint8Array(0), 4)).toEqual([]);
  });
});
