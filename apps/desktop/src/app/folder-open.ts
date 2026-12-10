/**
 * Opening a project folder, or making one (lifecycle.ts says what the open promises): the folder is read and digested, an identity the
 * open made is written back, and the folder opens as its own native session, as the stored copy of the same book, as a new project, or
 * pauses to ask which version to keep (folder-differs.ts).
 */

import { t } from '@lingui/core/macro';
import { COHERENCE_FILE } from '@caotang/coherence';
import { messageOf, newId } from '@caotang/ids';
import {
  BACKFILLABLE_FIELDS,
  createEmptyManifest,
  createProjectState,
  digestsAfterWrite,
  importProjectZip,
  listProjectIds,
  PRODUCTION_FORMAT,
  projectFileDigests,
  readProject,
  readProjectState,
  serializeManifest,
  SOURCES_FILE_NAME,
  writeProject,
  writeSessionsFile,
  type ArtifactFs,
  type LoadResult,
  type ProjectState,
  type RuntimeStore,
} from '@caotang/store';
import { TASKS_FILE } from '@caotang/tasks';

import type { FolderDiffers } from './folder-differs.js';
import { bindFolder, emptyReport, liveInItsFolder, readManifestText } from './folder-save.js';
import { folderArtifactFs, folderIsEmpty, type DirectoryHandleLike } from './fs-access.js';
import { folderOpenRoute, MCP_LOCK_FILE, sentenceOf } from './integrity-model.js';
import { nativeFolderId } from './native-folders.js';
import { copyState } from './persistence-plan.js';
import { folderPictures } from './project-assets.js';
import {
  adopt,
  copySourcesFrom,
  droppedFieldsOf,
  exportStoredBundle,
  isUnreadableManifest,
  noticesOf,
  openStored,
  recoveryFor,
  sourceShelf,
} from './project-bundle.js';
import { closingOnFailure, folderSessionsOf, projectTitle } from './project-list.js';
import type { OpenOutcome } from './project-recovery.js';
import { nativeRuntimeStore } from './runtime.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

/** Creates a project in an empty folder and opens it, or copies a stored project there when `copyFrom` names one. */
export async function createFolderProject(
  store: RuntimeStore, root: DirectoryHandleLike, name: string, copyFrom?: string,
): Promise<OpenOutcome> {
  if (!await folderIsEmpty(root)) {
    throw new Error(copyFrom === undefined
      ? t`Choose an empty folder for the new project. Nothing was written.`
      : t`Choose an empty folder for the new project. Nothing was copied.`);
  }
  const fs = folderArtifactFs(root);
  if (copyFrom === undefined) {
    await writeProject(fs, createProjectState(createEmptyManifest(projectTitle(name))));
  } else {
    const bundle = await exportStoredBundle(store, copyFrom);
    const unpacked = await importProjectZip(bundle.bytes);
    const { state } = await readProject(unpacked.fs);
    state.manifest.project.id = newId('p');
    if (!await folderIsEmpty(root)) throw new Error(t`The chosen folder is no longer empty. Choose another folder.`);
    await writeSessionsFile(fs, unpacked.sessions);
    for (const [path, bytes] of Object.entries(unpacked.assets)) await fs.writeBytesAtomic(path, bytes);
    for (const [path, bytes] of Object.entries(unpacked.sourceFiles)) await fs.writeBytesAtomic(path, bytes);
    for (const path of [COHERENCE_FILE, TASKS_FILE, SOURCES_FILE_NAME]) {
      if (await unpacked.fs.exists(path)) await fs.writeBytesAtomic(path, await unpacked.fs.readBytes(path));
    }
    await writeProject(fs, state);
  }
  return openFolder(store, root);
}

export async function createNativeProject(
  store: RuntimeStore, root: DirectoryHandleLike, name: string, copyFrom?: string,
): Promise<OpenOutcome> {
  if (nativeFolderId(root) === undefined) throw new Error(t`Choose an empty folder for the new project. Nothing was copied.`);
  return createFolderProject(store, root, name, copyFrom);
}

/**
 * Open a project folder through the File System Access API, as a working copy in the runtime store. The folder's `caotang.json`
 * text is kept as the baseline a later save is checked against. A folder whose manifest will not load is offered its recovery.
 */
export async function openFolder(store: RuntimeStore, root: DirectoryHandleLike): Promise<OpenOutcome> {
  const fs = folderArtifactFs(root);
  const onDisk = await readManifestText(fs);
  // The folder's document and codex files are digested before anything is read, so a change made while the project is read is one the
  // first save sees, not one this session is taken to have loaded.
  const digests = await projectFileDigests(fs);
  let loaded: LoadResult;
  try {
    loaded = await readProject(fs);
  } catch (error) {
    if (!isUnreadableManifest(error)) throw error;
    return { kind: 'recover', recovery: await recoveryFor(root.name, fs, await folderSessionsOf(fs), root, digests) };
  }
  // Files whose bytes are not UTF-8 pause the open for the writer's answer before any routing: a convert changes the bytes a
  // baseline and a book are measured on, so it is asked about first (`completeEncodingReview` finishes the open after).
  if (loaded.encodingIssues.length > 0) {
    return {
      kind: 'encoding',
      encoding: { name: root.name, issues: loaded.encodingIssues, fs, resume: { kind: 'folder', root }, cancelNote: '' },
    };
  }
  return finishFolderOpen(store, root, fs, loaded, onDisk, digests, []);
}

/**
 * The rest of a folder open, once the folder's load is settled — called directly by `openFolder`, and by
 * `completeEncodingReview` after the writer's answers converted what they would. `extraNotices` says what the
 * pause did (each converted or refused file) ahead of the load's own notices; `onDisk` and `digests` are read
 * fresh after any conversion, so the baseline the session holds is the folder as it stands.
 */
