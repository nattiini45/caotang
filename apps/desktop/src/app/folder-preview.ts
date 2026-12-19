/**
 * What a folder question names and shows: the files another program changed, removed or added, in the writer's words, and the bounded
 * line comparisons the writer can read before confirming an overwrite (folder-save.ts asks the question).
 */

import { t } from '@lingui/core/macro';
import {
  ArtifactNotFoundError,
  DOCS_DIR,
  MemoryArtifactFs,
  projectFileChanges,
  projectFileLabel,
  projectFileTitles,
  writeProject,
  type ArtifactFs,
  type FolderDrift,
  type ProjectFileChange,
  type ProjectState,
} from '@caotang/store';

import { folderFileDiff, type FolderDiffLine } from './folder-diff.js';
import { folderArtifactFs, type DirectoryHandleLike } from './fs-access.js';
import { copyState } from './persistence-plan.js';
import type { ProjectSession } from './session.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

/** One document or codex file another program changed, removed or added, in the words the folder question shows (`folderChanges`). */
export type FolderFileChange = ProjectFileChange;

/**
 * The changes a drift names, in the folder question's words: a document by its title, a codex entry by its name, and a file this copy does
 * not hold described, so no node id and no file name reaches the writer. The wording is the store's, which the MCP server shares.
 */
export function folderChanges(drift: FolderDrift, state: ProjectState, heldTitles: ReadonlyMap<string, string>): FolderFileChange[] {
  return projectFileChanges(drift, state, heldTitles, t`this copy`);
}

/** A changed project file whose path remains internal, so equal display labels cannot mix their previews. */
export interface FolderFilePreviewTarget extends FolderFileChange {
  readonly path: string;
}

/** Bounded exact paths retained for comparison and the number not retained. */
export interface FolderFilePreviewTargets {
  readonly targets: readonly FolderFilePreviewTarget[];
  readonly omitted: number;
}

/** The text lines a writer can compare before confirming a folder overwrite. */
export interface FolderFilePreview extends FolderFilePreviewTarget {
  readonly lines: readonly FolderDiffLine[];
}

/** A bounded set of previews and the number of file comparisons omitted to keep the question manageable. */
export interface FolderFilePreviewBatch {
  readonly previews: readonly FolderFilePreview[];
  readonly omitted: number;
}

const MAX_FOLDER_FILE_PREVIEWS = 12;
const MAX_FOLDER_PREVIEW_CHARACTERS = 48_000;
const FOLDER_PREVIEW_READ_CONCURRENCY = 3;

async function readFolderPreviewFile(fs: ArtifactFs, path: string): Promise<string | null | undefined> {
  try {
    return await fs.read(path);
  } catch (error) {
    return error instanceof ArtifactNotFoundError ? undefined : null;
  }
}

export function folderFilePreviewTargets(
  drift: FolderDrift,
  state: ProjectState,
  heldTitles: ReadonlyMap<string, string>,
): FolderFilePreviewTargets {
  const currentTitles = projectFileTitles(state);
  const previewable = (path: string): boolean => path.startsWith(`${DOCS_DIR}/`) || path.startsWith('codex/');
  const targets: FolderFilePreviewTarget[] = [];
  let total = 0;
  for (const change of ['changed', 'removed', 'added'] as const) {
    for (const path of drift[change]) {
      if (!previewable(path)) continue;
      total += 1;
      if (targets.length < MAX_FOLDER_FILE_PREVIEWS) {
        targets.push({ path, label: projectFileLabel(path, currentTitles, heldTitles, t`this copy`), change });
      }
    }
  }
  return { targets, omitted: total - targets.length };
}

/**
 * Prepares a read-only, line-based comparison for the exact files named by a folder-save question. The
 * folder text is read as it stands when the question opens; the tab's text is serialized into a
 * temporary in-memory artifact using the same project writer as a save. No folder file is changed.
 */
export async function previewFolderChanges(
  session: ProjectSession,
  root: DirectoryHandleLike,
  files: readonly FolderFilePreviewTarget[],
  previouslyOmitted = 0,
): Promise<FolderFilePreviewBatch> {
  if (files.length === 0) return { previews: [], omitted: previouslyOmitted };
  const targets = files.slice(0, MAX_FOLDER_FILE_PREVIEWS);
  const batchOf = (previews: readonly FolderFilePreview[]): FolderFilePreviewBatch => ({ previews, omitted: previouslyOmitted + files.length - previews.length });
  const folderFs = folderArtifactFs(root);
  const proposedFs = new MemoryArtifactFs();
  try {
    await writeProject(proposedFs, copyState(session.state), { copyFor: 'internal' });
  } catch {
    return batchOf(targets.map((file) => ({ ...file, lines: [{ kind: 'note' as const, text: t`Caotang could not prepare this comparison.` }] })));
  }
  const previews: FolderFilePreview[] = [];
  let characters = 0;
  for (let start = 0; start < targets.length; start += FOLDER_PREVIEW_READ_CONCURRENCY) {
    const batch = await Promise.all(targets.slice(start, start + FOLDER_PREVIEW_READ_CONCURRENCY).map(async (file) => {
      const { path } = file;
      const folderText = await readFolderPreviewFile(folderFs, path);
      const declined = path.startsWith(`${DOCS_DIR}/`) && session.state.declinedDocFiles.has(path.slice(DOCS_DIR.length + 1));
      const tabText = declined ? undefined : await readFolderPreviewFile(proposedFs, path);
      return { ...file, lines: folderFileDiff(folderText, tabText) };
    }));
    for (const preview of batch) {
      const size = preview.lines.reduce((total, line) => total + 2 + Math.max(1, line.text.length) + 1, 0);
      if (characters + size > MAX_FOLDER_PREVIEW_CHARACTERS) return batchOf(previews);
      previews.push(preview);
      characters += size;
    }
  }
  return batchOf(previews);
}
