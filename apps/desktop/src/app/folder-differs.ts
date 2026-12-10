/**
 * A folder whose project this browser keeps in a version that differs from the folder's, and the writer's answer to it: use the folder's
 * version, keep this browser's and save it there, or open the folder as a separate copy (lifecycle.ts, `FolderOpenRoute` `ask`).
 */

import { t } from '@lingui/core/macro';
import { messageOf } from '@caotang/ids';
import {
  bodyNamesOf,
  DOCS_DIR,
  isBodyType,
  listProjectIds,
  MemoryArtifactFs,
  projectFileDigests,
  readProjectState,
  readSessions,
  removeDocument,
  writeProject,
  writeProjectState,
  type ProjectState,
  type RuntimeStore,
  type SessionRecord,
} from '@caotang/store';

import {
  copiedFromOf,
  rememberCopiedFrom,
  rememberedFolder,
  rememberedFolderCopy,
  rememberFolder,
  rememberFolderCopy,
  type RememberedFolderCopy,
} from './folder-memory.js';
import { bindFolder, holdFolderCopy } from './folder-save.js';
import { folderArtifactFs, type DirectoryHandleLike } from './fs-access.js';
import { keepBrowserDigests, type FolderDiffersAnswer } from './integrity-model.js';
import { copyState } from './persistence-plan.js';
import { adopt, copySourcesFrom, exportStoredBundle, importBundle, linesNotHeld, openStored, type AdoptOptions } from './project-bundle.js';
import { removeProject, type Opened } from './project-list.js';
import { completeEncodingReview } from './project-recovery.js';
import type { ProjectSession } from './session.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

/**
 * A folder whose project this browser keeps, in a version that differs from the folder's (`FolderOpenRoute` `ask`): everything the open
 * read, held until the writer answers, so the answer opens the project without reading the folder again. Nothing has been written for it.
 */
export interface FolderDiffers {
  readonly projectId: string;
  /** The project's name as this browser keeps it. */
  readonly projectName: string;
  readonly folderName: string;
  readonly root: DirectoryHandleLike;
  /** The folder's version of the project, as the open read it. */
  readonly state: ProjectState;
  readonly folderLog: readonly SessionRecord[];
  readonly notices: readonly string[];
  readonly droppedFields: readonly string[];
  readonly pictures: Readonly<Record<string, Uint8Array>>;
  /** The folder's `caotang.json` text and the digests of its files, as the open read them: the baseline a later save is checked against. */
  readonly baselineText: string;
  readonly digests: ReadonlyMap<string, string>;
}

/**
 * Opens a folder whose version differs from this browser's, the way the writer chose (`FolderDiffersAnswer`):
 * - `use-folder`: this browser's copy is removed and the folder's version takes its place, under the same id, with the writing history of
 *   both (each session line once). The folder is then the project's own, and later saves go back to it.
 * - `keep-browser`: this browser's copy opens with the folder attached, and `saveToFolder` asks the workspace to save it there. The save is
 *   checked against the folder as it stands, with this browser's version of each file it holds (`keepBrowserDigests`), so a document the
 *   save would write over is named in the changed-documents question first, and nothing is written until the writer answers.
 * - `separate-copy`: the folder opens as a second project with its own id, as it did before the question existed (adopt).
 */
