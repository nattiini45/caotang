/**
 * What the palette lists besides the project's own scenes and codex entries: the shell actions and the way back to Classic, the
 * one New, the views, sidebar tabs and places, the windowed desktop's window commands, and the Settings sections. Each builder
 * returns searchable candidates: the item and the words it is matched by. Part of the palette model (palette-model.ts).
 */
import { t } from '@lingui/core/macro';
import { newGroups } from '../new-menu.js';
import { paletteGroupLabel, paletteSettingsLabel, paletteTabLabel, paletteViewLabel } from './labels.js';
import { actionDetail } from './matches.js';
import { PALETTE_SETTINGS_SECTIONS, PALETTE_TABS, PALETTE_VIEWS, type PaletteAction, type PaletteItem, type PaletteWindowCommand } from './types.js';

/* lingui-set comment="The Modern interface's search and commands palette (Ctrl+K). A group heading, an item, or the line under an item." */

export function actionItem(action: PaletteAction): PaletteItem {
  const detail = actionDetail(action);
  return {
    id: `action-${action.id}`,
    label: action.label,
    ...(detail === undefined ? {} : { detail }),
    icon: 'command',
    target: { kind: 'action', actionId: action.id },
    ...(action.disabled ? { disabled: true } : {}),
    ...(action.shortcut === undefined ? {} : { shortcut: action.shortcut }),
  };
}

/** The shell actions, then the way back to Classic. */
export function commandItems(actions: readonly PaletteAction[]): Searchable[] {
  return [
    ...actions.map((action) => ({ item: actionItem(action), words: [action.label] })),
    {
      item: { id: 'classic', label: t`Switch to the Classic interface`, icon: 'interface', target: { kind: 'classic' } },
      words: [t`Switch to the Classic interface`, t`Interface`],
    },
  ];
}

/** Everything the one New makes (#478), in the hall's order, each found by its name or by "New". */
export function newItems(order?: readonly string[]): Searchable[] {
  const word = t`New`;
  return newGroups(order)
    .flatMap((group) => group.entries)
    .map((entry) => ({
      item: { id: `new-${entry.kind}`, label: entry.label, detail: entry.detail, icon: 'new' as const, target: { kind: 'new' as const, newKind: entry.kind } },
      words: [entry.label, word],
    }));
}

/** The views, each a place to go. */
export function viewItems(): Searchable[] {
  const view = t`View`;
  return PALETTE_VIEWS.map((id) => ({
    item: { id: `view-${id}`, label: paletteViewLabel(id), detail: view, icon: 'view' as const, target: { kind: 'view' as const, view: id } },
    words: [paletteViewLabel(id), view],
  }));
}

/** The views, the sidebar's tabs, Scene info and the agent. */
export function placeItems(): Searchable[] {
  const sidebar = t`Sidebar`;
  return [
    ...viewItems(),
    { item: { id: 'agent-logs', label: t`Agent`, detail: sidebar, icon: 'tab' as const, target: { kind: 'agent-logs' as const } }, words: [t`Agent`, sidebar] },
    ...PALETTE_TABS.map((id) => ({
      item: { id: `tab-${id}`, label: paletteTabLabel(id), detail: sidebar, icon: 'tab' as const, target: { kind: 'tab' as const, tab: id } },
      words: [paletteTabLabel(id), sidebar],
    })),
    { item: { id: 'scene-info', label: t`Scene info`, icon: 'info', target: { kind: 'scene-info' } }, words: [t`Scene info`] },
    { item: { id: 'agent', label: t`Ask the agent`, icon: 'agent', target: { kind: 'agent' } }, words: [t`Ask the agent`, t`Agent`] },
  ];
}

export function windowItems(commands: readonly PaletteWindowCommand[]): Searchable[] {
  const detail = paletteGroupLabel('windows');
  return commands.map((command) => ({
    item: { id: `window-${command.id}`, label: command.label, detail, icon: 'window' as const, target: { kind: 'window' as const, id: command.id } },
    words: [command.label, detail, ...(command.words ?? [])],
  }));
}

export function settingsItems(): Searchable[] {
  const settings = paletteGroupLabel('settings');
  return PALETTE_SETTINGS_SECTIONS.map((section) => ({
    item: { id: `settings-${section}`, label: paletteSettingsLabel(section), detail: settings, icon: 'settings', target: { kind: 'settings', section } },
    words: [paletteSettingsLabel(section), settings],
  }));
}

export interface Searchable {
  readonly item: PaletteItem;
  /** What the query is matched against: the label first, then the words that place it ("Settings", "View"). */
  readonly words: readonly string[];
}
