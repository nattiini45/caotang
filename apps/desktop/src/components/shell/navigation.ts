/**
 * Going to a view or a sidebar panel through the workspace's own setters: what Modern's palette and the desktop app's menu
 * (desktop.md §Native menus, #492) both do. Kept outside `modern/` so Classic can use it without loading Modern's code.
 */

import type { CenterMode } from '../Binder.js';
import { sidebarChannel } from './channels.js';
import type { ModernView } from './modern/layout.js';
import type { RailTab, ShellView } from './regions.js';

export const CENTER_OF: Readonly<Record<Exclude<ModernView, 'codex'>, CenterMode>> = {
  write: 'editor',
  board: 'corkboard',
  timeline: 'timeline',
  pictures: 'pictures',
  sources: 'sources',
};

/** The rail tab that replaces the codex when another view is chosen. */
export const RAIL_AFTER_CODEX: RailTab = 'binder';

/** Shows a view, through the workspace's own setters. */
export function chooseView(view: Pick<ShellView, 'rail' | 'setRail' | 'setCenter'>, next: ModernView): void {
  if (next === 'codex') {
    if (view.rail !== 'codex') view.setRail('codex');
    return;
  }
  if (view.rail === 'codex') view.setRail(RAIL_AFTER_CODEX);
  view.setCenter(CENTER_OF[next]);
}

/**
 * Shows a sidebar panel: Modern's sidebar takes the request when it is listening, and otherwise the rail shows the tab. `agent` is
 * the agent's last log, Activity or Trace, whichever the rail last showed.
 */
export function showSidebarTab(view: Pick<ShellView, 'rail' | 'setRail' | 'narrow' | 'setPanel'>, tab: RailTab | 'agent'): void {
  if (sidebarChannel.send({ tab })) return;
  view.setRail(tab === 'agent' ? view.rail === 'trace' ? 'trace' : 'activity' : tab);
  if (view.narrow) view.setPanel('rail');
}
