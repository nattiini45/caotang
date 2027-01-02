/**
 * The Android host's `os` namespace and the two things only the app's own code asks for: a link handed to the platform's
 * browser and the hardware back button (docs/architecture/mobile.md §3.2, §6.1, §6.4).
 *
 * The host installs `window.caotangDesktop` with a `version` of 9 and **only** `os`: every other port is absent, so
 * `nativeFoldersAvailable()`, `nativeEgressAvailable()`, the desktop key vault, the project's own server and stdio MCP
 * each answer "no host" and the studio is the browser studio. The page reads a port before it uses it, so an absent port
 * is a normal state and not a broken one.
 */
import type { AccountProjects } from '../../../desktop-shell/src/account-contract.cjs';
import type { DesktopBridge } from '../../../desktop-shell/src/folder-contract.cjs';
import type { NativeCommand, NativeOsBridge, NativeShellState, NativeWindowState, SaveReply, SaveRequest } from '../../../desktop-shell/src/os-contract.cjs';
import { capacitorBridge, refusalCode, type CapacitorBridge } from './capacitor.js';
import { fitFileOutName } from './file-name.js';
import { INLINE_FILE_LIMIT, chunksOf, toBase64 } from './rules.js';

/** The account document the WebView may move to (mobile.md §4). */
const ACCOUNT_ENTRY = '/account/index.html';

/** The documents the WebView may move between: the studio for local projects and the account document. */
export type AppDocument = '/index.html' | typeof ACCOUNT_ENTRY;

/** What the host publishes before any account is connected: nothing, and the Home screen then shows no account section. */
const NO_ACCOUNT: AccountProjects = { state: 'none', projects: [] };

/** Where a compiled file went, in the words the studio's own save path already uses. */
async function saveFile(host: CapacitorBridge, request: SaveRequest): Promise<SaveReply> {
  const { name, bytes } = request;
  if (typeof name !== 'string' || !(bytes instanceof Uint8Array)) return { ok: false, error: 'invalid' };
  // A generated name the platform's picker would refuse is fitted before anything is staged (mobile.md §6.2).
  const fitted = fitFileOutName(name);
  const discard = async (id: string): Promise<void> => { await host.nativePromise('FileOut', 'discard', { id }).catch(() => undefined); };
  try {
    if (bytes.byteLength <= INLINE_FILE_LIMIT) {
      const reply = await host.nativePromise<{ saved?: unknown }>('FileOut', 'save', { name: fitted, bytes: toBase64(bytes) });
      return { ok: true, value: { saved: reply?.saved === true } };
    }
    // A staged body is written by id, and every chunk says where it belongs: the plugin answers the cumulative size it
    // holds, and a stage that answers anything else is discarded rather than written, so a file that lost a chunk under
    // storage pressure is never announced as saved (mobile.md §6.2).
    const id = crypto.randomUUID();
    let held = 0;
    for (const chunk of chunksOf(bytes)) {
      const reply = await host.nativePromise<{ size?: unknown }>('FileOut', 'stage', { id, chunk: toBase64(chunk), offset: held });
      const size = reply?.size;
      if (typeof size !== 'number' || size !== held + chunk.byteLength) {
        await discard(id);
        return { ok: false, error: 'unavailable' };
      }
      // The plugin's own count, so the total below is checked against what it holds and not against this page's arithmetic.
      held = size;
    }
    if (held !== bytes.byteLength) {
      await discard(id);
      return { ok: false, error: 'unavailable' };
    }
    const reply = await host.nativePromise<{ saved?: unknown }>('FileOut', 'save', { id, name: fitted, staged: true, size: bytes.byteLength });
    return { ok: true, value: { saved: reply?.saved === true } };
  } catch (error) {
    const code = refusalCode(error);
    if (code === 'invalid-name' || code === 'invalid-mime') return { ok: false, error: 'invalid' };
    // A file the app cannot stage is refused for good, so the studio says so instead of offering to try again (mobile.md §6.2).
    if (code === 'too-large') return { ok: false, error: 'too-large' };
    return { ok: false, error: 'unavailable' };
  }
}

