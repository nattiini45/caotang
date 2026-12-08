/**
 * The tray's one change ([timeline.md §4.4](docs/architecture/timeline.md)): kept apart from timeline-tray.ts so the workspace's leave
 * guard does not load the proposal model with the first page.
 */

import type { ProjectState } from '@caotang/store';

import { syncSuggestions } from './timeline-proposals.js';
import { setTray, trayOf, type TrayState } from './timeline-tray.js';

/** Applies a change to the tray, brings the suggestions in line with the rows, and forgets ticks of rows that are gone. */
export function updateTray(projectId: string, state: ProjectState, change: (tray: TrayState) => TrayState): void {
  const before = trayOf(projectId);
  let next = change(before);
  const set = syncSuggestions(next.set, state, next.suggestions);
  if (set !== next.set) next = { ...next, set };
  if (next.ticks.size > 0) {
    const live = new Set(next.set.rows.map((row) => row.id));
    if ([...next.ticks.keys()].some((id) => !live.has(id))) next = { ...next, ticks: new Map([...next.ticks].filter(([id]) => live.has(id))) };
  }
  setTray(projectId, before, next);
}
