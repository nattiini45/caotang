import type { MenuItemConstructorOptions } from 'electron';

import type { NativeArrangement, NativeCommand, NativeDesktop, NativeLabels, NativePlace, NativePlaceCommand } from './os-contract.cjs';

/**
 * The native menu, as a plain template (desktop.md §Native menus). Pure: it reads the platform, the page's labels and whether a
 * project is open, and it decides nothing else. The main process builds it into a `Menu` and hangs one click on each item whose
 * id is `command:<id>`; a spec can read the same template without a window.
 *
 * ## No menu item is given a shortcut the page owns
 *
 * The page's keymap is the one authority for its chords (keymap.ts), and a registered menu accelerator is delivered **before**
 * the page: a writer pressing Ctrl+Z inside a field would lose the field's own undo to the app-wide one. So a chord the page
 * handles is never registered. On Windows and Linux the chord is still *shown* beside the item, because Electron can display an
 * accelerator it does not register (`registerAccelerator: false`); on macOS a key equivalent cannot be displayed without being
 * registered, so those items carry no chord there and the toolbar's hint stays the place the chord is named.
 *
 * A menu item is given a registered accelerator only for a chord the page does not claim at all: Ctrl+O for a folder, Ctrl+, for
 * Settings, the window's own Ctrl+W, Ctrl+Q, and the direct navigation on CmdOrCtrl+1–8 (#492), which a browser keeps for its tabs
 * and the page therefore never claims.
 */

/** The direct navigation's places, in menu and chord order: CmdOrCtrl+1 to 8 (os-contract.cts, #492). */
const NATIVE_PLACES = ['write', 'board', 'timeline', 'codex', 'pictures', 'binder', 'findings', 'activity'] as const satisfies readonly NativePlace[];
/** The actions a `command:<id>` item can ask for. One per `NativeCommand` the menu sends. */
const MENU_COMMANDS = [
  'new-project', 'open-folder', 'compile', 'export-bundle', 'settings', 'undo', 'focus-mode',
  ...NATIVE_PLACES.map((place): NativePlaceCommand => `go-${place}`),
] as const;
type MenuCommand = (typeof MENU_COMMANDS)[number];
const NATIVE_ARRANGEMENTS = ['side-by-side', 'three-columns', 'grid', 'write-agent'] as const satisfies readonly NativeArrangement[];

const isOneOf = <T extends string,>(values: readonly T[], value: unknown): value is T => (values as readonly unknown[]).includes(value);

/**
 * The windowed desktop's part of a published state, as far as the shell trusts it: strings only, at most 64 windows, known arrangements.
 * Anything else is left out rather than drawn, so a page that publishes nonsense gets the menu it had.
 */
export function readDesktop(value: unknown): NativeDesktop | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { windows, arrangements, windowMenu } = value as Record<string, unknown>;
  if (!Array.isArray(windows) || !Array.isArray(arrangements) || typeof windowMenu !== 'string') return undefined;
  const text = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 200;
  return {
    windowMenu,
    windows: windows
      .filter((w): w is { id: string; title: string; focused: unknown } => typeof w === 'object' && w !== null && text(w.id) && text(w.title))
      .slice(0, 64)
      .map((w) => ({ id: w.id, title: w.title, focused: w.focused === true })),
    arrangements: arrangements
      .filter((a): a is { preset: NativeArrangement; label: string } => typeof a === 'object' && a !== null && isOneOf(NATIVE_ARRANGEMENTS, a.preset) && text(a.label))
      .map((a) => ({ preset: a.preset, label: a.label })),
  };
}

/** `window-menu` opens the front window's menu; the other command ids are `<prefix>:<rest>`, read back by this table. */
const WINDOW_MENU = 'window-menu';
const ITEM_COMMANDS = new Map<string, (rest: string) => NativeCommand | null>([
  // `command:<id>`: the action the page itself names.
  ['command', (rest) => isOneOf(MENU_COMMANDS, rest) ? { kind: rest } : null],
  // `window:<id>` brings a window of the windowed desktop forward, and `arrange:<preset>` arranges it.
  ['window', (id) => ({ kind: 'focus-window', id })],
  ['arrange', (preset) => isOneOf(NATIVE_ARRANGEMENTS, preset) ? { kind: 'arrange', preset } : null],
]);

/** The command a menu item sends, read back from its id so the main process can hang the click on it; `null` for any other item. */
export function commandOf({ id }: { readonly id?: string }): NativeCommand | null {
  if (id === WINDOW_MENU) return { kind: 'window-menu' };
  const colon = id?.indexOf(':') ?? -1;
  if (id === undefined || colon < 0) return null;
  return ITEM_COMMANDS.get(id.slice(0, colon))?.(id.slice(colon + 1)) ?? null;
}

/**
 * The windowed desktop's items (window-manager.md §10, W-6): its window menu, the arrangements, then one radio item per window, the one
 * in front checked: choosing the window already in front leaves it checked. Alt+Space is registered for the window menu off macOS: the
 * page claims only Ctrl+Alt+Space, and Alt+Space is the window menu's chord on Windows and Linux.
 */
