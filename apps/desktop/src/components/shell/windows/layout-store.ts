/**
 * Where the windowed desktop keeps its layout (window-manager.md §8, decision W4): the app database on this device, one record per
 * project, never the project folder, so a layout never reaches a bundle, an export or another computer. A save waits 500 ms after the
 * last change and is flushed when the page is hidden.
 */

import { parseLayout, serialiseLayout, type Layout, type Size } from '@caotang/windows';

import { activeAppDb, type AppDb } from '../../../app/app-db.js';

export const LAYOUT_KEY_PREFIX = 'windows.layout:';
export const SAVE_DELAY_MS = 500;

/** The saved record: the layout and the desktop size it was arranged on, so a restore can scale it to the desktop it meets. */
export interface StoredLayout {
  readonly layout: Layout;
  readonly desktop: Size;
}

/** The no-project desktop's layout (§7, §8): one record on this device under a key no project id can take. */
export const HOME = { home: true } as const;
export const HOME_LAYOUT_KEY = 'windows.layout.home';

/** Whose layout a record is: a project, by its id, or the no-project desktop. */
export type LayoutOwner = string | typeof HOME;

export function layoutKey(owner: LayoutOwner): string {
  return typeof owner === 'string' ? LAYOUT_KEY_PREFIX + owner : HOME_LAYOUT_KEY;
}

function isSize(value: unknown): value is Size {
  if (typeof value !== 'object' || value === null) return false;
  const { w, h } = value as Record<string, unknown>;
  return typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h);
}

/** The stored layout, or `null` when there is none, the database is missing, or the record cannot be trusted. Never rejects. */
export async function loadLayout(projectId: LayoutOwner, db: AppDb | null = activeAppDb()): Promise<StoredLayout | null> {
  if (db === null) return null;
  try {
    const row = await db.get<{ layout?: unknown; desktop?: unknown }>(layoutKey(projectId));
    if (row === undefined || !isSize(row.desktop) || typeof row.layout !== 'string') return null;
    const layout = parseLayout(row.layout);
    return layout === null ? null : { layout, desktop: row.desktop };
  } catch {
    return null;
  }
}

/** Saves now. A failed write only loses the memory of the arrangement, so it is swallowed. */
export async function saveLayout(projectId: LayoutOwner, stored: StoredLayout, db: AppDb | null = activeAppDb()): Promise<void> {
  if (db === null) return;
  try {
    await db.put(layoutKey(projectId), { layout: serialiseLayout(stored.layout), desktop: stored.desktop });
  } catch {
    // Not kept: the arrangement holds for this visit.
  }
}

/**
 * A debounced saver for one project (or the no-project desktop): `schedule` after each change, `flush` on `pagehide` and when the desktop goes. `onSettled` runs
 * once the newest scheduled layout has been written (or its write failed) and nothing newer waits, so a reader can tell the record is current.
 */
export function layoutSaver(
  projectId: LayoutOwner,
  db: () => AppDb | null = activeAppDb,
  onSettled: (stored: StoredLayout) => void = () => undefined,
): { schedule: (stored: StoredLayout) => void; flush: () => void } {
  let pending: StoredLayout | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let writes = 0;
  const flush = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (pending === null) return;
    const stored = pending;
    pending = null;
    const write = ++writes;
    void saveLayout(projectId, stored, db()).then(() => {
      if (write === writes && pending === null) onSettled(stored);
    });
  };
  return {
    schedule(stored) {
      pending = stored;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(flush, SAVE_DELAY_MS);
    },
    flush,
  };
}
