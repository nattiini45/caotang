/**
 * The palette's model — modern-interface.md §8.9. **Search** and Ctrl+K (Cmd+K) open one box that finds the project's scenes and
 * folders, its codex entries, every shell action, the places of the interface (the views, the sidebar's tabs, Scene info, the agent),
 * each Settings section, and the way back to Classic. This module decides what is listed for a query, in which groups and in what
 * order; the Modern shell's `Palette` only draws it and runs the chosen item's target.
 *
 * Pure and shell-free on purpose (§4.3, §15.1): it reads the project state, the shell actions and the query, never the DOM, a store
 * or the interface, so its rules are tested without a browser. Three rules keep it one search and not a second one:
 *
 * - Scenes and folders are matched by the binder filter's own text criterion (`matchNode` from @caotang/furniture, binder-filters
 *   §2) over their titles and synopses, so a word that finds a scene in the binder's filter finds it here, folded the same way.
 * - Codex entries are matched by name and alias with the codex panel's collation (`namesCollator`, D9): the project language's
 *   collator at base strength, so "Muller" finds "Müller" and "zoe" finds "Zoë", and they are ordered as the codex panel orders them.
 * - Commands are the shell actions (app/shell-actions.ts) with their own words, so the palette and the toolbar never disagree.
 *
 * Empty, the palette offers the recent scenes and the commands. With no match, it offers one thing: asking the agent with the text,
 * which the shell puts in the Intent box **unsent** (a send can spend the writer's money).
 *
 * The parts live in `palette-model/`: `types` (shapes and fixed lists), `labels` (their translated words), `matches` (query matching
 * over the project), `items` (the other searchable sources) and `results` (the grouped list and its ordering). This module
 * re-exports them as one model.
 */

export { PALETTE_LIMITS, PALETTE_SETTINGS_SECTIONS, PALETTE_TABS, PALETTE_VIEWS } from './palette-model/types.js';
export type { PaletteAction, PaletteGroup, PaletteGroupId, PaletteIcon, PaletteItem, PaletteResults, PaletteSettingsSection, PaletteSources, PaletteTab, PaletteTarget, PaletteView, PaletteWindowCommand } from './palette-model/types.js';
export { paletteGroupLabel, paletteSettingsLabel, paletteTabLabel, paletteViewLabel } from './palette-model/labels.js';
export { actionDetail, binderOrder, collatorIncludes, matchCodex, matchScenes } from './palette-model/matches.js';
export { paletteResults, rank, recentScenes, stepActive } from './palette-model/results.js';
