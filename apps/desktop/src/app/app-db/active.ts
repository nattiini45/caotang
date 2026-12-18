/**
 * The app database handle the current session uses. Part of the app database (app-db.ts); the opening is in open.ts.
 */
import type { AppDb } from './schema.js';

/**
 * The app database this session uses, for the records that belong to a project but are kept here until the store can hold
 * them (the coherence file and the saved furniture; see `coherence-io.ts` and `furniture-store.ts`). Set once the services
 * are open. `null` means no database, and those records are then kept for the session only.
 */
let activeDb: AppDb | null = null;

export function setActiveAppDb(db: AppDb | null): void {
  activeDb = db;
}

export function activeAppDb(): AppDb | null {
  return activeDb;
}