export async function finishFolderOpen(
  store: RuntimeStore,
  root: DirectoryHandleLike,
  fs: ArtifactFs,
  loaded: LoadResult,
  onDisk: string | null,
  digests: ReadonlyMap<string, string>,
  extraNotices: readonly string[],
): Promise<OpenOutcome> {
  const notices = [...extraNotices, ...noticesOf(loaded.notices)];
  const droppedFields = droppedFieldsOf(loaded.notices);
  // The folder's session log (project-format §4) is the history a copy opened from it starts with (adopt), or the one a stored copy carries on.
  const folderLog = await folderSessionsOf(fs);
  let baselineText = onDisk ?? '';
  // An identity the open made (epub-metadata.md: the identifier, the language) is written back to the folder before the session starts, so
  // the next open reads the same values and the book keeps its identifier. The project opens even when that write is skipped or fails, with
  // the reason as a notice. A folder another program holds (the MCP server's lock) is not written to here: the writer has not been asked.
  if (loaded.notices.some((notice) => (BACKFILLABLE_FIELDS as readonly string[]).includes(notice.path))) {
    if (await fs.exists(MCP_LOCK_FILE)) {
      notices.push(t`The details Caotang made for this project as it opened were not saved to the folder, because another program, such as the Caotang MCP server, may be using it. The next open may make another set.`);
    } else {
      const report = emptyReport();
      try {
        // A backfill is not a save of the writer's deletions, so it removes no file from the folder: an empty list says so. Each file
        // is checked against the digest taken above, as a save checks it.
        await writeProject(fs, copyState(loaded.state), { now: new Date(), pruneDocumentIds: [], expectedDigests: digests, report });
        baselineText = (await readManifestText(fs)) ?? '';
      } catch (error) {
        notices.push(t`The details Caotang made for this project as it opened could not be saved to the folder, so the next open may make another set. ${{ reason: sentenceOf(messageOf(error)) }}`);
      }
      digests = await digestsAfterWrite(fs, digests, report);
    }
  }
  // The folder's pictures go into the browser's copy as the project opens, so a later open from the list (no folder) reads them too.
  const pictures = await folderPictures(root);
  const projectId = loaded.state.manifest.project.id;
  const nativeId = nativeFolderId(root);
  if (nativeId !== undefined) {
    const cache = await nativeRuntimeStore(nativeId);
    const opened = await openStored(cache, projectId, {
      folder: root, notices, droppedFields, folderLog, assets: pictures, artifactState: loaded.state, copySources: copySourcesFrom(fs),
    });
    await closingOnFailure(opened.session, () => liveInItsFolder(opened, root, baselineText, digests));
    return { kind: 'opened', opened };
  }
  const stored = (await listProjectIds(store)).includes(projectId) ? await readProjectState(store, projectId) : null;
  const sameSources = stored !== null && (await (await sourceShelf()).sameStoredSourceFiles(store, projectId, fs));
  const route = folderOpenRoute({ storedHasId: stored !== null, sameBook: stored !== null && sameBook(stored, loaded.state) && sameSources });
  // A stored copy that differs from the folder is not copied without a word: the writer is asked which version to keep (answerFolderDiffers).
  if (route === 'ask' && stored !== null) {
    const differs: FolderDiffers = {
      projectId,
      projectName: stored.manifest.project.name,
      folderName: root.name,
      root,
      state: loaded.state,
      folderLog,
      notices,
      droppedFields,
      pictures,
      baselineText,
      digests,
    };
    return { kind: 'differs', differs };
  }
  // A stored copy of this book opens as the folder's own session, and another tab's hold on it refuses the open (openStored). Otherwise the
  // folder opens as a new project under its own id.
  const opened =
    route === 'own'
      ? await openStored(store, projectId, { folder: root, notices, droppedFields, folderLog, assets: pictures })
      : await adopt(store, loaded.state, {
        sessions: folderLog, notices, droppedFields, folder: root, assets: pictures, sources: { copy: copySourcesFrom(fs) },
      });
  await bindFolder(opened.session, root, baselineText, digests);
  return { kind: 'opened', opened };
}

/**
 * Whether two states hold the same book: the manifest as the writer serializes it, and the text of every document. The time a save stamps
 * on the manifest (`project.modifiedAt`) is left out: a folder save stamps it on the copy it writes and not on the project this browser
 * keeps, so after any save the two differ there and nowhere else.
 */
function sameBook(stored: ProjectState, folder: ProjectState): boolean {
  if (manifestTextOf(stored, folder.manifest.project.modifiedAt) !== manifestTextOf(folder, folder.manifest.project.modifiedAt)) return false;
  if (stored.documents.size !== folder.documents.size) return false;
  for (const [id, record] of stored.documents) {
    if (folder.documents.get(id)?.body !== record.body) return false;
  }
  return true;
}

/**
 * A state's manifest as the writer serializes it, with `modifiedAt` set to `stamp`, so two manifests compare without the save's stamp. Two
 * things are left out, because they are not the book: `derived` is a cache that a load which finds it empty rebuilds with a new stamp
 * (read.ts), so a folder's copy never carries the stored copy's; and the serializer keeps each node's keys in the order the object was made
 * in, which a project made in this browser and the same project read from its folder do not share, so the keys are sorted.
 */
function manifestTextOf(state: ProjectState, stamp: string): string {
  const manifest = { ...state.manifest, project: { ...state.manifest.project, modifiedAt: stamp } };
  const parsed = JSON.parse(serializeManifest(manifest, PRODUCTION_FORMAT)) as Record<string, unknown>;
  delete parsed.derived;
  return sortedJson(parsed);
}

/** JSON with every object's keys sorted, at every depth, so a value compares the same whatever order its keys were written in. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  });
}
