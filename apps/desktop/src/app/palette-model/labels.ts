/**
 * The palette's translated words: one label table for each fixed list (groups, views, sidebar tabs, Settings sections) and the
 * reader of each. Part of the palette model (palette-model.ts); the list ids live in types.ts.
 */
import { i18n, type MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import type { PaletteGroupId, PaletteSettingsSection, PaletteTab, PaletteView } from './types.js';

/* lingui-set comment="The Modern interface's search and commands palette (Ctrl+K). A group heading, an item, or the line under an item." */

const GROUP_LABELS = {
  recent: msg`Recent scenes`,
  new: msg`New`,
  scenes: msg`Scenes and folders`,
  codex: msg`Codex`,
  commands: msg`Commands`,
  places: msg`Go to`,
  windows: msg`Windows`,
  settings: msg`Settings`,
  ask: msg`Agent`,
} satisfies Readonly<Record<PaletteGroupId, MessageDescriptor>>;

const VIEW_LABELS = {
  editor: msg`Write`,
  corkboard: msg`Board`,
  codex: msg`Codex`,
  timeline: msg`Timeline`,
  pictures: msg`Pictures`,
  sources: msg`Sources`,
} satisfies Readonly<Record<PaletteView, MessageDescriptor>>;

const TAB_LABELS = {
  binder: msg`Binder`,
  findings: msg`Findings`,
  activity: msg`Activity`,
  trace: msg`Trace`,
} satisfies Readonly<Record<PaletteTab, MessageDescriptor>>;

/** The Settings dialog's own section names (components/Settings.tsx), the same catalogue messages. */
const SETTINGS_LABELS = {
  providers: msg`Providers`,
  context: msg`Context`,
  agent: msg`Agent`,
  macros: msg`Macros`,
  hooks: msg`Hooks`,
  writing: msg`Writing`,
  coherence: msg`Coherence`,
  mcp: msg`MCP & tools`,
  extensions: msg`Extensions`,
  appearance: msg`Appearance`,
  data: msg`Data`,
} satisfies Readonly<Record<PaletteSettingsSection, MessageDescriptor>>;

export function paletteGroupLabel(group: PaletteGroupId): string {
  return i18n._(GROUP_LABELS[group]);
}

export function paletteViewLabel(view: PaletteView): string {
  return i18n._(VIEW_LABELS[view]);
}

export function paletteTabLabel(tab: PaletteTab): string {
  return i18n._(TAB_LABELS[tab]);
}

export function paletteSettingsLabel(section: PaletteSettingsSection): string {
  return i18n._(SETTINGS_LABELS[section]);
}
