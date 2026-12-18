/**
 * Section 5.1's retention ladder ([command-bus.md](docs/architecture/command-bus.md) 5.1) over the `snapshots` object store.
 *
 * - Eviction is "a pure function of (checkpoint list, cap, days, today-injected)": `planSnapshotEviction` touches no clock or
 *   storage, and `evictSnapshots` reads, plans and deletes in one transaction.
 * - Rule 5's pin (a document's first snapshot, while a later one exists) beats both rule 3's age limit and rule 2's cap ("never
 *   evicted"). The cap therefore bounds non-baseline rows only; `EvictionPlan.capMet` reports when the pins exceed it.
 * - Pins come from the rows the sweep was given, not the survivors, or a trimmed document would lose its baseline next round.
 * - In v0.1 a checkpoint is its row (the `[projectId, docId, revision]` key dedupes rule 4), so rule 6's `orphans` equals `evict`;
 *   the suite asserts that equality so a later shared-row design fails it loudly.
 */

import {
  SNAPSHOT_PROJECT_INDEX,
  SNAPSHOT_STORE,
  readBodySnapshots,
  requireLiveConnection,
  type RuntimeStore,
  type SnapshotRow,
} from './store.js';

const DAY_MS = 86_400_000;

/** Section 5.1 rules 2 and 3, verbatim key names: `retention.checkpointCap` / `retention.checkpointDays`. */
export interface RetentionConfig {
  readonly checkpointCap: number;
  readonly checkpointDays: number;
}

/** The defaults section 5.1 states: 100 checkpoints per project, 30-day retention. */
export const DEFAULT_RETENTION: RetentionConfig = Object.freeze({
  checkpointCap: 100,
  checkpointDays: 30,
});

export class InvalidRetentionConfigError extends Error {
  constructor(
    readonly field: 'checkpointCap' | 'checkpointDays',
    readonly value: unknown,
  ) {
    super(
      `retention.${field} must be a positive whole number, and it is ${String(value)}. ` +
        'A limit of 0 or a negative one is not "no retention" - it would delete every ' +
        'snapshot the moment it is written, and a non-finite one would silently never ' +
        'expire anything at all.',
    );
    this.name = 'InvalidRetentionConfigError';
  }
}

/**
 * Section 5.1's config exposure, merged over the defaults and refused by field when it is not a positive whole number: a cap of 0
 * would empty the undo history, and `NaN` would disable retention while the UI still shows a number.
 */
export function resolveRetentionConfig(overrides: Partial<RetentionConfig> = {}): RetentionConfig {
  const merged: RetentionConfig = {
    checkpointCap: overrides.checkpointCap ?? DEFAULT_RETENTION.checkpointCap,
    checkpointDays: overrides.checkpointDays ?? DEFAULT_RETENTION.checkpointDays,
  };
  for (const field of ['checkpointCap', 'checkpointDays'] as const) {
    const value = merged[field];
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new InvalidRetentionConfigError(field, value);
    }
  }
  return Object.freeze(merged);
}

/** `projectId/docId/revision` - the snapshot key, as a string a `Set` can hold. */
export function snapshotKey(row: SnapshotRow): string {
  return `${row.projectId} ${row.docId} ${row.revision}`;
}

/**
 * Capture order, oldest first (rule 2). One turn can capture several documents in the same millisecond, so ties break on the key
 * and every caller computes the same plan.
 */
function compareOldestFirst(a: SnapshotRow, b: SnapshotRow): number {
  if (a.capturedAt !== b.capturedAt) return a.capturedAt - b.capturedAt;
  if (a.docId !== b.docId) return a.docId < b.docId ? -1 : 1;
  return a.revision - b.revision;
}

/** Rule 5's pins: the first row of every document that still has a later one ("while any later snapshot of a doc exists"). */
function pinFirstPerDoc(rows: readonly SnapshotRow[]): Set<string> {
  const firstOf = new Map<string, SnapshotRow>();
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.docId, (counts.get(row.docId) ?? 0) + 1);
    if (!firstOf.has(row.docId)) firstOf.set(row.docId, row);
  }
  const pins = new Set<string>();
  for (const [docId, count] of counts) {
    if (count > 1) pins.add(snapshotKey(firstOf.get(docId)!));
  }
  return pins;
}

/** `rows` split by `take`, each half in the order given. */
function partition<T>(rows: readonly T[], take: (row: T) => boolean): [taken: T[], kept: T[]] {
  const taken: T[] = [];
  const kept: T[] = [];
  for (const row of rows) (take(row) ? taken : kept).push(row);
  return [taken, kept];
}