/** The `os` namespace the Android host installs. Every member answers in the shape the desktop contract names. */
function osNamespace(host: CapacitorBridge): NativeOsBridge {
  return {
    // The device's own zone, which the page can read for itself; nothing is asked of the plugin.
    timeZone: () => Promise.resolve(Intl.DateTimeFormat().resolvedOptions().timeZone),
    saveFile: (request) => saveFile(host, request),
    // A WebView does not save a `blob:` download, so the studio asks this namespace for every file it would download.
    downloadsFiles: false,
    // A WebView answers `showDirectoryPicker` and then refuses the request with no picker on screen, so the studio offers
    // no folder projects here (mobile.md §3.2).
    folderPicker: false,
    // The app has no tray and no window to close, so the studio offers no tray setting (mobile.md §3.2).
    tray: false,
    // The Android app has no native menu, no `caotang://` links and no window state of its own.
    takeCommands: () => Promise.resolve([] as readonly NativeCommand[]),
    onCommand: () => () => undefined,
    publish: (_state: NativeShellState) => Promise.resolve(),
    windowState: () => Promise.resolve('visible' as NativeWindowState),
    onWindowState: () => () => undefined,
    // The account connector is issue #1196: until it publishes, the app says it has no account, and Home offers none.
    accountProjects: () => Promise.resolve(NO_ACCOUNT),
    onAccountProjects: () => () => undefined,
    openAccount: async () => { await host.nativePromise('AppNav', 'navigate', { path: ACCOUNT_ENTRY }); },
  };
}

/**
 * Installs the host's bridge, once, in the app entry. Nothing happens in a browser tab, where no `window.Capacitor` is
 * injected, so the same module can be imported by any build.
 */
export function installMobileHost(): void {
  const host = capacitorBridge();
  if (host === undefined || window.caotangDesktop !== undefined) return;
  // Capacitor 9 answers a plugin call from the main frame only, so a framed document — the account document's studio —
  // gets no bridge rather than a call that never settles (mobile.md §3.2).
  if (typeof window.top === 'object' && window.top !== null && window.top !== window) return;
  // Only `os` is installed (mobile.md §3.2). The cast says what the object is not: the other ports of the desktop
  // contract are deliberately absent, and each reader asks for its own port before it uses it. The global is declared
  // readonly for the pages that only read it, so the assignment goes through a writable view of the same property.
  (window as { caotangDesktop?: DesktopBridge }).caotangDesktop = { version: 9, os: osNamespace(host) } as unknown as DesktopBridge;
}

/** Whether this page runs in the Android app. */
export function inMobileApp(): boolean {
  return capacitorBridge() !== undefined;
}

/**
 * Hands a link to the platform's browser. Returns false when there is no host or the platform refused it, so the caller
 * keeps its own `window.open` for the browser build. The WebView itself never navigates to a remote page.
 */
export async function openExternal(url: string): Promise<boolean> {
  const host = capacitorBridge();
  if (host === undefined) return false;
  try {
    const reply = await host.nativePromise<{ opened?: unknown }>('ExternalLink', 'open', { url });
    return reply?.opened === true;
  } catch {
    return false;
  }
}

/**
 * The hardware back button and the back gesture, while this page has something to say about them. The plugin sends the
 * event only while a listener is registered; with none, it does what Android does by itself.
 */
export function onHardwareBack(listener: () => void): () => void {
  const host = capacitorBridge();
  if (host === undefined) return () => undefined;
  const handle = host.addListener('AppNav', 'back', () => listener());
  return () => { void handle.remove().catch(() => undefined); };
}

/** What the app does when the page has nothing left to pop: the WebView's own back, then leaving the app. */
export async function platformBack(): Promise<void> {
  const host = capacitorBridge();
  if (host === undefined) return;
  await host.nativePromise('AppNav', 'back', {}).catch(() => undefined);
}

/** Moves the WebView to one of the app's own documents. A refusal leaves the page where it is. */
export async function gotoAppEntry(path: AppDocument): Promise<boolean> {
  const host = capacitorBridge();
  if (host === undefined) return false;
  try {
    await host.nativePromise('AppNav', 'navigate', { path });
    return true;
  } catch {
    return false;
  }
}