export async function answerFolderDiffers(store: RuntimeStore, differs: FolderDiffers, answer: FolderDiffersAnswer): Promise<Opened> {
  const { root } = differs;
  const folderVersion = (sessions: readonly SessionRecord[]): AdoptOptions => ({
    sessions,
    notices: differs.notices,
    droppedFields: differs.droppedFields,
    folder: root,
    assets: differs.pictures,
    sources: { copy: copySourcesFrom(folderArtifactFs(root)) },
  });
  if (answer === 'separate-copy') {
    const opened = await adopt(store, differs.state, folderVersion(differs.folderLog));
    holdFolderCopy(opened.session, root, differs.baselineText, differs.digests);
    return opened;
  }
  if (answer === 'use-folder') {
    const storedLog = await readSessions(store, differs.projectId);
    // This browser's copy is held in memory as a bundle before it is removed (its state, session log, pictures and findings), so an adopt
    // that fails puts it back rather than leaving the writer with neither version in this browser. The bundle is the app's own safety
    // net, so it is made as an internal copy: a file this load declined because its bytes are not UTF-8 is omitted and named in its
    // notices rather than refused, which would make 'use-folder' impossible for exactly the projects that hold such a file.
    const kept = await exportStoredBundle(store, differs.projectId, 'internal');
    // The files this load declined are held beside the bundle, because their record lives on the state and not in `caotang.json` (`HeldFiles`).
    const keptHeld = await heldFilesOf(store, differs.projectId);
    // So are the records folder-memory.ts keeps for it, which the removal forgets.
    const keptRecords: KeptFolderRecords = {
      folder: await rememberedFolder(differs.projectId),
      folderCopy: await rememberedFolderCopy(differs.projectId),
      copiedFrom: await copiedFromOf(differs.projectId),
    };
    // The removal takes the project's lease, so a copy another tab has open is refused here, before anything changes.
    await removeProject(store, differs.projectId);
    let opened: Opened;
    try {
      opened = await adopt(store, differs.state, folderVersion([...differs.folderLog, ...linesNotHeld(storedLog, differs.folderLog)]));
    } catch (error) {
      // The copy is put back, best-effort: the writer is told both reasons — the adopt's own, and the put-back's if that failed too — and
      // the adopt's error is the cause, so nothing about it is lost.
      const restoreFailure = await restoreBrowserCopy(store, differs.projectId, kept.bytes, keptRecords, keptHeld);
      const adoptReason = messageOf(error);
      if (restoreFailure !== null) {
        throw new Error(
          `The folder's version could not be opened (${adoptReason}), and this browser's copy could not be put back (${restoreFailure.message}).`,
          { cause: error },
        );
      }
      // The failure is the only moment anyone learns what the safety copy does not hold: a file it left out is a file the
      // restored copy lacks, so its notice rides out with the failure. The folder the writer chose still holds the text.
      if (kept.omissions.length === 0) throw error;
      throw new Error(
        `${adoptReason} The copy of the project this browser kept, and that was put back, does not hold every file: ${kept.omissions.join(' ')}`,
        { cause: error },
      );
    }
    await bindFolder(opened.session, root, differs.baselineText, differs.digests);
    return opened;
  }
  // This browser's version opens as the folder's session. The folder's own load notices are about a version the writer set aside, so
  // they are not said, and the folder's pictures do not replace this browser's.
  const opened = await openStored(store, differs.projectId, { folder: root, notices: [], droppedFields: [], folderLog: differs.folderLog, assets: {} });
  const browser = new MemoryArtifactFs();
  // The probe is a copy the app keeps for itself — only the digests are read from it — so it is written as an internal copy, which
  // leaves out a codex file the load held and writes a held document as the empty document the browser's own copy shows.
  await writeProject(browser, copyState(opened.session.state), { now: new Date(), copyFor: 'internal' });
  // The digest of a held document is the digest of that empty document, not of the file in the folder, so it is left out of the
  // probe: the save is checked against the folder's own digest for it, and does not ask the writer about a file that never changed.
  const digests = await projectFileDigests(browser);
  for (const name of opened.session.state.declinedDocFiles) digests.delete(`${DOCS_DIR}/${name}`);
  holdFolderCopy(opened.session, root, differs.baselineText, keepBrowserDigests(digests, differs.digests));
  return { ...opened, saveToFolder: root };
}

/**
 * Puts this browser's copy of a project back from the bundle `answerFolderDiffers` held before it removed the copy, after the folder's
 * version failed to take its place. Whatever the failed adopt left under the id is removed first, so the copy comes back under its own id
 * (an import into a taken id would make a second copy), and the held files go back with it (`applyHeldFiles`). The restored session is
 * closed at once: the caller reports the adopt's failure, and the project is in the projects list as it was. Only the version history of
 * earlier bodies (the store's snapshots) is not in a bundle.
 *
 * **Every step of the put-back is tried, whatever the one before it did.** A write of the held files that fails must not skip the close of
 * the session — the project's lease would stay held by a session nobody has, and the projects list would refuse the copy that was just put
 * back — nor the records the removal forgot. The first failure is the one reported, and `null` when every step worked.
 */