export interface EvictionPlan {
  /** The rows that survive, oldest first. */
  readonly retain: readonly SnapshotRow[];
  /** Every row this plan deletes - the union of rule 3's and rule 2's evictions. */
  readonly evict: readonly SnapshotRow[];
  /** Deleted by rule 3, the 30-day limit. */
  readonly expired: readonly SnapshotRow[];
  /** Deleted by rule 2, the per-project cap. Disjoint from `expired`. */
  readonly overCap: readonly SnapshotRow[];
  /** Rows rule 5 saved from an eviction this plan would otherwise have made. */
  readonly pinned: readonly SnapshotRow[];
  /** Rule 6: rows no remaining checkpoint references. Equal to `evict` in v0.1 (see the file header). */
  readonly orphans: readonly SnapshotRow[];
  /** `retain.length <= checkpointCap`; false when rule 5's pins hold rows the cap would have evicted (rule 8 reports it). */
  readonly capMet: boolean;
}

export function planSnapshotEviction(
  rows: readonly SnapshotRow[],
  today: number,
  config: RetentionConfig = DEFAULT_RETENTION,
): EvictionPlan {
  const resolved = resolveRetentionConfig(config);
  const ordered = [...rows].sort(compareOldestFirst);

  // Rule 5, from the rows this sweep was given, not the survivors.
  const pins = pinFirstPerDoc(ordered);
  const isPinned = (row: SnapshotRow): boolean => pins.has(snapshotKey(row));
  const pinned = ordered.filter(isPinned);

  // Rule 3: a row exactly `checkpointDays` old is still inside the limit, and a pinned row is past nothing.
  const cutoff = today - resolved.checkpointDays * DAY_MS;
  const [expired, withinDays] = partition(ordered, (row) => row.capturedAt < cutoff && !isPinned(row));

  // Rule 2, oldest first, skipping what rule 5 protects; `excess` stays above zero exactly when the pins exceed the cap.
  let excess = withinDays.length - resolved.checkpointCap;
  const [overCap, retain] = partition(withinDays, (row) => {
    if (excess <= 0 || isPinned(row)) return false;
    excess -= 1;
    return true;
  });

  const evicted = [...expired, ...overCap];

  return {
    retain,
    evict: evicted,
    expired,
    overCap,
    pinned,
    orphans: evicted,
    capMet: retain.length <= resolved.checkpointCap,
  };
}

/**
 * Rule 6's delete in one transaction, so a sweep that fails part-way leaves every snapshot (pinned by the `abortAfterWrites` test).
 * The plan is computed inside the transaction from the rows it read, never from a list the caller read earlier.
 */
export function evictSnapshots(
  store: RuntimeStore,
  projectId: string,
  today: number = Date.now(),
  config: RetentionConfig = DEFAULT_RETENTION,
): Promise<EvictionPlan> {
  const resolved = resolveRetentionConfig(config);
  return new Promise<EvictionPlan>((resolve, reject) => {
    // A store another tab upgraded refuses the sweep by name (RuntimeStoreStaleError), as every other write does.
    requireLiveConnection(store);
    const tx = store.db.transaction(SNAPSHOT_STORE, 'readwrite');
    let plan: EvictionPlan | undefined;
    tx.oncomplete = () => {
      resolve(plan ?? planSnapshotEviction([], today, resolved));
    };
    tx.onabort = () => reject(tx.error ?? new Error('the snapshot retention sweep was aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('the snapshot retention sweep failed'));
    const request = tx.objectStore(SNAPSHOT_STORE).index(SNAPSHOT_PROJECT_INDEX).getAll(projectId);
    request.onsuccess = () => {
      plan = planSnapshotEviction(request.result as SnapshotRow[], today, resolved);
      const snapshots = tx.objectStore(SNAPSHOT_STORE);
      for (const row of plan.evict) {
        snapshots.delete([row.projectId, row.docId, row.revision]);
      }
    };
  });
}

export interface SnapshotBudget {
  readonly count: number;
  /** Rule 8's "estimated size": `body.length * 2` bytes, the UTF-16 code units, not a figure from the storage engine. */
  readonly estimatedBytes: number;
  readonly oldest: number | undefined;
  readonly newest: number | undefined;
  readonly documents: number;
}

/**
 * Rule 8's numbers for Settings > Data: count, estimated size, the span covered and the document count. It reads and never evicts.
 * It cannot report `capMet`, a property of a plan, so a surface showing the budget reads it beside `planSnapshotEviction`'s result
 * (docs/decisions.md).
 */
export async function snapshotBudget(
  store: RuntimeStore,
  projectId: string,
): Promise<SnapshotBudget> {
  const rows = await readBodySnapshots(store, projectId);
  let estimatedBytes = 0;
  let oldest: number | undefined;
  let newest: number | undefined;
  const documents = new Set<string>();
  for (const row of rows) {
    estimatedBytes += row.body.length * 2;
    documents.add(row.docId);
    // Rows come in key order (by document, then revision), which is not capture order, so the span is a min/max.
    if (oldest === undefined || row.capturedAt < oldest) oldest = row.capturedAt;
    if (newest === undefined || row.capturedAt > newest) newest = row.capturedAt;
  }
  return {
    count: rows.length,
    estimatedBytes,
    oldest,
    newest,
    documents: documents.size,
  };
}
