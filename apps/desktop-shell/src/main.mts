import { readFileSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, BrowserWindow, dialog, net, protocol, screen, session } from 'electron';

import { ACCOUNT_ORIGIN, registerAccountWindow, type AccountHost } from './account-window.mjs';
import { isWebAppFile } from './app-protocol.mjs';
import { registerEgressIpc } from './egress.mjs';
import { registerFolderIpc } from './folders.mjs';
import { registerMcpIpc, type McpHost } from './mcp.mjs';
import { registerStdioIpc, type StdioHost } from './stdio.mjs';
import { registerOsIpc, type OsIntegration } from './os.mjs';
import { openKeyVault, registerVaultIpc } from './vault.mjs';
import { sandboxedWindow } from './window-options.mjs';
const ORIGIN = 'app://caotang';
const ENTRY = `${ORIGIN}/`;
const BUILD = resolve(import.meta.dirname, '../../desktop/dist');
const ACCOUNT_BUILD = resolve(import.meta.dirname, '../../desktop/dist-account');
/** The studio's policy, directive by directive, in the order the header lists them. */
const CSP = {
  'default-src': "'self'",
  'script-src': "'self'",
  'style-src': "'self'",
  'img-src': "'self' data: blob:",
  'font-src': "'self' data:",
  'connect-src': "'self' https: wss: http: ws:",
  'worker-src': "'self'",
  'frame-src': "'none'",
  'frame-ancestors': "'none'",
  'object-src': "'none'",
  'base-uri': "'none'",
  'form-action': "'none'",
};

/**
 * The policy a served file carries. The account documents reach only their own origin; the account page may frame the studio it
 * hosts, which may be framed only by it, and the key-derivation worker may compile its WebAssembly.
 */
function policyFor(account: boolean, path: string): string {
  const directives: Record<string, string> = account ? {
    ...CSP,
    'connect-src': "'self'",
    ...(path === 'account/index.html' ? { 'frame-src': "'self'" } : {}),
    ...(path === 'account/studio.html' ? { 'frame-ancestors': ACCOUNT_ORIGIN } : {}),
    ...(/^assets\/kdf-worker-[A-Za-z0-9_-]+\.js$/.test(path) ? { 'script-src': "'self' 'wasm-unsafe-eval'" } : {}),
  } : CSP;
  return Object.entries(directives).map(([name, value]) => `${name} ${value}`).join('; ');
}

