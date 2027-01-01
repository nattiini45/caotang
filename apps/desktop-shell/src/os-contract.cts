import type { AccountProjects } from './account-contract.cjs';
import type { NativeFolder } from './folder-contract.cjs';

export type { AccountProjects } from './account-contract.cjs';

/**
 * What the native menu, a `caotang://` link or the operating system can ask the studio to do (desktop.md §Native menus,
 * §Deep links and folder handoff). The shell decides what it is allowed to hand over; the page decides what the words are and
 * what the action does, so no sentence and no path crosses this boundary.
 */
export type NativeCommand =
  /** The projects list is showing: put the cursor in the new project's name. */
  | { readonly kind: 'new-project' }
  /** The projects list is showing: the studio's own folder picker, then that folder. */
  | { readonly kind: 'open-folder' }
  | { readonly kind: 'compile' }
  | { readonly kind: 'export-bundle' }
  | { readonly kind: 'settings' }
  | { readonly kind: 'undo' }
  | { readonly kind: 'focus-mode' }
  /** The desktop app's direct navigation (#492): a view, or a sidebar panel. */
  | { readonly kind: NativePlaceCommand }
  /** The native **Window** menu's in-app items (window-manager.md §10, W-6): bring a window forward, arrange, or open the front window's menu. */
  | { readonly kind: 'focus-window'; readonly id: string }
  | { readonly kind: 'arrange'; readonly preset: NativeArrangement }
  | { readonly kind: 'window-menu' }
  /** A folder the shell has already granted, from a link or from the operating system. */
  | { readonly kind: 'open-project'; readonly folder: NativeFolder }
  /**
   * Something outside asked for a project this build will not open. The shell names what it refused and never why in its own
   * words: the page holds the sentence (i18n.md).
   */
  | { readonly kind: 'refused'; readonly reason: NativeRefusal };

/**
 * The places the desktop app's menu goes to directly, in menu and chord order: the five views on CmdOrCtrl+1–5, then the Binder,
 * Findings and the last agent log on CmdOrCtrl+6–8 (desktop.md §Native menus, #492). A browser keeps these chords for its tabs, so
 * only the native host offers them.
 */
export type NativePlace = 'write' | 'board' | 'timeline' | 'codex' | 'pictures' | 'binder' | 'findings' | 'activity';
export type NativePlaceCommand = `go-${NativePlace}`;

/** The arrangements the windowed desktop offers in the native Window menu, in its order (window-manager.md §5.5). */
export type NativeArrangement = 'side-by-side' | 'three-columns' | 'grid' | 'write-agent';

/**
 * The windowed desktop's part of the native Window menu (window-manager.md §10): its windows in taskbar order with the one in front, the
 * arrangements' words and the window menu's. Published only while the desktop is on screen; the words are the page's.
 */
export interface NativeDesktop {
  readonly windows: readonly { readonly id: string; readonly title: string; readonly focused: boolean }[];
  readonly arrangements: readonly { readonly preset: NativeArrangement; readonly label: string }[];
  readonly windowMenu: string;
}

/** The reasons a link or an operating-system folder is refused. Each is a sentence in the page's catalogue. */
export type NativeRefusal =
  /** A `caotang://` address that is not `caotang://project/<id>`. */
  | 'link-route'
  /** `caotang://project/<id>` naming a folder this profile does not have. */
  | 'link-unknown'
  /** A folder the operating system handed over that holds no `caotang.json`. */
  | 'folder-not-a-project'
  /** A folder the operating system handed over that cannot be read or is not a folder. */
  | 'folder-unreadable';

/** The window's own state, as the studio reads it: closed to the tray still counts as running for scheduled tasks. */
export type NativeWindowState = 'visible' | 'hidden-to-tray';