async function restoreBrowserCopy(
  store: RuntimeStore,
  projectId: string,
  bytes: Uint8Array,
  records: KeptFolderRecords,
  held: HeldFiles,
): Promise<Error | null> {
  let failure: unknown = null;
  const step = async (what: () => Promise<void>): Promise<void> => {
    try {
      await what();
    } catch (error) {
      failure = failure ?? error;
    }
  };
  const opened: { session: ProjectSession | null } = { session: null };
  await step(async () => {
    if ((await listProjectIds(store)).includes(projectId)) await removeProject(store, projectId);
    const restored = await importBundle(store, bytes, t`this browser’s copy`);
    // A bundle this browser itself exported should never pause on encodings — a declined file rides the bundle as the
    // UTF-8 text the load kept for it. If one ever does, leaving every file is the safe answer: nothing is converted.
    const settled = restored.kind === 'encoding' ? await completeEncodingReview(store, restored.encoding, []) : restored;
    if (settled.kind !== 'opened') return;
    opened.session = settled.opened.session;
    applyHeldFiles(settled.opened.session.state, held);
    await writeProjectState(store, settled.opened.session.state, { now: new Date() });
  });
  const session = opened.session;
  if (session !== null) await step(() => session.close());
  await step(async () => {
    // The removal forgot the records the project kept beside it: they are kept again as they were, so the projects list still offers the
    // folder, a save to it is checked against the folder copy last seen there, and a separate copy is still refused in its original's folder.
    if (records.folder !== null) await rememberFolder(projectId, records.folder);
    if (records.folderCopy !== null) await rememberFolderCopy(projectId, records.folderCopy);
    if (records.copiedFrom !== null) await rememberCopiedFrom(projectId, records.copiedFrom);
  });
  if (failure === null) return null;
  return failure instanceof Error ? failure : new Error(String(failure));
}

/**
 * The files a load held: the documents and codex files whose bytes are not UTF-8, and the text the load kept for the files it declined
 * for another reason. Their record lives on the state and not in `caotang.json`, so a bundle cannot carry all of it: the internal copy
 * writes an empty document in place of a held one and leaves a held codex file out (the store's `WriteOptions.copyFor`). They are held in
 * memory beside the bundle instead, so the copy that is put back is the copy that was held.
 */
interface HeldFiles {
  readonly declinedDocFiles: readonly string[];
  readonly declinedCodexFiles: readonly string[];
  readonly declinedText: ReadonlyMap<string, string>;
}

/** The held files of the stored copy, read before `answerFolderDiffers` removes it. */
async function heldFilesOf(store: RuntimeStore, projectId: string): Promise<HeldFiles> {
  const state = await readProjectState(store, projectId);
  return {
    declinedDocFiles: [...state.declinedDocFiles],
    declinedCodexFiles: [...state.declinedCodexFiles],
    declinedText: new Map(state.declinedText),
  };
}

/**
 * Puts the held files back on a restored state: the files the load declined are named again, and the body of a document it held is
 * dropped, because the internal copy wrote an empty document in its place and a state that holds that body would write it over the
 * author's file.
 */
function applyHeldFiles(state: ProjectState, held: HeldFiles): void {
  state.declinedDocFiles.clear();
  for (const name of held.declinedDocFiles) state.declinedDocFiles.add(name);
  state.declinedCodexFiles.clear();
  for (const name of held.declinedCodexFiles) state.declinedCodexFiles.add(name);
  state.declinedText.clear();
  for (const [path, text] of held.declinedText) state.declinedText.set(path, text);
  for (const node of state.manifest.tree) {
    if (!isBodyType(node.type)) continue;
    if (!bodyNamesOf(node).some((name) => held.declinedDocFiles.includes(name))) continue;
    removeDocument(state, node.id);
  }
}

/** The folder-memory.ts records of a project, read before `answerFolderDiffers` removes this browser's copy, so a failed adopt puts them back. */
interface KeptFolderRecords {
  readonly folder: DirectoryHandleLike | null;
  readonly folderCopy: RememberedFolderCopy | null;
  readonly copiedFrom: string | null;
}