function desktopItems(platform: NodeJS.Platform, desktop: NativeDesktop | undefined): MenuItemConstructorOptions[] {
  if (desktop === undefined || desktop.windows.length === 0) return [];
  return [
    { type: 'separator' },
    { id: WINDOW_MENU, label: desktop.windowMenu, ...(platform === 'darwin' ? {} : { accelerator: 'Alt+Space' }) },
    { type: 'separator' },
    ...desktop.arrangements.map((a): MenuItemConstructorOptions => ({ id: `arrange:${a.preset}`, label: a.label, enabled: desktop.windows.length > 1 })),
    { type: 'separator' },
    ...desktop.windows.map((w): MenuItemConstructorOptions => ({ id: `window:${w.id}`, label: w.title, type: 'radio', checked: w.focused })),
  ];
}

export interface MenuFacts {
  readonly platform: NodeJS.Platform;
  readonly labels: NativeLabels;
  /** The application's own name, for the macOS application menu, which is titled with it. */
  readonly appName: string;
  /** Whether a project is open: the project's own actions are offered only then, and the projects' only when none is. */
  readonly project: boolean;
  readonly openAccount?: () => void;
  readonly accountLabel?: string;
  /** The windowed desktop's windows and arrangements while it is on screen; the Window menu lists them. */
  readonly desktop?: NativeDesktop;
}

/** An item that sends a command. It has no label of its own: the page's label is put on it, so the words are the page's. */
function command(id: MenuCommand, label: string, extra: Partial<MenuItemConstructorOptions> = {}): MenuItemConstructorOptions {
  return { id: `command:${id}`, label, ...extra };
}

/**
 * A chord the page owns, displayed but not registered. On macOS neither is possible, so the item carries nothing: `undefined`
 * keys are dropped by Electron, and the object is kept free of them here so a template read in a spec says the same thing the
 * menu does.
 */
function shownChord(platform: NodeJS.Platform, accelerator: string): Partial<MenuItemConstructorOptions> {
  return platform === 'darwin' ? {} : { accelerator, registerAccelerator: false };
}

export function menuTemplate({ platform, labels, appName, project, openAccount, accountLabel, desktop }: MenuFacts): MenuItemConstructorOptions[] {
  const mac = platform === 'darwin';
  // Direct navigation, registered: the page claims no CmdOrCtrl+digit, because a browser keeps those for its tabs (#492).
  const placeLabels = labels.places;
  const places: MenuItemConstructorOptions[] = placeLabels === undefined ? [] : [
    ...NATIVE_PLACES.flatMap((place, index): MenuItemConstructorOptions[] => [
      ...(place === 'binder' ? [{ type: 'separator' as const }] : []),
      command(`go-${place}`, placeLabels[place], { accelerator: `CmdOrCtrl+${index + 1}`, enabled: project }),
    ]),
    { type: 'separator' },
  ];
  const file: MenuItemConstructorOptions = {
    label: labels.file,
    submenu: [
      // Not Ctrl+N: the page's Ctrl+N makes a new document, and this makes a new project (keymap.ts).
      command('new-project', labels.newProject, { enabled: !project }),
      command('open-folder', labels.openFolder, { accelerator: 'CmdOrCtrl+O', enabled: !project }),
      ...(openAccount && accountLabel ? [{ id: 'account-projects', label: accountLabel, click: openAccount }] : []),
      { type: 'separator' },
      command('compile', labels.compile, { enabled: project }),
      command('export-bundle', labels.exportBundle, { enabled: project }),
      { type: 'separator' },
      // Settings lives in the application menu on macOS, where Cmd+, belongs.
      ...(mac ? [] : [command('settings', labels.settings, { accelerator: 'CmdOrCtrl+,' })]),
      ...(mac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const, label: labels.quit, accelerator: 'Ctrl+Q' }]),
    ],
  };
  // macOS needs an Edit menu for the clipboard's own chords; Windows and Linux take them from Chromium without one, so the only
  // app action there is Undo, which the toolbar already offers.
  const edit: MenuItemConstructorOptions[] = mac
    ? [{
        label: labels.edit,
        submenu: [
          // A command rather than the `undo` role: the page's undo is the app's, and the role would undo the web contents.
          command('undo', labels.undo, { enabled: project }),
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      }]
    : [];
  // macOS's application menu, written out rather than taken from the `appMenu` role: the role carries Electron's English items and no
  // Settings, while Cmd+, is exactly where a Mac user looks for it.
  const app: MenuItemConstructorOptions[] = mac
    ? [{
        label: appName,
        submenu: [
          { role: 'about', label: labels.about },
          { type: 'separator' },
          command('settings', labels.settings, { accelerator: 'CmdOrCtrl+,' }),
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit', label: labels.quit },
        ],
      }]
    : [];
  return [
    ...app,
    file,
    ...edit,
    {
      label: labels.view,
      submenu: [
        ...places,
        command('focus-mode', labels.focusMode, shownChord(platform, 'CmdOrCtrl+Shift+F')),
        { type: 'separator' },
        { role: 'togglefullscreen', label: labels.fullScreen },
      ],
    },
    {
      label: labels.window,
      submenu: [
        { role: 'minimize', label: labels.minimize },
        { role: 'close', label: labels.closeWindow },
        ...desktopItems(platform, desktop),
      ],
    },
    ...(mac ? [] : [{ label: labels.help, submenu: [{ role: 'about' as const, label: labels.about }] }]),
  ];
}