protocol.registerSchemesAsPrivileged([{
  scheme: 'app',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);

/** The one window. Closing it hides it to the tray while the tray exists, so the same window is what comes back. */
let mainWindow: BrowserWindow | null = null;
/** Set while the app is ending, so the close that ends it is not turned into a hide. */
let quitting = false;
let accountHost: AccountHost | null = null;
let os: OsIntegration | null = null;
/** The local-process tool servers this run started, so quitting kills every child. */
let localTools: StdioHost | null = null;
/** Set once quitting has begun and the local tools are being closed, so the quit after that is not held again. */
let localToolsClosed = false;
/** What the system handed this launch before the integration existed, in order: macOS delivers a link or a folder that opened the app before it is ready. */
const early: string[] = [];

async function serveBuild(): Promise<void> {
  void globalThis.Request;
  const root = await realpath(BUILD);
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    const account = url.host === 'account';
    if ((!account && url.host !== 'caotang') || url.username || url.password || request.method !== 'GET') {
      return new Response(null, { status: 404 });
    }
    const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const document = account ? /^(?:account\/index|account\/studio)\.html$/ : /^index\.html$/;
    // The web build's installable-app files: index.html links the manifest, so serving them keeps that link from 404ing here.
    const webAppFile = !account && isWebAppFile(path);
    if (!document.test(path) && !webAppFile && !/^(?:THIRD-PARTY-NOTICES\.md|assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)$/.test(path)) {
      return new Response(null, { status: 404 });
    }
    try {
      const build = account ? await realpath(ACCOUNT_BUILD) : root;
      const file = await realpath(resolve(build, path));
      const fromRoot = relative(build, file);
      if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith(`..${sep}`)) {
        return new Response(null, { status: 404 });
      }
      const response = await net.fetch(pathToFileURL(file).href);
      const headers = new Headers(response.headers);
      headers.set('Content-Security-Policy', policyFor(account, path));
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

async function openWindow(): Promise<void> {
  const statePath = join(app.getPath('userData'), 'window.json');
  const { width: availableWidth, height: availableHeight } = screen.getPrimaryDisplay().workAreaSize;
  let state: { width?: unknown; height?: unknown; maximized?: unknown; trayNoticeSeen?: unknown };
  try {
    const saved: unknown = JSON.parse(readFileSync(statePath, 'utf8'));
    state = saved && typeof saved === 'object' ? saved : {};
  } catch {
    state = {};
  }
  const window = new BrowserWindow({
    width: Math.min(availableWidth, Number.isInteger(state.width) ? Math.max(480, Number(state.width)) : 1280),
    height: Math.min(availableHeight, Number.isInteger(state.height) ? Math.max(360, Number(state.height)) : 850),
    webPreferences: sandboxedWindow(join(import.meta.dirname, 'preload.cjs')),
  });
  mainWindow = window;
  let trayNoticeSeen = state.trayNoticeSeen === true;
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
  window.webContents.on('will-redirect', (event) => event.preventDefault());
  if (state.maximized === true) window.maximize();
  window.on('show', () => {
    os?.setWindowState('visible');
  });
  window.on('close', (event) => {
    const trayNotice = quitting ? undefined : os?.trayNotice();
    if (trayNotice !== undefined && !trayNoticeSeen) {
      dialog.showMessageBoxSync(window, { type: 'info', title: app.name, message: trayNotice });
      trayNoticeSeen = true;
    }
    const { width, height } = window.getNormalBounds();
    try {
      writeFileSync(statePath, JSON.stringify({ width, height, maximized: window.isMaximized(), trayNoticeSeen }));
    } catch (error) {
      console.warn('Could not save window size.', error);
    }
    if (trayNotice === undefined) return;
    event.preventDefault();
    window.hide();
    os?.setWindowState('hidden-to-tray');
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
    accountHost?.closeIfHidden();
  });
  await window.loadURL(ENTRY);
}

/** Brings the one window back, opening it if it has gone. */
function showWindow(): void {
  // Held before the app is ready: the window `start` is about to open is the one to show, and a second one would be wrong.
  if (!app.isReady()) return;
  const window = mainWindow;
  if (window === null || window.isDestroyed()) {
    void openWindow().catch(fail);
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  os?.setWindowState('visible');
}

/**
 * Delivers what the system handed this launch or this moment: `caotang://` links and folders ("open with"), and nothing else. On
 * macOS a link arrives through `open-url` and a folder through `open-file`; on Windows and Linux both are arguments, so this is
 * where the second instance's are handed on too.
 */
function deliverAll(evidence: readonly string[]): void {
  // Before `start` has registered the integration, a delivery is held rather than dropped: on macOS `open-url` and `open-file` arrive
  // while the app is still starting, and a link that quit the app by doing nothing is the one failure a writer cannot diagnose.
  if (os === null) {
    early.push(...evidence);
    return;
  }
  for (const argument of evidence) void os.deliver(argument);
}

async function start(): Promise<void> {
  await serveBuild();
  // The folder channels ask whether a lock is the server this app starts, and that server is registered after them because it needs
  // the folder grant they own: this box holds its handle, and the check reads it when a file is written, long after both are set up.
  const host: { mcp?: McpHost } = {};
  const folders = await registerFolderIpc(app.getPath('userData'), ENTRY, { ownWriter: () => host.mcp?.writerPid() });
  const keys = await openKeyVault(app.getPath('userData'));
  const account = await registerAccountWindow(() => quitting, () => mainWindow !== null);
  accountHost = account;
  // Each stored key's address is part of the vault's own record, written with the secret in one turn, so the page may use a key
  // and can never say where one goes (#864). Both channel sets share the one vault, and a request and a save take turns through it.
  registerVaultIpc(ENTRY, keys);
  registerEgressIpc(ENTRY, keys);
  // The project's own MCP server: the bundle beside this one, the folder grant the writer already gave, and the pause a save takes.
  host.mcp = registerMcpIpc({ entryUrl: ENTRY, bundle: resolve(import.meta.dirname, 'mcp/caotang-mcp.mjs'), rootOf: (id) => folders.rootOf(id) });
  // Local-process (stdio) tool servers: the writer allows each command in a native dialog, and quitting kills every child.
  localTools = registerStdioIpc({ entryUrl: ENTRY, window: () => mainWindow, userDataDir: app.getPath('userData') });
  os = registerOsIpc({
    entryUrl: ENTRY,
    own: [process.execPath, app.getAppPath()],
    folders,
    window: () => mainWindow,
    show: showWindow,
    account,
    quit: () => {
      quitting = true;
      app.quit();
    },
  });
  // The packages register the scheme for an installed app (`electron-builder.yml`'s `protocols`); this asks the running system to
  // point the scheme at this build as well, and only a packaged build asks: a development shell must not take the scheme over.
  if (app.isPackaged) app.setAsDefaultProtocolClient('caotang');
  // A link that launched the app is in this process's own arguments, and one that arrived while it was starting is in `early`: both
  // are queued inside the integration until the page asks for them.
  deliverAll(process.argv.slice(1));
  deliverAll(early.splice(0));
  const allowed = (permission: string): boolean => permission === 'clipboard-sanitized-write';
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin) => (
    contents?.getURL() === ENTRY && origin === ORIGIN && allowed(permission)
  ));
  session.defaultSession.setPermissionRequestHandler((contents, permission, grant, details) => {
    grant(contents.getURL() === ENTRY && details.requestingUrl === ENTRY && allowed(permission));
  });
  await openWindow();
  account.start();
  app.on('activate', () => {
    showWindow();
  });
}

function fail(error: unknown): void {
  console.error('Could not open the Caotang web build. Run pnpm build from the repository root first.', error);
  app.exit(1);
}

// Heard before the app is ready, which is when macOS delivers them: the window may not exist yet, and a command waits for the page.
const handedOn = (event: Electron.Event, argument: string): void => {
  event.preventDefault();
  showWindow();
  deliverAll([argument]);
};
app.on('open-url', handedOn);
app.on('open-file', handedOn);

if (app.commandLine.hasSwitch('no-sandbox')) {
  console.error('Caotang for desktop requires the Chromium sandbox.');
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('before-quit', (event) => {
    quitting = true;
    if (localToolsClosed || localTools === null) return;
    localToolsClosed = true;
    event.preventDefault();
    void localTools.closeAll().finally(() => {
      app.quit();
    });
  });
  app.on('second-instance', (_event, argv) => {
    showWindow();
    deliverAll(argv.slice(1));
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  void app.whenReady().then(start).catch(fail);
}
