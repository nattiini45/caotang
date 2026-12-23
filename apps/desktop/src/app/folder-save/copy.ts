/**
 * The folder copy a session holds: the folder's manifest text, the baseline recorded for it, the remembered copy across a
 * reload, binding a folder to a project and the ids a save may remove (lifecycle.ts says what the save promises). Part of the
 * folder save (folder-save.ts); the outcome shapes live in outcome.ts and the save flow in save.ts.
 */
import { isBodyType, MANIFEST_FILE, projectFileTitles, type ArtifactFs, type ProjectState, type WriteReport } from '@caotang/store';
import { rememberedFolder, rememberedFolderCopy, rememberFolder, rememberFolderCopy } from '../folder-memory.js';
import { isSameFolder, type DirectoryHandleLike } from '../fs-access.js';
import type { FolderBaseline, ProjectSession } from '../session.js';

/** The folder's `caotang.json` text, or `null` when the folder has none. */
export async function readManifestText(fs: ArtifactFs): Promise<string | null> {
  return (await fs.exists(MANIFEST_FILE)) ? fs.read(MANIFEST_FILE) : null;
}

/** A write report with nothing in it yet, for a write whose changes the caller records (`digestsAfterWrite`). */
export function emptyReport(): WriteReport {
  return { written: [], rotated: [], dropped: [], pruned: [] };
}

/**
 * The ids of the body nodes a state's tree names, in tree order: a document or a dialogue container, each of which has a body file
 * in `docs/` (project-format §3). A folder copy holds these, so a container deleted from the tree is a deletion the save removes.
 */
function documentIdsOf(state: ProjectState): string[] {
  return state.manifest.tree.filter((node) => isBodyType(node.type)).map((node) => node.id);
}

/**
 * Records the folder copy a session holds: the folder's manifest text, the document ids the copy names, and the digests of the folder's
 * document and codex files with the titles they had (`ProjectSession.setFolderBaseline`, `FolderBaseline`). Every place that takes a
 * folder copy goes through here, so the copy is one record on the session and `saveFolder` checks the folder against it.
 */
export function holdFolderCopy(
  session: ProjectSession,
  folder: DirectoryHandleLike,
  manifestText: string,
  digests: ReadonlyMap<string, string>,
): void {
  session.setFolderBaseline(folder, manifestText, documentIdsOf(session.state), digests, projectFileTitles(session.state));
}

/**
 * Keeps the folder copy the session now holds in the app database, beside the remembered folder (folder-memory.ts `rememberFolderCopy`), so
 * a save after a reload is checked against what the folder held when Caotang last opened it as this project's own or saved to it, rather
 * than asked about as a folder of unknown state. Called only where the copy is the folder's real state (an open as the project's own, a
 * save), never for a copy taken from this browser's version (`answerFolderDiffers` `keep-browser`).
 */
export async function rememberHeldCopy(session: ProjectSession): Promise<void> {
  const copy = session.folderBaseline();
  if (copy === null) return;
  await rememberFolderCopy(session.projectId, {
    folderName: copy.folder.name,
    manifestText: copy.manifestText,
    documentIds: [...copy.documentIds],
    digests: [...copy.digests],
    titles: [...copy.titles],
  });
}

/**
 * Makes `folder` the session's own: the copy it holds is the folder as read, and the project remembers the folder and that copy, so the
 * projects list can reopen it and a save after a reload is checked against it (folder-memory.ts).
 */
export async function bindFolder(
  session: ProjectSession,
  folder: DirectoryHandleLike,
  manifestText: string,
  digests: ReadonlyMap<string, string>,
): Promise<void> {
  holdFolderCopy(session, folder, manifestText, digests);
  await rememberFolder(session.projectId, folder);
  await rememberHeldCopy(session);
}

/**
 * The folder copy kept for this project across a reload (`rememberHeldCopy`), as a baseline for `root`, or `null` when none is kept or it is
 * for another folder: the folder the project remembers must be `root` (`isSameEntry`), or, where no handle is remembered (a folder in the
 * origin's private file system), the kept copy must be of a folder with `root`'s name.
 */
export async function rememberedCopyFor(projectId: string, root: DirectoryHandleLike): Promise<FolderBaseline | null> {
  const kept = await rememberedFolderCopy(projectId);
  if (kept === null) return null;
  const remembered = await rememberedFolder(projectId);
  if (remembered !== null ? !(await isSameFolder(remembered, root)) : kept.folderName !== root.name) return null;
  return {
    folder: root,
    manifestText: kept.manifestText,
    documentIds: [...kept.documentIds],
    digests: new Map(kept.digests),
    titles: new Map(kept.titles),
  };
}

/** The body nodes a folder copy named that the state no longer holds: the only files a save into that folder may remove. */
export function deletedSince(copy: FolderBaseline, state: ProjectState): string[] {
  const present = new Set(documentIdsOf(state));
  return copy.documentIds.filter((id) => !present.has(id));
}

/**
 * The project id a folder's `caotang.json` names, or `undefined` when the text names none (a manifest this check cannot read is not an
 * identity to protect, and the verdict in `saveFolder` deals with it).
 */
export function projectIdOf(manifestText: string): string | undefined {
  try {
    const id = (JSON.parse(manifestText) as { project?: { id?: unknown } } | null)?.project?.id;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}
