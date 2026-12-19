/**
 * Modern's views (modern-interface.md §6, §7.2, §7.3): **Write**, **Board**, **Timeline**, **Codex** and **Pictures**, all in the
 * bottom ornament (#475). Pure, and read from the view state `Workspace` already
 * keeps, so nothing is added to it:
 *
 * - Write is the centre's `editor`, Board its `corkboard`, and the timeline and the pictures are themselves.
 * - Codex is the rail's `codex` tab. In Classic that tab shows `CodexPanel` in the rail; Modern's sidebar has no Codex tab (§7.2), so
 *   the same state shows the same `CodexPanel` on the page. Opening a codex entry from anywhere (`openCodexEntry`, a mention chip)
 *   already selects that tab, so it opens the Codex view on that entry with no Modern code of its own.
 */

import type { CenterMode } from '../../Binder.js';
import type { RailTab } from '../regions.js';
import type { ModernView } from './layout.js';
import { CENTER_OF } from '../navigation.js';

export { chooseView, RAIL_AFTER_CODEX, showSidebarTab } from '../navigation.js';

/** The bottom ornament's radio group, in order: every view, always shown (#475). */
export const ORNAMENT_VIEWS = ['write', 'board', 'timeline', 'codex', 'pictures', 'sources'] as const satisfies readonly ModernView[];
export type OrnamentView = (typeof ORNAMENT_VIEWS)[number];

/**
 * The views in a hall's order (#430's `prominence.views`, #482): the hall's views first, then the rest in the base order. Unknown or
 * repeated names are ignored and nothing is dropped, so every view stays one click away.
 */
export function orderViews(hint?: readonly string[]): ModernView[] {
  const first = (hint ?? []).filter((name, at, all): name is OrnamentView => (ORNAMENT_VIEWS as readonly string[]).includes(name) && all.indexOf(name) === at);
  return [...first, ...ORNAMENT_VIEWS.filter((name) => !first.includes(name))];
}

/** The Classic id a view's radio keeps (Classic's `center-editor`, `center-corkboard`), so tests and links still find it. */
export function viewControlId(view: ModernView): string {
  return view === 'codex' ? 'center-codex' : `center-${CENTER_OF[view]}`;
}

/** The view each centre mode (and the palette's Codex) shows: Write is the editor, Board the corkboard, the rest are themselves. */
const VIEW_OF: Readonly<Record<CenterMode | 'codex', ModernView>> = {
  editor: 'write',
  corkboard: 'board',
  codex: 'codex',
  timeline: 'timeline',
  pictures: 'pictures',
  sources: 'sources',
};

export function viewOfCenter(center: CenterMode | 'codex'): ModernView {
  return VIEW_OF[center];
}

/** The view the page shows for the workspace's view state. */
export function modernViewOf(rail: RailTab, center: CenterMode): ModernView {
  return viewOfCenter(rail === 'codex' ? 'codex' : center);
}
