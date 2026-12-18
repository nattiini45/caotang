/**
 * The palette's shapes and fixed lists (modern-interface.md §8.9): the views, sidebar tabs and Settings sections it can go to,
 * what each item is and what running it does, the query's sources and its results, and the per-group limits. Pure types and
 * constants; the labels live in labels.ts, matching in matches.ts, item building in items.ts and the result list in
 * results.ts. Re-exported by palette-model.ts.
 */
import type { ProjectState } from '@caotang/store';
import type { KeyAction } from '../keymap.js';
import type { NewKind } from '../new-menu.js';
import type { ShellAction, ShellActionId } from '../shell-actions.js';

/** The Modern views a writer can go to (§6): Write, Board and Codex, and the two lazy views. */
export const PALETTE_VIEWS = ['editor', 'corkboard', 'codex', 'timeline', 'pictures', 'sources'] as const;
export type PaletteView = (typeof PALETTE_VIEWS)[number];

/** The sidebar's own tabs (§7.2): Binder, Findings, Activity and Trace. The codex is a view, not a tab. */
export const PALETTE_TABS = ['binder', 'findings', 'activity', 'trace'] as const;
export type PaletteTab = (typeof PALETTE_TABS)[number];

/** The Settings sections, in the dialog's order. components/shell/modern/palette.tsx checks at compile time that none is missing. */
export const PALETTE_SETTINGS_SECTIONS = [
  'providers',
  'context',
  'agent',
  'macros',
  'hooks',
  'writing',
  'coherence',
  'mcp',
  'extensions',
  'appearance',
  'data',
] as const;
export type PaletteSettingsSection = (typeof PALETTE_SETTINGS_SECTIONS)[number];

/** What running an item does. The shell maps each kind to a handler it already has (§4.3 rule 3). */
export type PaletteTarget =
  | { readonly kind: 'node'; readonly nodeId: string }
  | { readonly kind: 'codex'; readonly entryId: string }
  | { readonly kind: 'action'; readonly actionId: ShellActionId }
  | { readonly kind: 'view'; readonly view: PaletteView }
  | { readonly kind: 'tab'; readonly tab: PaletteTab }
  | { readonly kind: 'agent-logs' }
  | { readonly kind: 'scene-info' }
  | { readonly kind: 'agent' }
  | { readonly kind: 'settings'; readonly section: PaletteSettingsSection }
  | { readonly kind: 'classic' }
  /** Make a new item through the one New (app/new-menu.ts, #478). */
  | { readonly kind: 'new'; readonly newKind: NewKind }
  /** No match: the agent opens with `text` in its Intent box, not sent. */
  | { readonly kind: 'ask'; readonly text: string }
  /** A window command of the windowed desktop (window-manager.md §6.1), run by the desktop that listed it. */
  | { readonly kind: 'window'; readonly id: string };

export type PaletteGroupId = 'recent' | 'new' | 'scenes' | 'codex' | 'commands' | 'places' | 'windows' | 'settings' | 'ask';

/** What an item is, so the shell can give it an icon. */
export type PaletteIcon = 'new' | 'scene' | 'folder' | 'codex' | 'command' | 'view' | 'tab' | 'info' | 'agent' | 'settings' | 'interface' | 'window';

export interface PaletteItem {
  /** Unique within one result and safe as a DOM id suffix. */
  readonly id: string;
  readonly label: string;
  /** The quieter line: a scene's folders, a codex entry's type, a command's hint. */
  readonly detail?: string;
  readonly icon: PaletteIcon;
  readonly target: PaletteTarget;
  /** A shell action that cannot run now (Undo with nothing to undo). Listed, and Enter does nothing. */
  readonly disabled?: boolean;
  /** The chord that does the same, for the shell to name (keymap.ts `shortcutLabel`). */
  readonly shortcut?: KeyAction;
}

export interface PaletteGroup {
  readonly id: PaletteGroupId;
  readonly label: string;
  readonly items: readonly PaletteItem[];
}

export interface PaletteResults {
  readonly query: string;
  readonly groups: readonly PaletteGroup[];
  /** Every item of every group, in the order the listbox shows them: what the arrow keys walk. */
  readonly items: readonly PaletteItem[];
  /** The query found nothing, so the only item is the ask. */
  readonly noMatch: boolean;
}

/** The parts of a shell action the palette reads. */
export type PaletteAction = Pick<ShellAction, 'id' | 'label' | 'disabled'> & Partial<Pick<ShellAction, 'hint' | 'shortcut'>>;

export interface PaletteSources {
  readonly state: ProjectState;
  readonly actions: readonly PaletteAction[];
  /** The scene open in the editor, listed first among the recent ones. */
  readonly activeDocId?: string | null;
  /** A hall's order of the New kinds (#430, #482); none keeps the base order. */
  readonly newOrder?: readonly string[];
  /** The windowed desktop's window commands, in its words; none outside the desktop. Found by a query, never listed empty. */
  readonly windows?: readonly PaletteWindowCommand[];
}

/** One window command: open a kind of window, apply a preset, cycle or close (window-manager.md §6.1). */
export interface PaletteWindowCommand {
  readonly id: string;
  readonly label: string;
  /** More words that find it ("Window"), beside its label. */
  readonly words?: readonly string[];
}

/** How many of each long list one query shows; the writer narrows the query for more. */
export const PALETTE_LIMITS = { recent: 5, scenes: 8, codex: 8 } as const;
