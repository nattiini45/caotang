/**
 * The folder copy a session holds, and the save into a folder another writer may share (lifecycle.ts says what the save promises): the
 * baseline every folder open records, the checks a save makes before, during and after it writes, and the refusals it hands the shell.
 */

import { t } from '@lingui/core/macro';
import {
  digestsAfterWrite,
  driftOf,
  FolderDriftError,
  hasDrift,
  isBodyType,
  MANIFEST_FILE,
  projectFileDigests,
  projectFileTitles,
  SessionsShrinkError,
  writeProject,
  writeSessionsFile,
  type ArtifactFs,
  type FolderDrift,
  type ProjectState,
  type WriteReport,
} from '@caotang/store';

import { changedDuringSave, pruneFolderBackups, watchSave } from './folder-guard.js';
import {
  copiedFromOf,
  rememberedFolder,
  rememberedFolderCopy,
  rememberFolder,
  rememberFolderCopy,
} from './folder-memory.js';
import { folderChanges, folderFilePreviewTargets, type FolderFileChange, type FolderFilePreviewTarget } from './folder-preview.js';
import { folderArtifactFs, isSameFolder, type DirectoryHandleLike } from './fs-access.js';
import { folderProjectRoute, folderSaveVerdict, MCP_LOCK_FILE, type FolderSaveVerdict } from './integrity-model.js';
import { nativeFolderId, rememberNativeFolder } from './native-folders.js';
import { pauseProjectServer, projectServerHoldsFolder, resumeProjectServer } from './native-mcp.js';
import { copyState } from './persistence-plan.js';
import { linesNotHeld, sourceShelf } from './project-bundle.js';
import { folderSessionsOf, type Opened } from './project-list.js';
import type { FolderBaseline, ProjectSession } from './session.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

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
async function rememberHeldCopy(session: ProjectSession): Promise<void> {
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
async function rememberedCopyFor(projectId: string, root: DirectoryHandleLike): Promise<FolderBaseline | null> {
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
function deletedSince(copy: FolderBaseline, state: ProjectState): string[] {
  const present = new Set(documentIdsOf(state));
  return copy.documentIds.filter((id) => !present.has(id));
}

/**
 * The project id a folder's `caotang.json` names, or `undefined` when the text names none (a manifest this check cannot read is not an
 * identity to protect, and the verdict in `saveFolder` deals with it).
 */
function projectIdOf(manifestText: string): string | undefined {
  try {
    const id = (JSON.parse(manifestText) as { project?: { id?: unknown } } | null)?.project?.id;
    return typeof id === 'string' ? id : undefined;
  } catch {
    return undefined;
  }
}

/** The exact folder state shown by an overwrite question. */
export interface FolderOverwriteSnapshot {
  readonly manifestText: string | null;
  readonly digests: ReadonlyMap<string, string>;
}

function folderOverwriteSnapshotMatches(snapshot: FolderOverwriteSnapshot, manifestText: string | null, digests: ReadonlyMap<string, string>): boolean {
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
      /** The unchanged folder state the writer saw in the overwrite question. */
      readonly overwriteSnapshot: FolderOverwriteSnapshot;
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

/** The exact folder state a save refusal associates with its overwrite question. */
export function folderOverwriteSnapshotFor(outcome: FolderSaveOutcome): FolderOverwriteSnapshot | undefined {
  return folderOverwriteSnapshots.get(outcome);
}

const NO_DRIFT: FolderDrift = { changed: [], removed: [], added: [] };

/**
 * A refusal naming the files `drift` changed, with the bounded preview targets for them, kept with the folder state its overwrite question
 * shows (`folderOverwriteSnapshotFor`).
 */
function refusal(
  reason: FolderSaveRefusal['reason'],
  drift: FolderDrift,
  state: ProjectState,
  heldTitles: ReadonlyMap<string, string>,
  snapshot: FolderOverwriteSnapshot,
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
  folderOverwriteSnapshots.set(outcome, snapshot);
  return outcome;
}

/** What a copy opened from a folder says when it is asked to save into that folder: a copy of the book, not the book. */
function copyCannotSaveIntoFolder(): string {
  return t`This copy cannot be saved into that folder. It is a second copy of the book the folder holds, and saving it there would change the folder’s book into this copy. Nothing was written. Save this copy to a new folder, or export a backup.`;
}

/**
 * Write the project's current state into a folder as an artifact (project-format §4), when the folder still holds the copy this
 * session last loaded or saved (`folderSaveVerdict`). Otherwise nothing is written, and the reason is returned for the shell to ask about.
 * Only the documents this session deleted are removed from `docs/`: a file another writer put in the folder stays where it is.
 */
export async function saveFolder(
  session: ProjectSession,
  root: DirectoryHandleLike,
  answers: FolderSaveAnswers = {},
): Promise<FolderSaveOutcome> {
  // Another tab holds newer text, which this session stopped on (persistence.ts). Writing this state into a folder would replace that text.
  if (session.persistence.isStopped()) {
    throw new Error('This tab cannot save: another tab has newer text for this project. Export a backup to keep the words in this tab.');
  }
  await session.settle();
  return withFolderWrite(session, () => writeFolder(session, root, answers, false));
}

/**
 * Runs a write into the open folder with the copy the session holds marked out of date until the write ends: the copy advances only
 * as the save finishes, however many files it re-digests, and a reader of the folder waits for that instead of judging a save in
 * progress as another program's edit (#778).
 */
async function withFolderWrite<T>(session: ProjectSession, work: () => Promise<T>): Promise<T> {
  session.beginFolderWrite();
  try {
    return await work();
  } finally {
    session.endFolderWrite();
  }
}

async function writeFolder(
  session: ProjectSession, root: DirectoryHandleLike, answers: FolderSaveAnswers, nativeAutosave: boolean,
): Promise<FolderSaveOutcome> {
  const fs = folderArtifactFs(root);
  const onDisk = await readManifestText(fs);
  // Whose project the folder holds (`folderProjectRoute`). A separate copy made from the folder's own book has an id of its own (adopt), and
  // writing it there would turn the folder's book into the copy, so that save is refused, before anything is written and whatever the
  // writer answers. Any other project is asked about (`unknown`), and this project's own earlier save is never called another project.
  const route = folderProjectRoute({
    folderId: onDisk === null ? undefined : projectIdOf(onDisk),
    ownId: session.state.manifest.project.id,
    copiedFrom: session.copiedFrom() ?? (await copiedFromOf(session.projectId)),
  });
  if (route === 'original') throw new Error(copyCannotSaveIntoFolder());
  // The copy this session holds is a baseline only for the folder it was taken from (`FolderBaseline`). A folder holding this project's own
  // earlier save, which this session holds no copy of (after a reload), is compared with the copy kept for it across the reload. Any other
  // folder is compared with nothing.
  const copy = session.folderBaseline();
  let held = copy !== null && (await isSameFolder(copy.folder, root)) ? copy : null;
  if (!nativeAutosave && held === null && route === 'own') held = await rememberedCopyFor(session.projectId, root);
  const heldTitles = held?.titles ?? new Map<string, string>();
  // What the folder holds now, digested before anything is compared or written, so the check and the write see the same files.
  const before = await projectFileDigests(fs);
  const beforeSnapshot = { manifestText: onDisk, digests: before };
  const drift = held === null ? NO_DRIFT : driftOf(held.digests, before);
  // The lock a folder holds is another writer's, except the one this app's own MCP server took: that server serves this folder and the
  // pause below stops it while the save writes, so it waits for no one (native-mcp.ts, desktop.md §The project's own MCP server).
  const ownServer = await projectServerHoldsFolder(nativeFolderId(root));
  const lockedBefore = !ownServer && (await fs.exists(MCP_LOCK_FILE));
  const verdict = folderSaveVerdict({
    onDisk,
    baseline: held?.manifestText ?? null,
    locked: lockedBefore,
    lockConfirmed: answers.lockConfirmed === true,
    overwriteConfirmed: answers.overwriteConfirmed === true
      && answers.overwriteSnapshot !== undefined
      && folderOverwriteSnapshotMatches(answers.overwriteSnapshot, onDisk, before),
    filesChanged: folderChanges(drift, session.state, heldTitles).length > 0,
    sameProject: route === 'own',
  });
  if (verdict !== 'write') {
    return refusal(verdict, drift, session.state, heldTitles, beforeSnapshot, verdict === 'changed' && onDisk === null ? { removed: true } : {});
  }
  const report = emptyReport();
  const now = new Date();
  // A file the write replaces or removes that this session did not last write is copied to .caotang-backup first, and checked once more
  // as it is copied (folder-guard.ts).
  const watch = watchSave(fs, { now, expected: before, held: held === null ? null : held.digests, report });
  // The copy can change the session — a picture it writes is a change of its own — so the state this save writes and the hook
  // warnings that describe it are both read after the copy, inside the pause below.
  let written: ProjectState | undefined;
  let warnings: readonly string[] = [];
  // **The pause.** The server this app runs serves the same folder, so it is paused from the first file this save writes to the last:
  // a write tool is refused rather than starting between the digest check above and a rename below, and the pause is answered only
  // once the writes the server had already admitted have finished (gate.ts, native-mcp.ts). A pause that cannot be confirmed stops the
  // save here, in the words the folder's own lock gets, and the writer can save anyway through the same confirmation.
  if (!(await pauseProjectServer())) return refusal('locked', NO_DRIFT, session.state, heldTitles, beforeSnapshot);
  const stopped = await (async (): Promise<FolderSaveOutcome | null> => {
    // The session log is written first, so a log the folder cannot take refuses the save before any project file is written (writeFolderLog).
    if (!nativeAutosave) await writeFolderLog(session, fs);
    // The pictures are copied before the manifest names them, so the folder never holds a manifest without the files it names. A folder
    // holding a different file under one of those names is refused here, before anything is written (project-assets.ts).
    await session.assets.copyTo(root);
    await (await sourceShelf()).copyStoredSourceFiles(session.runtimeStore(), session.projectId, watch.fs);
    const state = copyState(session.state);
    // As with documents, only the copy's own folder can hold skill files and memory notes this session removed. Any other folder keeps every file it has.
    if (held === null) {
      state.removedSkillFiles.clear();
      state.removedAgentFiles.clear();
    }
    written = state;
    warnings = session.saveHookWarnings();
    try {
      await writeProject(watch.fs, state, {
        now,
        // Only the copy's own folder can hold documents this session deleted. Any other folder keeps every file it has.
        pruneDocumentIds: held === null ? [] : deletedSince(held, session.state),
        // Each file is checked against the digest the folder held just before this save, as it is written or removed.
        expectedDigests: before,
        report,
      });
      return null;
    } catch (error) {
      if (!(error instanceof FolderDriftError)) throw error;
      // Another program changed a file after the check above, and the write stopped before that file. The copy keeps the digests of what this
      // save did write and of no other, so the next save still sees that other change. Nothing it changed is overwritten.
      if (held !== null) session.setFolderBaseline(root, held.manifestText, held.documentIds, await digestsAfterWrite(fs, before, error.partial), held.titles);
      const snapshot = { manifestText: await readManifestText(fs), digests: await projectFileDigests(fs) };
      return refusal('files', { changed: [...error.paths], removed: [], added: [] }, session.state, heldTitles, snapshot, { partial: true });
    }
  })().finally(resumeProjectServer);
  if (stopped !== null) return stopped;
  // A skill file or forgotten memory note the folder no longer holds is no longer owed a removal.
  if (held !== null && written !== undefined) {
    for (const key of ['removedSkillFiles', 'removedAgentFiles'] as const) {
      for (const path of [...session.state[key]]) if (!written[key].has(path)) session.state[key].delete(path);
    }
  }
  // What is on disk now is what the next save is checked against, so it is read back rather than assumed, with one exception: a file another
  // program changed while the save wrote (the folder's files are digested again and compared with what the save left, folder-guard.ts) is
  // not taken as this save's own, so the next save asks about it. The same goes for caotang.json.
  const settled = await changedDuringSave(fs, before, watch);
  const writtenManifest = watch.manifestText();
  const currentManifestText = await readManifestText(fs);
  const manifestNow = currentManifestText ?? '';
  const afterSnapshot = { manifestText: currentManifestText, digests: settled.currentDigests };
  const manifestMoved = writtenManifest !== undefined && manifestNow !== writtenManifest;
  holdFolderCopy(session, root, manifestMoved ? writtenManifest : manifestNow, settled.digests);
  // The findings file goes beside the project, and stays in step with it from now on (coherence.md §3).
  if (!nativeAutosave) {
    await session.attachCoherenceFolder(root);
    await session.attachTasksFolder(root);
    // The project remembers the folder it was saved to, so the projects list can reopen it with one click (folder-memory.ts).
    await rememberFolder(session.projectId, root);
    await rememberHeldCopy(session);
  }
  const backup = watch.backup();
  if (backup !== undefined) await pruneFolderBackups(fs);
  // The lock is read again: a server that took the folder while the save wrote may have read half of it. The app's own server holds it
  // all along, so only another server's lock appearing is that.
  const lockAppeared = !ownServer && !lockedBefore && (await fs.exists(MCP_LOCK_FILE));
  const afterTitles = session.folderBaseline()?.titles ?? new Map<string, string>();
  if (manifestMoved || hasDrift(settled.drift)) {
    return refusal(manifestMoved ? 'changed' : 'files', settled.drift, session.state, afterTitles, afterSnapshot, { after: true });
  }
  if (lockAppeared) return refusal('locked', NO_DRIFT, session.state, afterTitles, afterSnapshot, { after: true });
  return { kind: 'saved', ...(backup === undefined ? {} : { backup }), ...(warnings.length === 0 ? {} : { warnings }) };
}

/**
 * Writes the session log into the folder as `sessions.jsonl` (project-format §4). The folder's own lines come first, as they are, and the
 * browser copy's lines the folder does not hold follow them. The file is only appended to (sessions.ts `writeSessionsFile`), so no line the
 * folder holds is dropped or reordered, and a damaged line is kept as it is. A log that differs from the browser's copy is merged, not
 * refused, and it is written before any project file, so a save that stops after this step has lost nothing.
 */
async function writeFolderLog(session: ProjectSession, fs: ArtifactFs): Promise<void> {
  const folderLog = await folderSessionsOf(fs);
  const browserLog = await session.sessionLog();
  try {
    await writeSessionsFile(fs, [...folderLog, ...linesNotHeld(browserLog, folderLog)]);
  } catch (error) {
    // The folder's record is read again by the write. It can only differ from the read above when another program wrote it in between.
    if (error instanceof SessionsShrinkError) {
      throw new Error('The folder’s record of writing sessions changed while Caotang was saving it. Nothing was written. Save again.', { cause: error });
    }
    throw error;
  }
}

/**
 * Makes a session opened from a native folder live in that folder: the copy it holds is the folder's as it stands, every later save
 * writes the folder through the one writer (`writeFolder`), and the folder is in the recent list. Both the open path and an accepted
 * recovery route here, so a project cannot open looking like a folder's while saving somewhere else (#744).
 */
export async function liveInItsFolder(
  opened: Opened,
  root: DirectoryHandleLike,
  baselineText: string,
  digests: ReadonlyMap<string, string>,
): Promise<void> {
  holdFolderCopy(opened.session, root, baselineText, digests);
  opened.session.persistence.setArtifactSaver(async () => {
    const outcome = await withFolderWrite(opened.session, () => writeFolder(opened.session, root, {}, true));
    if (outcome.kind === 'refused') throw new Error(t`The project folder changed outside Caotang or is in use. Reopen it before saving.`);
  });
  const nativeId = nativeFolderId(root);
  if (nativeId !== undefined) await rememberNativeFolder(nativeId);
}
