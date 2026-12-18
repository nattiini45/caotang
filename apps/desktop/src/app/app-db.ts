/**
 * The app-level IndexedDB database: the settings, the non-secret provider profile records, the usage ledger's day rows
 * and the request log (ui-modules §5, provider-gateway §4 and §6).
 *
 * It is a database of its own, apart from the project store and the key vault, on purpose. Nothing a project export
 * carries comes from here, and nothing here can carry a credential: the key lives only in the vault (provider-gateway
 * §7), and a profile record has no key field. Every value is one JSON-shaped record under one key, so a reader never
 * sees half of a save.
 *
 * Opening is the only call that can fail for a reason the caller must report. Every later call either returns what is
 * stored or throws, and the caller decides what the writer is told; the app keeps working on defaults when it cannot
 * read or write here.
 *
 * The parts live in `app-db/`: `schema` (the database name, store names, record keys and record shapes), `rows` (the
 * transaction helpers and the per-project row view), `open` (the upgrade and the AppDb) and `active` (the session's
 * handle). This module re-exports them as one database.
 */

export { APP_DB_NAME, APP_KEYS } from './app-db/schema.js';
export type { AppDb, ExtensionDb, HistoryDb, HistoryMeta, HistoryRecord, KvRow, MacroReviewDb, MacroReviewRecord, PinReviewRecord, ProjectRowDb, ScopedRulesDb, ScopedRulesRecord, SkillReviewDb, SkillReviewRecord, TaskConsentDb, TaskConsentRow, TaskRunDb, TaskRunRow } from './app-db/schema.js';
export { openAppDb } from './app-db/open.js';
export { activeAppDb, setActiveAppDb } from './app-db/active.js';
