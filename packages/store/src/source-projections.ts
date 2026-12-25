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
 * Drops every unreachable re-extraction projection from `fs`'s `sources/` directory and returns the paths removed,
 * sorted. A sweep that finds none calls neither `remove` nor any write.
 */
export async function dropUnreachableSourceProjections(fs: ArtifactFs, reachable: ReadonlySet<string>): Promise<string[]> {
  if (!(await fs.exists(SOURCES_DIRECTORY))) return [];
  const listed = (await fs.listFiles(SOURCES_DIRECTORY))
    .map((name) => `${SOURCES_DIRECTORY}/${name}`)
    .filter(isSourceArtifactPath);
  const unreachable = unreachableSourceProjectionPaths(listed, reachable);
  for (const path of unreachable) await fs.remove(path);
  return unreachable;
}

/**
 * The re-extraction projections the open undo groups' captured shelves can still restore (§5.4). The captures are
 * noted in the undo-capture ledger by the source applies; a group no longer on the stack stops retaining.
 */
export function undoGroupSourceProjections(
  groups: readonly { readonly entries: readonly { readonly kind: string; readonly commandId: string }[] }[],
  ledger: UndoRetentionLedger,
): string[] {
  ledger.reconcile(groups.flatMap((group) => group.entries.map((entry) => entry.commandId)));
  const paths = new Set<string>();
  for (const group of groups) {
    for (const entry of group.entries) {
      if (entry.kind !== 'compensable') continue;
      for (const path of ledger.projectionPathsOf(entry.commandId)) paths.add(path);
    }
  }
  return [...paths].sort();
}
