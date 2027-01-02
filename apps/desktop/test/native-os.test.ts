/**
 * The page's side of the desktop shell (desktop.md §Native menus, §The tray and scheduled task runs, §The system timezone). None of
 * it needs a window: the bridge is a value the module reads, so a fake one is enough to hold the rules that only the desktop build
 * exercises — and to hold what the web build does without any of them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { NativeCommand, NativeOsBridge } from '../../desktop-shell/src/os-contract.cjs';
import {
  canSetCloseToTray,
  nativeRefusalSentence,
  nativeTrayStatus,
  onNativeCommand,
  readNativeTimeZone,
  ticksCount,
  deviceTimeZone,
  publishNativeDesktop,
  publishNativeState,
  nativeShellState,
  studioTicks,
} from '../src/app/native-os.js';
import { downloadBytes } from '../src/app/download.js';
import { saveDownloadedFile, saveExportFile } from '../src/app/native-save.js';
import { dayKeyIn } from '../src/app/session-progress.js';

// The page's download path is the browser's, which no test here has; the mock records which path a call took.
vi.mock('../src/app/download.js', () => ({ downloadBytes: vi.fn() }));

function withBridge(os: Partial<NativeOsBridge>, version = 3): void {
  (globalThis as { window?: unknown }).window = {
    caotangDesktop: {
      version,
      folders: {},
      os: {
        timeZone: async () => 'Europe/Berlin',
        saveFile: async () => ({ ok: true, value: { saved: true } }),
        takeCommands: async () => [],
        onCommand: () => () => undefined,
        publish: async () => undefined,
        windowState: async () => 'visible' as const,
        onWindowState: () => () => undefined,
        ...os,
      },
    },
  };
}

afterEach(() => {
  (globalThis as { window?: unknown }).window = undefined;
  vi.restoreAllMocks();
});

describe('who may tick', () => {
  it('stops for a hidden tab and carries on for a window the tray is holding', () => {
    expect(ticksCount({ documentHidden: false, hiddenToTray: false })).toBe(true);
    expect(ticksCount({ documentHidden: true, hiddenToTray: false })).toBe(false);
    expect(ticksCount({ documentHidden: true, hiddenToTray: true })).toBe(true);
    expect(ticksCount({ documentHidden: false, hiddenToTray: true })).toBe(true);
  });

  it('reads the page\'s own visibility where there is no shell', () => {
    expect(studioTicks({ documentHidden: true })).toBe(false);
    expect(studioTicks({ documentHidden: false })).toBe(true);
  });
});

describe('the tray line', () => {
  it('never claims work a paused studio is not doing', () => {
    expect(nativeTrayStatus({ project: null, hiddenToTray: true })).toBe('No project is open, so scheduled tasks are paused.');
    expect(nativeTrayStatus({ project: 'Harbor Notebook', hiddenToTray: true }))
      .toBe('Harbor Notebook is open. Scheduled tasks keep running while Caotang is in the tray.');
    expect(nativeTrayStatus({ project: 'Harbor Notebook', hiddenToTray: false }))
      .toBe('Harbor Notebook is open. Scheduled tasks run while this window is open.');
  });

  it('carries the labels the shell puts on its own menu, and whether a project is open', () => {
    const state = nativeShellState({ project: null });
    expect(state.project).toBe(false);
    expect(state.labels.file).toBe('File');
    expect(state.labels.trayOpen).toBe('Open Caotang');
    expect(state.status).toBe('No project is open, so scheduled tasks are paused.');
  });
});

describe('the tray setting', () => {
  it('is offered by a desktop shell of version 7 and later, and not by a host that says it has no tray', () => {
    expect(canSetCloseToTray()).toBe(false);
    withBridge({}, 6);
    expect(canSetCloseToTray()).toBe(false);
    withBridge({}, 7);
    expect(canSetCloseToTray()).toBe(true);
    // The Android app installs the same `os` namespace at version 9 and has no tray (mobile.md §3.2).
    withBridge({ tray: false }, 9);
    expect(canSetCloseToTray()).toBe(false);
  });
});

describe('what outside may ask for', () => {
  it('says what was refused, in sentences a writer can act on', () => {
    const sentences = [
      nativeRefusalSentence('link-route'),
      nativeRefusalSentence('link-unknown'),
      nativeRefusalSentence('folder-not-a-project'),
      nativeRefusalSentence('folder-unreadable'),
    ];
    expect(new Set(sentences).size).toBe(4);
    for (const sentence of sentences) expect(sentence.length).toBeGreaterThan(20);
  });

  it('delivers a command to the page and does nothing at all without a shell', () => {
    const heard: NativeCommand[] = [];
    onNativeCommand((command) => heard.push(command));
    expect(heard).toEqual([]);
    let received: ((command: NativeCommand) => void) | null = null;
    withBridge({
      onCommand: (listener) => {
        received = listener;
        return () => { received = null; };
      },
    });
    const stop = onNativeCommand((command) => heard.push(command));
    received?.({ kind: 'compile' });
    expect(heard).toEqual([{ kind: 'compile' }]);
    stop();
    expect(received).toBeNull();
  });

  it('publishes nothing when there is no shell, and the state when there is', async () => {
    expect(() => publishNativeState({ project: null })).not.toThrow();
    const seen: unknown[] = [];
    withBridge({ publish: async (state) => { seen.push(state); } });
    publishNativeState({ project: 'Harbor Notebook' });
    await Promise.resolve();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ project: true });
  });

  it('sends the windowed desktop with the last facts, once per change, and leaves it out when the desktop goes', async () => {
    const seen: { desktop?: unknown; project: boolean }[] = [];
    withBridge({ publish: async (state) => { seen.push(state); } });
    publishNativeState({ project: 'Harbor Notebook' });
    const desktop = { windows: [{ id: 'document:1', title: 'The Landing', focused: true }], arrangements: [], windowMenu: 'Window menu' };
    publishNativeDesktop(desktop);
    publishNativeDesktop({ ...desktop });
    publishNativeDesktop(undefined);
    await Promise.resolve();
    expect(seen.map((s) => s.desktop)).toEqual([undefined, desktop, undefined]);
    expect(seen.every((s) => s.project)).toBe(true);
  });
});

describe('the operating system\'s zone', () => {
  it('is read once from the shell and is absent in a browser', async () => {
    expect(deviceTimeZone()).toBeUndefined();
    withBridge({ timeZone: async () => 'Pacific/Auckland' });
    await readNativeTimeZone();
    expect(deviceTimeZone()).toBe('Pacific/Auckland');
  });

  it('counts the day on the writer\'s own clock, not the renderer\'s', () => {
    // 2026-11-23 23:30 UTC is already the 24th in Auckland and still the 23rd in Berlin.
    const instant = Date.parse('2026-11-23T23:30:00Z');
    expect(dayKeyIn('Pacific/Auckland', instant)).toBe('2026-11-24');
    expect(dayKeyIn('Europe/Berlin', instant)).toBe('2026-11-24');
    expect(dayKeyIn('America/Los_Angeles', instant)).toBe('2026-11-23');
    // A zone the platform does not know falls back to the device's own day rather than failing a count.
    expect(dayKeyIn('Not/AZone', instant)).toBe(dayKeyIn(undefined, instant));
  });
});

describe('saving a file', () => {
  it.each<[string, NativeOsBridge['saveFile'], string, string]>([
    ['saved', async () => ({ ok: true, value: { saved: true } }), 'Harbor.md', 'text/markdown'],
    ['cancelled', async () => ({ ok: true, value: { saved: false } }), 'Harbor.md', 'text/markdown'],
    ['unavailable', async () => ({ ok: false, error: 'unavailable' }), 'Harbor.docx', 'application/octet-stream'],
    ['too-large', async () => ({ ok: false, error: 'too-large' }), 'Harbor.docx', 'application/octet-stream'],
    ['unavailable', async () => { throw new Error('the dialog went away'); }, 'Harbor.docx', 'application/octet-stream'],
  ])('writes where the writer chose, and loses nothing when they cancel (%s)', async (expected, saveFile, name, type) => {
    withBridge({ saveFile });
    await expect(saveExportFile(new Uint8Array([1]), name, type)).resolves.toBe(expected);
  });
});

describe('a file the page would download', () => {
  beforeEach(() => {
    vi.mocked(downloadBytes).mockClear();
  });

  it('keeps the browser download where there is no host, and where the host has downloads', async () => {
    await expect(saveDownloadedFile(new Uint8Array([1]), 'Harbor.caotang')).resolves.toBe('saved');
    expect(downloadBytes).toHaveBeenCalledWith(new Uint8Array([1]), 'Harbor.caotang', 'application/zip');
    // The desktop shell leaves a bundle to the download, so its Save dialog must not open for one.
    withBridge({ saveFile: async () => { throw new Error('the Save dialog must not open'); } });
    await expect(saveDownloadedFile(new Uint8Array([1]), 'Harbor.caotang')).resolves.toBe('saved');
    expect(downloadBytes).toHaveBeenCalledTimes(2);
  });

  it.each<[string, NativeOsBridge['saveFile']]>([
    ['saved', async () => ({ ok: true, value: { saved: true } })],
    ['cancelled', async () => ({ ok: true, value: { saved: false } })],
    ['unavailable', async () => ({ ok: false, error: 'unavailable' })],
    ['too-large', async () => ({ ok: false, error: 'too-large' })],
  ])('asks a host with no downloads to save it, and reports what became of it (%s)', async (expected, saveFile) => {
    withBridge({ downloadsFiles: false, saveFile });
    await expect(saveDownloadedFile(new Uint8Array([1]), 'Harbor.caotang')).resolves.toBe(expected);
    expect(downloadBytes).not.toHaveBeenCalled();
  });
});
