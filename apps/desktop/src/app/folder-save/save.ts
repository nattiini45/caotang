/**
 * The save into a folder another writer may share: the checks before, during and after the write, the refusals it hands the
 * shell, the session log merge and the native autosave. Part of the folder save (folder-save.ts); the folder copy helpers live
 * in copy.ts and the outcome shapes in outcome.ts.
 */
import { t } from '@lingui/core/macro';
import { digestsAfterWrite, driftOf, FolderDriftError, hasDrift, projectFileDigests, SessionsShrinkError, writeProject, writeSessionsFile, type ArtifactFs, type ProjectState } from '@caotang/store';
import { changedDuringSave, pruneFolderBackups, watchSave } from '../folder-guard.js';
import { copiedFromOf, rememberFolder } from '../folder-memory.js';
import { folderChanges } from '../folder-preview.js';
import { folderArtifactFs, isSameFolder, type DirectoryHandleLike } from '../fs-access.js';
import { folderProjectRoute, folderSaveVerdict, MCP_LOCK_FILE } from '../integrity-model.js';
import { nativeFolderId, rememberNativeFolder } from '../native-folders.js';
import { pauseProjectServer, projectServerHoldsFolder, resumeProjectServer } from '../native-mcp.js';
import { copyState } from '../persistence-plan.js';
import { linesNotHeld, sourceShelf } from '../project-bundle.js';
import { folderSessionsOf, type Opened } from '../project-list.js';
import type { ProjectSession } from '../session.js';
import { deletedSince, emptyReport, holdFolderCopy, projectIdOf, readManifestText, rememberHeldCopy, rememberedCopyFor } from './copy.js';
import { NO_DRIFT, copyCannotSaveIntoFolder, folderOverwriteSnapshotMatches, refusal, type FolderOverwriteSnapshot, type FolderSaveAnswers, type FolderSaveOutcome } from './outcome.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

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
  const before = new Map(await projectFileDigests(fs));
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
    const shelf = await sourceShelf();
    // The shelf identity is captured before each source artifact preflight, so a change during it or later re-enumerates.
    let preflightShelf = session.state.sources;
    // A stored source artifact the folder holds with other bytes refuses the save before the log or a picture is written, so the refusal
    // leaves the folder as it was (preflightStoredSourceFiles).
    let sources = await shelf.preflightStoredSourceFiles(session.runtimeStore(), session.projectId, watch.fs);
    // The session log is written first, so a log the folder cannot take refuses the save before any project file is written (writeFolderLog).
    if (!nativeAutosave) await writeFolderLog(session, fs);
    // What a save returns when another program changed a project file after the check above, before the file or metadata it would replace:
    // the write stopped partly, the copy keeps the digests of what this save did write and of no other, and nothing it changed is overwritten.
    // A folder that cannot be read in full after the partial write gives the refusal without an overwrite snapshot: overwriting then needs a
    // fresh comparison that reads the whole folder.
    const partialDrift = async (paths: readonly string[]): Promise<FolderSaveOutcome> => {
      if (held !== null) {
        try {
          session.setFolderBaseline(root, held.manifestText, held.documentIds, await digestsAfterWrite(fs, held.digests, report), held.titles);
        } catch {
          // The digests cannot be read now; the copy keeps the baseline it held and the next comparison sees the change.
        }
      }
      let snapshot: FolderOverwriteSnapshot | undefined;
      try {
        const manifestText = await readManifestText(fs);
        snapshot = { manifestText, digests: await projectFileDigests(fs) };
      } catch {
        snapshot = undefined;
      }
      return refusal('files', { changed: [...paths], removed: [], added: [] }, session.state, heldTitles, snapshot, { partial: true });
    };
    // The pictures are copied before the manifest names them, so the folder never holds a manifest without the files it names. A folder
    // holding a different file under one of those names is refused here, before anything is written (project-assets.ts).
    await session.assets.copyTo(root);
    // The shelf a preflight enumerated is the shelf the selection and publication snapshot must hold: a command that
    // replaces the shelf during the preflight, the runtime sweep or the copy enumerates the stored artifacts again
    // before anything is selected for publication.
    let state: ProjectState | undefined;
    for (;;) {
      if (session.state.sources !== preflightShelf) {
        preflightShelf = session.state.sources;
        // The pictures are copied by now, so a source another program has given other bytes since the last preflight is a partial save,
        // not the preflight's refusal that nothing was written.
        const edited: string[] = [];
        for (const path of await shelf.recheckStoredSourceFiles(watch.fs, sources.matched)) if (await watch.fs.exists(path)) edited.push(path);
        edited.push(...(await shelf.presentStoredSourceFiles(session.runtimeStore(), session.projectId, watch.fs, sources.missing)).differing);
        if (edited.length > 0) return partialDrift(edited);
        sources = await shelf.preflightStoredSourceFiles(session.runtimeStore(), session.projectId, watch.fs);
        if (session.state.sources !== preflightShelf) continue;
      }
      const store = session.runtimeStore();
      const sweep = session.sourceProjectionSweep();
      // The destination folder's own shelf and recovery generations are protected during the runtime sweep, so a projection
      // only the folder's recovery shelf names survives to be copied back into the folder instead of being deleted first.
      const destination = shelf.destinationSweepReader(watch.fs, sweep);
      // Without a baseline nothing is removed from the folder, so a projection it holds too stays in the browser copy as well: the two
      // would otherwise differ by a file the writer cannot see, and reopening would ask which to keep.
      const inBoth = held === null ? [...sources.matched.keys()] : [];
      await shelf.sweepStoredSourceProjections(store, session.projectId, async () => {
        const references = await destination();
        return { ...references, preserved: [...references.preserved, ...inBoth] };
      });
      // A shelf that changed during the sweep has projections the preflight did not enumerate yet: enumerate again.
      if (session.state.sources !== preflightShelf) continue;
      const reachable = session.sourceProjectionReach();
      // Copy a missing re-extraction projection only when the destination shelf, its recovery generations or the session's undo reach needs it.
      const toCopy = await shelf.missedSourceArtifactsForFolder(watch.fs, sources.missing, reachable);
      // A source artifact the preflight found missing can appear while the pictures are copied: one holding the stored bytes is left as it is
      // (its digest joins the baseline); one holding other bytes, or unreadable, stops the save as partial drift before metadata is written.
      // The matched sources and any identical arrivals are rechecked before metadata is written: a file accepted as identical
      // can change while another source is copied, which would leave the new shelf and manifest naming other bytes.
      const verifiedSources = new Map(sources.matched);
      // A matched path the folder did not hold when the save began arrived identical since, and only a re-enumeration found it.
      for (const [path, digest] of sources.matched) if (!before.has(path)) before.set(path, digest);
      // A source this save already wrote and now finds missing was deleted by another program: stop rather than write it back.
      const deleted = toCopy.filter((path) => watch.written.has(path));
      if (deleted.length > 0) return partialDrift(deleted);
      // The paths this save has yet to write. A retry after a collision looks only at these, and the final recheck covers the rest.
      let pending: readonly string[] = toCopy;
      for (let attempt = 0; pending.length > 0; attempt += 1) {
        const plan = await shelf.presentStoredSourceFiles(store, session.projectId, watch.fs, pending);
        for (const { path, digest } of plan.identical) {
          before.set(path, digest);
          verifiedSources.set(path, digest);
        }
        if (plan.differing.length > 0) return partialDrift(plan.differing);
        // A path the folder held when the save began and no longer holds was deleted by another program: no retry can write it.
        const gone = plan.copy.filter((path) => before.has(path));
        if (gone.length > 0) return partialDrift(gone);
        let copied = 0;
        try {
          for (const path of plan.copy) {
            await shelf.copyStoredSourceFiles(store, session.projectId, watch.fs, [path]);
            copied += 1;
          }
          pending = [];
        } catch (error) {
          if (!(error instanceof FolderDriftError)) throw error;
          // A path appeared between the recheck and its write; the next pass compares it with the stored bytes, or reports the drift.
          if (attempt >= toCopy.length) return partialDrift(error.paths);
          pending = plan.copy.slice(copied);
          for (const [path, digest] of watch.written) if (toCopy.includes(path)) verifiedSources.set(path, digest);
        }
      }
      // A source artifact that matched at preflight (or arrived identical) but changed while the pictures or another source were copied
      // would leave the new shelf and manifest naming other bytes, so the save stops before writing them.
      const changedSources = await shelf.recheckStoredSourceFiles(watch.fs, verifiedSources);
      if (changedSources.length > 0) return partialDrift(changedSources);
      if (session.state.sources !== preflightShelf) continue;
      state = copyState(session.state);
      break;
    }
    if (state === undefined) throw new Error('the folder save did not capture the project state');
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
      // The new shelf is on disk, so only now does the copy's own folder drop an unreachable re-extraction projection; any other folder keeps every file it holds.
      // The sweep reads the shelf this save wrote, and a removal that cannot be made leaves the file: the save has already completed and is not reported as failed.
      if (held !== null) {
        try {
          await shelf.sweepFolderSourceProjections(watch.fs, session.sourceProjectionSweep(state.sources), session.projectId);
        } catch {
          // The unreachable projection stays in the folder; it costs room, not words.
        }
        try {
          // The shelf write may have rotated the destination's oldest recovery generation out: sweep runtime projections again
          // against the refreshed destination references and the saved snapshot, so the two stores stay equal on reopen.
          await shelf.sweepStoredSourceProjections(session.runtimeStore(), session.projectId, shelf.destinationSweepReader(watch.fs, session.sourceProjectionSweep(state.sources)));
        } catch {
          // Best effort: a runtime projection left behind is removed by the next save.
        }
      }
      return null;
    } catch (error) {
      if (!(error instanceof FolderDriftError)) throw error;
      return partialDrift(error.paths);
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
