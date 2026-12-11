/**
 * The language MODERN_HOMES (e2e/modern-homes.ts) is written in: a route is a list of steps a writer takes, each ending in something
 * they see (`see`). The steps are plain data, read by e2e/modern-walk.ts, so the table reads like modern-interface.md §7 and a test
 * can check it without a browser. Also the targets both of its columns (Modern, and Modern with Windows on) name.
 *
 * A route whose home is still being built carries `pending`: the issue that builds it. The walk marks it `test.fixme` with that
 * number, so the branch stays green and the gap stays listed; when the issue lands, the line loses `pending` and the walk holds it.
 * None is pending now: #313 closed the last gaps before Modern became the default, and e2e/unit/modern-homes.spec.ts keeps it so.
 */

/** The issue that builds a home still in flight. None is left: #313 closed the last gaps before Modern became the default. */
export type Pending = 313;

/** How the walk starts: on the projects screen, in a project with nothing in it, or in a project with one scene open. */
/** 'findings' is 'scene' with a second scene whose declared days break their order and a scan run, so it has open findings. */
/** 'draft' is 'scene' with an empty scene, The Friend, open (the demo agent drafts into it) and agent edits marked for review. */
export type Setup = 'home' | 'empty' | 'scene' | 'findings' | 'draft';

/**
 * Something on the screen. `role` with `name` (exact unless `pattern` gives a regular expression instead), or a test id, or a CSS
 * selector; `within` narrows it to inside another target.
 */
export interface Target {
  readonly role?: string;
  readonly name?: string;
  readonly pattern?: string;
  readonly testId?: string;
  readonly css?: string;
  readonly within?: Target;
}

export type Step =
  /** Opens **⋯** (the top ornament's More) and runs one of its items; `download` waits for the file it saves. */
  | { readonly more: string; readonly download?: true }
  /** Opens the palette with Ctrl+K (Cmd+K), types `query`, and runs the option whose label is `option` (the query when left out). */
  | { readonly palette: string; readonly option?: string; readonly download?: true }
  /** Opens the palette, types `offers`, and sees an option with that label (and that detail, when given); Escape closes it. */
  | { readonly offers: string; readonly detail?: string }
  /** Opens **⋯** and sees an item named `menuHas`; Escape closes it. */
  | { readonly menuHas: string }
  /** Presses a chord, after clicking `on` (or focusing `focus`) when given, so the chord lands where a writer would be. */
  | { readonly press: string; readonly on?: Target; readonly focus?: Target }
  /** Clicks something; `right` opens its context menu. */
  | { readonly click: Target; readonly right?: boolean }
  /** Types into what has focus. */
  | { readonly type: string }
  /** Shows the binder: Manuscript in the tab bar opens the sidebar on it (#307); nothing when it is open already. */
  | { readonly binder: true }
  /** Sizes the window as a writer narrows it (a phone, half a screen): below 960 px Modern takes its narrow layout (§13, #312). */
  | { readonly viewport: { readonly width: number; readonly height: number } }
  /** Sets something up a route needs that no control shows by itself. */
  | { readonly provoke: 'storage-banner' | 'deleted-scene' | 'screenplay' | 'storyboard' | 'dialogue' | 'stale-tab' | 'draft' | 'marked-change' }
  /** Opens the windowed desktop's **Start** (window-manager.md §4) and chooses the item named `start`. */
  | { readonly start: string }
  /** Expects a target: visible (default), focused, or gone. */
  | { readonly see: Target; readonly focused?: boolean; readonly gone?: boolean };

export interface Route {
  /** What the route is, in a few words: the test's title after the row's. */
  readonly via: string;
  readonly steps: readonly Step[];
  readonly pending?: Pending;
  /** Why it is pending, or what is missing, for the fixme's reason. */
  readonly why?: string;
  /** Only in Chromium (a File System Access route). */
  readonly chromiumOnly?: boolean;
  /** The setup this route starts from, when it is not its home's (a route that needs open findings). */
  readonly setup?: Setup;
}

export interface Home {
  /** A stable id, unique in the table. */
  readonly id: string;
  /** The §7 table the row is in. */
  readonly section: '7.1' | '7.2' | '7.3' | '7.4' | '7.5' | '7.6' | '7.7';
  /** The Classic surface, as §7 names it. */
  readonly classic: string;
  /** Its Modern home, as §7 names it. */
  readonly modern: string;
  /** The shell action (app/shell-actions.ts) the row is, if it is one. */
  readonly action?: string;
  /** The chords (app/keymap.ts `KeyAction`) the row covers. */
  readonly keys?: readonly string[];
  readonly setup: Setup;
  readonly routes: readonly Route[];
}

/** The scene the `scene` setup opens. */
export const SCENE = 'The Landing';

export const see = (target: Target, extra: { focused?: boolean; gone?: boolean } = {}): Step => ({ see: target, ...extra });

/** A shell action run from the palette, ending at what it opens. */
export const paletteRoute = (label: string, opens: Target): Route => ({ via: `palette › ${label}`, steps: [{ palette: label }, see(opens)] });

// ---- Targets both columns name. ----

export const projects: Target = { role: 'heading', name: 'Projects in this browser' };
export const settings: Target = { testId: 'settings' };
export const binderTree: Target = { role: 'tree', name: 'Binder' };
export const palette: Target = { role: 'dialog', name: 'Search and commands' };
export const projectDialog: Target = { role: 'dialog', name: 'Project' };
export const skillsDialog: Target = { role: 'dialog', name: 'Skills' };
export const instructionsDialog: Target = { role: 'dialog', name: 'Agent instructions' };
export const exportDialog: Target = { role: 'dialog', name: 'Export' };
export const deleteConfirm: Target = { role: 'dialog', name: `Delete “${SCENE}”?` };
export const staleNotice: Target = { role: 'dialog', name: 'This project is open in another tab' };
export const fountainSource: Target = { role: 'textbox', name: 'Fountain source' };
export const untitledComic: Target = { role: 'treeitem', pattern: 'Untitled comic' };

export const dark: Target = { css: "html[data-theme='dark']" };
export const classicShell: Target = { css: "html[data-shell='classic']" };
export const darkByPalette = paletteRoute('Dark theme', dark);
export const classicByPalette = paletteRoute('Switch to the Classic interface', classicShell);

/** The palette offers each of Settings' ten sections by its name. */
export const settingsSections: Route = {
  via: 'palette › each of the ten sections by name',
  steps: ['Providers', 'Context', 'Agent', 'Macros', 'Hooks', 'Writing', 'Coherence', 'MCP & tools', 'Appearance', 'Data'].map((section): Step => ({ offers: section, detail: 'Settings' })),
};
