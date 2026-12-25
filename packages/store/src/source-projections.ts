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
 * The re-extraction projections the sweep must keep: those the live shelf's records name, plus those an open undo
 * group's captured shelf can still restore (`retained`). Everything else in `sources/` is unreachable.
 */
export function reachableSourceProjectionPaths(shelf: SourcesFileData | undefined, retained: Iterable<string> = []): Set<string> {
  const keep = new Set<string>(sourceProjectionPathsOf(shelf?.sources ?? []));
  for (const path of retained) if (isSourceRetextProjectionPath(path)) keep.add(path);
  return keep;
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
}

/** Reads the current reachability. A sweep calls it again after listing the directory and before each removal. */
export type SourceProjectionReachReader = () => SourceProjectionReach;

/**
 * Drops every unreachable re-extraction projection from `fs`'s `sources/` directory and returns the paths removed,
 * sorted. Reachability is read after the listing and again at each removal decision; if the shelf or the ledger
 * changed since the sweep began, nothing further is removed, because a command that started meanwhile may have written
 * or be about to restore the very projection. A sweep that finds none calls neither `remove` nor any write.
 */
export async function dropUnreachableSourceProjections(fs: ArtifactFs, read: SourceProjectionReachReader): Promise<string[]> {
  const start = read();
  if (!(await fs.exists(SOURCES_DIRECTORY))) return [];
  const listed = (await fs.listFiles(SOURCES_DIRECTORY))
    .map((name) => `${SOURCES_DIRECTORY}/${name}`)
    .filter(isSourceArtifactPath);
  const candidates = unreachableSourceProjectionPaths(listed, reachableSourceProjectionPaths(start.shelf, start.retained));
  const removed: string[] = [];
  for (const path of candidates) {
    const now = read();
    if (now.shelf !== start.shelf || now.revision !== start.revision) break;
    if (reachableSourceProjectionPaths(now.shelf, now.retained).has(path)) continue;
    await fs.remove(path);
    removed.push(path);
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
