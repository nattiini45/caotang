/**
 * Opening a link from the studio (docs/architecture/mobile.md §6.4): in the Android app the address goes to the
 * platform's browser through ExternalLink and the WebView never calls window.open; in a browser or the desktop shell
 * there is no host, so the page opens the new tab exactly as it always has.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openLink } from '../src/app/open-external.js';

type Call = { readonly plugin: string; readonly method: string; readonly options: Record<string, unknown> };

/** A stand-in for the bridge Capacitor injects: records every call and answers what the test tells it to. */
function fakeHost(reply: (call: Call) => unknown = () => ({})) {
  const calls: Call[] = [];
  return {
    calls,
    bridge: {
      nativePromise: async (plugin: string, method: string, options: Record<string, unknown> = {}) => {
        calls.push({ plugin, method, options });
        return reply({ plugin, method, options });
      },
      addListener: () => ({ remove: async () => undefined }),
    },
  };
}

/** The page's `window`, with the injected bridge when the test wants a host, and a spy for window.open. */
function withWindow(host?: unknown) {
  const open = vi.fn();
  const win: Record<string, unknown> = { open };
  if (host !== undefined) win['Capacitor'] = host;
  (globalThis as { window?: unknown }).window = win;
  return { win, open };
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
});

describe('opening a link', () => {
  const url = 'https://caotang.app/privacy';

  it('hands the address to the platform in the Android app and never calls window.open', async () => {
    const host = fakeHost(() => ({ opened: true }));
    const { open } = withWindow(host.bridge);
    await expect(openLink(url)).resolves.toBe('opened');
    expect(host.calls).toEqual([{ plugin: 'ExternalLink', method: 'open', options: { url } }]);
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses when the platform opens nothing or rejects the address, and still never calls window.open', async () => {
    const closed = fakeHost(() => ({ opened: false }));
    const first = withWindow(closed.bridge);
    await expect(openLink(url)).resolves.toBe('refused');
    expect(closed.calls).toEqual([{ plugin: 'ExternalLink', method: 'open', options: { url } }]);
    expect(first.open).not.toHaveBeenCalled();

    const rejecting = fakeHost(() => { throw new Error('invalid-url'); });
    const second = withWindow(rejecting.bridge);
    await expect(openLink('javascript:alert(1)')).resolves.toBe('refused');
    expect(rejecting.calls).toHaveLength(1);
    expect(second.open).not.toHaveBeenCalled();
  });

  it('opens a new tab in a browser or the desktop shell, where there is no host', async () => {
    const { open } = withWindow();
    await expect(openLink(url)).resolves.toBe('opened-in-browser');
    expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener');
  });
});
