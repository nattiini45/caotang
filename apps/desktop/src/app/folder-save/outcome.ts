/**
 * The folder save's answers and outcomes (lifecycle.ts says what the save promises): the exact folder state an overwrite question
 * shows, what the writer answered, the saved or refused result and the refusal its overwrite snapshot is kept beside. Part of
 * the folder save (folder-save.ts); the copy helpers live in copy.ts and the save flow in save.ts.
 */
import { t } from '@lingui/core/macro';
import type { FolderDrift, ProjectState } from '@caotang/store';
import { folderChanges, folderFilePreviewTargets, type FolderFileChange, type FolderFilePreviewTarget } from '../folder-preview.js';
import type { FolderSaveVerdict } from '../integrity-model.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

/** The exact folder state shown by an overwrite question. */
export interface FolderOverwriteSnapshot {
  readonly manifestText: string | null;
  readonly digests: ReadonlyMap<string, string>;
}

export function folderOverwriteSnapshotMatches(snapshot: FolderOverwriteSnapshot, manifestText: string | null, digests: ReadonlyMap<string, string>): boolean {
  if (snapshot.manifestText !== manifestText || snapshot.digests.size !== digests.size) return false;
  for (const [path, digest] of snapshot.digests) if (digests.get(path) !== digest) return false;
  return true;
}

/** What the writer has said about a folder save the checks asked about (see `folderSaveVerdict`). */
export type FolderSaveAnswers =
  | {
      readonly lockConfirmed?: boolean;
      readonly overwriteConfirmed?: false;
      readonly overwriteSnapshot?: never;
    }
  | {
      readonly lockConfirmed?: boolean;
      readonly overwriteConfirmed: true;
      /** The unchanged folder state the writer saw in the overwrite question, when the folder could be read in full. */
      readonly overwriteSnapshot?: FolderOverwriteSnapshot;
    };

/**
 * The result of a save to a folder: written, or refused for one reason the writer must answer first. `files` names the documents and codex
 * entries another program changed, removed or added, in words (`folderChanges`), so the question can say which ones it is about. `partial`
 * is set when the change was found during the write rather than before it: the files before the changed one, and the pictures, were written.
 * `after` is set when it was found only once the write had finished.
 */
export type FolderSaveOutcome =
  | {
      readonly kind: 'saved';
      readonly warnings?: readonly string[];
      /** The folder in the project folder that holds the files this save replaced, when it replaced any another program had written (folder-guard.ts). */
      readonly backup?: string;
    }
  | {
      readonly kind: 'refused';
      readonly reason: Exclude<FolderSaveVerdict, 'write'>;
      readonly files: readonly FolderFileChange[];
      /** Bounded exact changed file paths for previews; paths are internal and are not rendered to the writer. */
      readonly previewFiles?: readonly FolderFilePreviewTarget[];
      /** Exact file comparisons not retained for previews due to target or output limits. */
      readonly omittedPreviewFiles?: number;
      readonly partial?: true;
      /**
       * Set when the save was written in full and the change was found after it: another program changed these files, or put its lock in the
       * folder, while the save wrote. The folder holds that program's version, and the next save asks about it.
       */
      readonly after?: true;
      /** Set on a changed refusal when the folder's `caotang.json` is gone, rather than changed: there is no newer copy to open. */
      readonly removed?: true;
    };

type FolderSaveRefusal = Extract<FolderSaveOutcome, { readonly kind: 'refused' }>;

const folderOverwriteSnapshots = new WeakMap<object, FolderOverwriteSnapshot>();

/** The exact folder state a save refusal associates with its overwrite question, or undefined when the folder could not be read in full. */
export function folderOverwriteSnapshotFor(outcome: FolderSaveOutcome): FolderOverwriteSnapshot | undefined {
  return folderOverwriteSnapshots.get(outcome);
}

export const NO_DRIFT: FolderDrift = { changed: [], removed: [], added: [] };

/**
 * A refusal naming the files `drift` changed, with the bounded preview targets for them, kept with the folder state its overwrite question
 * shows (`folderOverwriteSnapshotFor`).
 */
export function refusal(
  reason: FolderSaveRefusal['reason'],
  drift: FolderDrift,
  state: ProjectState,
  heldTitles: ReadonlyMap<string, string>,
  snapshot: FolderOverwriteSnapshot | undefined,
  marks: Pick<FolderSaveRefusal, 'partial' | 'after' | 'removed'> = {},
): FolderSaveRefusal {
  const { targets, omitted } = folderFilePreviewTargets(drift, state, heldTitles);
  const outcome: FolderSaveRefusal = {
    kind: 'refused',
    reason,
    files: folderChanges(drift, state, heldTitles),
    ...marks,
    ...(targets.length === 0 ? {} : { previewFiles: targets, ...(omitted === 0 ? {} : { omittedPreviewFiles: omitted }) }),
  };
  if (snapshot !== undefined) folderOverwriteSnapshots.set(outcome, snapshot);
  return outcome;
}

/** What a copy opened from a folder says when it is asked to save into that folder: a copy of the book, not the book. */
export function copyCannotSaveIntoFolder(): string {
  return t`This copy cannot be saved into that folder. It is a second copy of the book the folder holds, and saving it there would change the folder’s book into this copy. Nothing was written. Save this copy to a new folder, or export a backup.`;
}