/** What the studio publishes so the shell can draw its menu and its tray in the writer's language. */
export interface NativeLabels {
  readonly file: string;
  readonly edit: string;
  readonly view: string;
  readonly window: string;
  readonly help: string;
  readonly newProject: string;
  readonly openFolder: string;
  readonly compile: string;
  readonly exportBundle: string;
  readonly undo: string;
  readonly settings: string;
  readonly focusMode: string;
  /** The direct navigation items' words. A page from an earlier build has none, and the menu then offers none. */
  readonly places?: Readonly<Record<NativePlace, string>>;
  readonly fullScreen: string;
  readonly minimize: string;
  readonly closeWindow: string;
  readonly quit: string;
  readonly about: string;
  readonly trayOpen: string;
  readonly trayQuit: string;
}

/** The shell's state the page keeps current: the words on the menu and the tray, and the tray's one line about the studio. */
export interface NativeShellState {
  readonly labels: NativeLabels;
  /** What the tray's status line says: the project open and whether task runs carry on. Written by the page. */
  readonly status: string;
  /** Whether a project is open, so the menu offers the project's own actions only then. */
  readonly project: boolean;
  readonly trayNotice?: string;
  /** The windowed desktop's windows and arrangements, while it is on screen. */
  readonly desktop?: NativeDesktop;
}

/**
 * What became of a save. `invalid` is a request no host will ever write (a name that is a path, an empty file);
 * `too-large` is a file this host cannot hold or stage, which trying again cannot fix; `unavailable` is a host that
 * could not write it just now. The Android app answers `too-large` for a file past its staging limit (mobile.md §6.2).
 */
export type SaveReply =
  | { readonly ok: true; readonly value: { readonly saved: boolean } }
  | { readonly ok: false; readonly error: 'invalid' | 'too-large' | 'unavailable' };

/** A file the studio asks the operating system to save: the bytes exactly as the exporter made them, and the name to offer. */
export interface SaveRequest {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export interface NativeOsBridge {
  /** The zone the operating system reports, read-only (goals-progress A3). */
  timeZone(): Promise<string>;
  /** The native Save dialog, then one atomic write. `saved: false` means the writer cancelled and nothing was written. */
  saveFile(request: SaveRequest): Promise<SaveReply>;
  /**
   * Whether a page in this host writes a file through its own download path (a `blob:` address on a link). Absent or
   * `true` in the desktop shell and in every browser, where the download works; `false` in a host that has no download —
   * the Android app's WebView (mobile.md §6.2) — so the studio asks `saveFile` for a file it would otherwise download.
   */
  readonly downloadsFiles?: boolean;
  /**
   * Whether a page in this host may open a folder with the browser's own directory picker (`showDirectoryPicker`). Absent
   * or `true` in the desktop shell and in every browser, where the picker works; `false` in a host whose WebView has no
   * folder picker — the Android app (mobile.md §3.2) — so the studio offers no folder projects rather than a button that
   * does nothing.
   */
  readonly folderPicker?: boolean;
  /**
   * Whether this host can hold its window in a system tray when the window is closed. Absent or `true` in the desktop
   * shell (version 7 and later), which has one; `false` in a host with no tray and no window to close — the Android app
   * (mobile.md §3.2) — so the studio offers no tray setting rather than a switch that does nothing.
   */
  readonly tray?: boolean;
  /** The commands that arrived before this page was listening, oldest first. Each is delivered once. */
  takeCommands(): Promise<readonly NativeCommand[]>;
  onCommand(listener: (command: NativeCommand) => void): () => void;
  publish(state: NativeShellState): Promise<void>;
  windowState(): Promise<NativeWindowState>;
  onWindowState(listener: (state: NativeWindowState) => void): () => void;
  /** Names and ids of the signed-in account's projects, never a key (desktop.md §Account connector). Version 8. */
  accountProjects(): Promise<AccountProjects>;
  onAccountProjects(listener: (projects: AccountProjects) => void): () => void;
  /** Shows the account window, on this project when one is named. */
  openAccount(projectId?: string): Promise<void>;
}
