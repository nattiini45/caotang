/**
 * Unreachable re-extraction projections — [sources-and-evidence.md §5.4](docs/architecture/sources-and-evidence.md).
 *
 * `source.retext` writes each re-extraction to a content-named artifact (`sources/<id>.text.<hash>.json`) and keeps it
 * immutable, so an undo is a pure shelf-state restore. A projection is **reachable** while a live shelf record names it
 * (`text.artifact`), or while an open undo group's captured shelf can still restore a record naming it. Neither root
 * naming it means it is unreachable and the sweep may drop it. The saved original and the first extraction's canonical
 * `<id>.text.json` are never candidates.
 */

import type { Source, SourcesFileData } from '@caotang/sources';
import type { ArtifactFs } from './artifact-fs.js';
import type { UndoRetentionLedger } from './picture-retention.js';
import { SOURCES_DIRECTORY, isSourceArtifactPath, isSourceRetextProjectionPath } from './source-paths.js';

/** The re-extraction projection artifacts these shelf records name as their current projection (§5.4). */
export function sourceProjectionPathsOf(sources: readonly Pick<Source, 'id' | 'text'>[]): string[] {
  const paths: string[] = [];
  for (const source of sources) {
    const path = source.text?.artifact ?? `${SOURCES_DIRECTORY}/${source.id}.text.json`;
    if (isSourceRetextProjectionPath(path)) paths.push(path);
  }
  return paths;
}

/**
 * The re-extraction projections the sweep must keep: those the live shelf's records name, those an open undo group's
 * captured shelf can still restore (`retained`), and those preserved raw records the shelf file carries (`preserved`).
 * Everything else in `sources/` is unreachable.
 */
export function reachableSourceProjectionPaths(
  shelf: SourcesFileData | undefined,
  retained: Iterable<string> = [],
  preserved: Iterable<string> = [],
): Set<string> {
  const keep = new Set<string>(sourceProjectionPathsOf(shelf?.sources ?? []));
  for (const path of retained) if (isSourceRetextProjectionPath(path)) keep.add(path);
  for (const path of preserved) if (isSourceRetextProjectionPath(path)) keep.add(path);
  return keep;
}

/** What a parsed `sources.json` names: the records this build read, and the raw values of the ones it preserved unread. */
export interface ParsedShelfEntries {
  readonly sources: readonly Pick<Source, 'id' | 'text'>[];
  readonly unreadableSources: readonly { readonly index: number; readonly value: unknown }[];
}

/** The re-extraction projections a whole shelf snapshot names, and whether that reference list is complete (§5.4). */
export interface ShelfProjectionReferences {
  /** False when an unreadable source entry's references cannot be established, so reachability is not known. */
  readonly complete: boolean;
  readonly paths: readonly string[];
}

/** `undefined` = shape not understood; `null` = understood and names no re-extraction projection; a string = the artifact it names. */
function preservedProjectionReference(value: unknown): string | null | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const text = record['text'];
  if (text === undefined) return null;
  if (typeof text !== 'object' || text === null || Array.isArray(text)) return undefined;
  const artifact = (text as Record<string, unknown>)['artifact'];
  if (artifact === undefined) return null;
  if (typeof artifact !== 'string') return undefined;
  return isSourceRetextProjectionPath(artifact) ? artifact : null;
}

/**
 * The re-extraction projections a parsed `sources.json` names: every readable record's, plus those of preserved
 * unreadable records whose shape is understood. A shelf whose unreadable entries cannot be read completely reports
 * `complete: false` so a sweep or bundle filter keeps every projection rather than guess (§5.4).
 */
export function shelfProjectionReferences(parsed: ParsedShelfEntries): ShelfProjectionReferences {
  const paths = new Set<string>(sourceProjectionPathsOf(parsed.sources));
  let complete = true;
  for (const entry of parsed.unreadableSources) {
    if (entry.index < 0) {
      complete = false;
      continue;
    }
    const reference = preservedProjectionReference(entry.value);
    if (reference === undefined) {
      complete = false;
      continue;
    }
    if (reference !== null) paths.add(reference);
  }
  return { complete, paths: [...paths].sort() };
}

/** The re-extraction projections among `listed` that `reachable` does not name, sorted. */
export function unreachableSourceProjectionPaths(listed: Iterable<string>, reachable: ReadonlySet<string>): string[] {
  const unreachable: string[] = [];
  for (const path of listed) {
    if (isSourceRetextProjectionPath(path) && !reachable.has(path)) unreachable.push(path);
  }
  return unreachable.sort();
}

/**
 * What a sweep reads to decide. `shelf` is compared by identity, so a command that replaced the live shelf aborts the
 * sweep; `revision` changes whenever the undo-capture ledger does, so a command writing or capturing a projection does too.
 */
export interface SourceProjectionReach {
  readonly shelf: SourcesFileData | undefined;
  readonly retained: readonly string[];
  readonly revision: number;
  /**
   * Re-extraction projections protected beyond the live shelf and undo captures: preserved raw shelf records, and the
   * named paths of a save snapshot a sweep was pinned to.
   */
  readonly preserved: readonly string[];
  /** False when the shelf cannot be read completely: reachability is not established, so the sweep removes nothing. */
  readonly complete: boolean;
}

/** The tail of the waiters for one project's projection path; an entry is dropped when its last holder releases. */
const projectionLocks = new Map<string, Promise<void>>();

/**
 * Serializes a runtime projection's removal with a re-extraction writing the same path (§5.4). The sweep takes the
 * lock before its final reachability read and holds it through the removal; `source.retext` takes it before noting
 * and writing, so re-extracting the same text an undo left as an orphan cannot publish while the orphan is deleted.
 */
export async function withSourceProjectionLock<T>(projectId: string, path: string, work: () => Promise<T> | T): Promise<T> {
  const key = `${projectId}\0${path}`;
  const previous = projectionLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate, () => gate);
  projectionLocks.set(key, tail);
  await previous.catch(() => undefined);
  try {
    return await work();
  } finally {
    release();
    if (projectionLocks.get(key) === tail) projectionLocks.delete(key);
  }
}

/** Reads the current reachability. A sweep calls it again after listing the directory and before each removal. */
export type SourceProjectionReachReader = () => SourceProjectionReach | Promise<SourceProjectionReach>;

function samePaths(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every((path) => rightSet.has(path));
}

/**
 * Drops every unreachable re-extraction projection from `fs`'s `sources/` directory and returns the paths removed,
 * sorted. Reachability is read after the listing and again at each removal decision; if the shelf or the ledger
 * changed since the sweep began, nothing further is removed, because a command that started meanwhile may have written
 * or be about to restore the very projection. A sweep that finds none calls neither `remove` nor any write.
 */
export async function dropUnreachableSourceProjections(fs: ArtifactFs, read: SourceProjectionReachReader, projectId = ''): Promise<string[]> {
  const start = await read();
  if (!start.complete) return [];
  if (!(await fs.exists(SOURCES_DIRECTORY))) return [];
  const listed = (await fs.listFiles(SOURCES_DIRECTORY))
    .map((name) => `${SOURCES_DIRECTORY}/${name}`)
    .filter(isSourceArtifactPath);
  const candidates = unreachableSourceProjectionPaths(listed, reachableSourceProjectionPaths(start.shelf, start.retained, start.preserved));
  const removed: string[] = [];
  for (const path of candidates) {
    // The lock is keyed by project and path; the final reachability read happens inside it, so a re-extraction of the
    // same content waits for this removal (or this removal sees the re-extraction) and cannot lose its new bytes.
    const outcome = await withSourceProjectionLock(projectId, path, async (): Promise<'removed' | 'kept' | 'abort'> => {
      const now = await read();
      if (!now.complete) return 'abort';
      if (now.shelf !== start.shelf || now.revision !== start.revision || !samePaths(now.preserved, start.preserved)) return 'abort';
      if (reachableSourceProjectionPaths(now.shelf, now.retained, now.preserved).has(path)) return 'kept';
      await fs.remove(path);
      return 'removed';
    });
    if (outcome === 'abort') break;
    if (outcome === 'removed') removed.push(path);
  }
  return removed;
}

/**
 * The re-extraction projections the open undo groups' captures and in-flight commands can still reach (§5.4): the
 * notes of commands in an open group, plus notes for a command whose undo entry is not registered yet (it has noted
 * its projection before writing it, and its note must survive a concurrent reconcile). A group that leaves the stack
 * stops retaining on the next reconcile.
 */
export function undoGroupSourceProjections(
  groups: readonly { readonly entries: readonly { readonly kind: string; readonly commandId: string }[] }[],
  ledger: UndoRetentionLedger,
  registeredCommandIds: Iterable<string> = [],
): string[] {
  const live = new Set<string>();
  for (const group of groups) for (const entry of group.entries) live.add(entry.commandId);
  ledger.reconcile(live, registeredCommandIds);
  const paths = new Set<string>();
  for (const commandId of live) {
    for (const path of ledger.projectionPathsOf(commandId)) paths.add(path);
  }
  for (const path of ledger.pendingProjectionPaths(live)) paths.add(path);
  return [...paths].sort();
}
