/**
 * The opens that pause for the writer: a manifest that will not load is offered its recovery (project-format §5), and files whose bytes
 * are not UTF-8 are asked about one by one; each is finished once the writer answers (lifecycle.ts says what the lifecycle promises).
 */

import { t } from '@lingui/core/macro';
import {
  commitRecovery,
  driftOf,
  hasDrift,
  projectFileDigests,
  readProject,
  type ArtifactFs,
  type EncodingIssue,
  type LoadResult,
  type ProjectState,
  type RecoveryOffer,
  type RuntimeStore,
  type SessionRecord,
} from '@caotang/store';

import { applyEncodingDecisions, encodingResultLines, type EncodingDecision } from './encoding-review.js';
import type { FolderDiffers } from './folder-differs.js';
import { finishFolderOpen } from './folder-open.js';
import { folderChanges, type FolderFileChange } from './folder-preview.js';
import { holdFolderCopy, liveInItsFolder, readManifestText } from './folder-save.js';
import type { DirectoryHandleLike } from './fs-access.js';
import { folderSaveVerdict, MCP_LOCK_FILE } from './integrity-model.js';
import { nativeFolderId } from './native-folders.js';
import { folderPictures } from './project-assets.js';
import { adopt, adoptBundle, copySourcesFrom, isUnreadableManifest, openStored, recoveryFor } from './project-bundle.js';
import { closingOnFailure, folderSessionsOf, type Opened } from './project-list.js';
import { nativeRuntimeStore } from './runtime.js';

/* lingui-set comment="Interpolated values: count, path, reason" */

/**
 * A folder or bundle that Caotang can recover but not open as it is. It is read and described, and nothing is written until the
 * writer accepts it (`completeRecovery`). A rebuild loses structure, so its offer says so and needs an explicit yes.
 */
export interface PendingRecovery {
  /** The folder's name, or the bundle's file name, as the dialog names it. */
  readonly name: string;
  /** What the ladder found, and which copy it would open (project-format §5). */
  readonly offer: RecoveryOffer;
  /** The folder, or the unpacked bundle, the recovery reads and, once accepted, writes. */
  readonly fs: ArtifactFs;
  /** The bundle's session log, carried into the working copy. */
  readonly sessions: readonly SessionRecord[];
  /** The folder, when the project is one: its exports are kept there, and its copy is what the recovery replaces. */
  readonly folder: DirectoryHandleLike | null;
  /**
   * The digest of each document and codex file the folder held when the offer was read (folder-digests.ts). Accepting the offer checks the
   * folder against these before it writes, so a file another program changed since is named, not replaced. Empty for a bundle.
   */
  readonly digests: ReadonlyMap<string, string>;
}

/**
 * An open that found files whose bytes are not UTF-8 text (`LoadResult.encodingIssues`), held until
 * the writer answers for each one (`completeEncodingReview`): preview and convert it, or leave it
 * byte-for-byte. Nothing has been written for the files when the pending is handed out — except the
 * recovery write a `recovery` resume already committed, which `cancelNote` then says.
 *
 * The pending carries the filesystem the files live on — the folder's own, the unpacked bundle in
 * memory, or the recovery's target — so the dialog's previews read it and a convert writes back into
 * it before the project is adopted.
 */
export interface PendingEncoding {
  /** What the open is called: the folder's name, or the bundle's file name. */
  readonly name: string;
  /** Each file the load reported, with the guess its bytes gave. */
  readonly issues: readonly EncodingIssue[];
  /** Where the files live and a conversion writes: the folder, the unpacked bundle, or the recovered target. */
  readonly fs: ArtifactFs;
  /** How the open continues once the writer has answered. */
  readonly resume: EncodingResume;
  /** What cancelling should tell the writer happened already: a recovery's write, or '' when nothing ran. */
  readonly cancelNote: string;
}

/** What `completeEncodingReview` needs to continue the open the writer paused. */
export type EncodingResume =
  /** A folder open: routing, baseline and session are all decided after the answers, from a fresh read. */
  | { readonly kind: 'folder'; readonly root: DirectoryHandleLike }
  /** A bundle import: the unpacked bundle's sessions, images and domain files, carried into the adopt. */
  | {
      readonly kind: 'bundle';
      readonly sessions: readonly SessionRecord[];
      readonly assets: Readonly<Record<string, Uint8Array>>;
      readonly coherence: string | undefined;
      readonly tasks: string | undefined;
      readonly sourcesBytes: Uint8Array | undefined;
      readonly sourceFiles: Readonly<Record<string, Uint8Array>>;
    }
  /** An accepted recovery: the write already ran, so the answers are applied and the result adopted. */
  | { readonly kind: 'recovery'; readonly sessions: readonly SessionRecord[]; readonly folder: DirectoryHandleLike | null };

/** What opening a folder or a bundle gives back: the project, open, or a recovery the writer must accept first. */
export type OpenOutcome =
  | { readonly kind: 'opened'; readonly opened: Opened }
  | { readonly kind: 'recover'; readonly recovery: PendingRecovery }
  /** A folder or bundle holding files that are not UTF-8 text: the writer answers for each before the open finishes. */
  | { readonly kind: 'encoding'; readonly encoding: PendingEncoding }
  /** A folder whose project this browser keeps in a different version: the writer chooses which to keep (`answerFolderDiffers`). */
  | { readonly kind: 'differs'; readonly differs: FolderDiffers };

/** What the writer has said about a recovery the folder check asked about: the same lock answer a folder save takes. */
export interface RecoveryAnswers {
  /** Recover although a lock file says another program, such as the Caotang MCP server, may be using the folder (see `FolderSaveAnswers`). */
  readonly lockConfirmed?: boolean;
}

/**
 * Why a recovery was not written: the folder is locked, its `caotang.json` changed after Caotang read it, or a document or codex file in it did
 * (`files`, named in the outcome). Nothing was written either way.
 */
export type RecoveryRefusal = 'locked' | 'changed' | 'files';

/** The result of accepting a recovery: opened, paused on the recovered files' encodings, or refused for one reason the writer must answer first (or reopen the folder for). */
export type RecoveryOutcome =
  | { readonly kind: 'opened'; readonly opened: Opened }
  | { readonly kind: 'encoding'; readonly encoding: PendingEncoding }
  | {
      readonly kind: 'refused';
      readonly reason: RecoveryRefusal;
      /** The document and codex files another program changed, removed or added, in the words the dialog shows (`files` only). */
      readonly files: readonly FolderFileChange[];
    };

/**
 * Accepts a recovery the writer has been offered (project-format §5.3): the recovered project is written as the new manifest,
 * the unreadable one is kept beside it, and the result is opened. Only the recovery dialog calls this, after the writer says yes.
 *
 * A folder is checked when the recovery is accepted, not when it was offered, because another program may have changed it since: its
 * `caotang.json` must still be the text the offer read (`folderSaveVerdict`), and a lock file needs the writer's `lockConfirmed`. A refusal
 * writes nothing. The copy kept beside the new manifest is the text read here, so the bytes kept are the bytes replaced.
 */
export async function completeRecovery(
  store: RuntimeStore,
  recovery: PendingRecovery,
  answers: RecoveryAnswers = {},
): Promise<RecoveryOutcome> {
  let offer = recovery.offer;
  if (recovery.folder !== null) {
    const onDisk = await readManifestText(recovery.fs);
    const verdict = folderSaveVerdict({
      // A folder with no manifest reads as the empty text the offer read too, so only a file that appeared since is a change.
      onDisk: onDisk ?? '',
      baseline: offer.corruptManifest?.contents ?? '',
      locked: await recovery.fs.exists(MCP_LOCK_FILE),
      lockConfirmed: answers.lockConfirmed === true,
      overwriteConfirmed: false,
      filesChanged: false,
    });
    // The baseline is always the offer's text, so `unknown` cannot come back. It is a change if it ever did.
    if (verdict !== 'write') return { kind: 'refused', reason: verdict === 'locked' ? 'locked' : 'changed', files: [] };
    // The document and codex files are checked against the digests the offer read, as a save checks them: a file another program
    // changed since is named, and the recovery writes nothing.
    const drift = driftOf(recovery.digests, await projectFileDigests(recovery.fs));
    if (hasDrift(drift)) return { kind: 'refused', reason: 'files', files: folderChanges(drift, offer.state, new Map()) };
    offer = withPreservedManifest(offer, onDisk);
  }
  await commitRecovery(recovery.fs, offer, { now: new Date() });
  // Files whose bytes are not UTF-8 pause for the writer's answer here too — after the recovery write, which the
  // pending's cancel names. The answers are applied to the recovered copy and the result adopted, as a bundle's are.
  if (offer.encodingIssues.length > 0) {
    return {
      kind: 'encoding',
      encoding: {
        name: recovery.name,
        issues: offer.encodingIssues,
        fs: recovery.fs,
        resume: { kind: 'recovery', sessions: recovery.sessions, folder: recovery.folder },
        cancelNote: t`The recovery was written, and the project’s files are as it left them. The project was not opened.`,
      },
    };
  }
  // The recovery's own notes say which copy was used, and the dialog has already said it, so they are not repeated as field notices.
  return { kind: 'opened', opened: await openRecovered(store, recovery.fs, recovery.folder, offer.state, recovery.sessions, []) };
}

/**
 * Opens a recovered project. In a native folder it opens in that folder (`openRecoveredInItsFolder`). Otherwise it is adopted into this
 * browser's store, and a folder the writer picked in the browser is not the project's home: "Save to folder" stays the writer's action.
 */
async function openRecovered(
  store: RuntimeStore,
  fs: ArtifactFs,
  folder: DirectoryHandleLike | null,
  state: ProjectState,
  sessions: readonly SessionRecord[],
  notices: readonly string[],
): Promise<Opened> {
  if (folder !== null) {
    const opened = await openRecoveredInItsFolder(fs, folder, state, sessions, notices);
    if (opened !== null) return opened;
  }
  const opened = await adopt(store, state, { sessions, notices, folder, sources: { copy: copySourcesFrom(fs) } });
  if (folder !== null) holdFolderCopy(opened.session, folder, (await readManifestText(fs)) ?? '', await projectFileDigests(fs));
  return opened;
}

/**
 * Opens a recovered project in the folder it came from, when that folder is a native one: the recovered state is stored in the
 * folder's own cache under the project id the recovered manifest names — a snapshot rung keeps that id, while a rebuild mints a new
 * one, so the row the cache held before stays beside it and is simply not named by the folder — and the session lives in the folder,
 * so it opens the way a native open opens and every later save writes the folder. Returns `null` for a folder picked in the browser,
 * which is not a project's home; the caller adopts it instead. A pause for non-UTF-8 files goes through here too, so the answers
 * cannot land the project in the browser store (#744).
 */
async function openRecoveredInItsFolder(
  fs: ArtifactFs,
  root: DirectoryHandleLike,
  state: ProjectState,
  sessions: readonly SessionRecord[],
  notices: readonly string[],
): Promise<Opened | null> {
  const nativeRoot = nativeFolderId(root);
  if (nativeRoot === undefined) return null;
  const cache = await nativeRuntimeStore(nativeRoot);
  const opened = await openStored(cache, state.manifest.project.id, {
    folder: root,
    notices,
    droppedFields: [],
    folderLog: sessions,
    assets: await folderPictures(root),
    artifactState: state,
    copySources: copySourcesFrom(fs),
  });
  // The recovery wrote the folder, so the digests are taken as the folder now stands: the next save is checked against what it holds.
  return closingOnFailure(opened.session, async () => {
    await liveInItsFolder(opened, root, (await readManifestText(fs)) ?? '', await projectFileDigests(fs));
    return opened;
  });
}

/**
 * The offer with its preserved copy set to the text on disk when it was checked, so the copy kept is the copy removed. With no file on
 * disk there is nothing to keep, and the offer carries no copy.
 */
function withPreservedManifest(offer: RecoveryOffer, onDisk: string | null): RecoveryOffer {
  if (offer.corruptManifest === undefined) return offer;
  if (onDisk === null) return { ...offer, corruptManifest: undefined };
  return { ...offer, corruptManifest: { path: offer.corruptManifest.path, contents: onDisk } };
}

/**
 * Continues an open that paused on non-UTF-8 files, once the writer has answered (`PendingEncoding`). Each file the
 * writer converted is backed up and rewritten in place first (`applyEncodingDecisions`); then the project is read
 * again — a converted file is plain text now and is imported by the same loader that held it — and the open finishes
 * the way it would have: a folder routes and attaches as `openFolder` does, a bundle is adopted, an accepted recovery
 * adopts its recovered copy. The lines the application of the answers produced are said ahead of the load's own
 * notices, so a file that could not be converted is named rather than silently held.
 */
export async function completeEncodingReview(
  store: RuntimeStore,
  pending: PendingEncoding,
  decisions: readonly EncodingDecision[],
): Promise<OpenOutcome> {
  const result = await applyEncodingDecisions(pending.fs, pending.issues, decisions);
  const { resume } = pending;
  let loaded: LoadResult;
  try {
    loaded = await readProject(pending.fs);
  } catch (error) {
    if (!isUnreadableManifest(error)) throw error;
    // A manifest that can no longer be read — another program touched the folder while the dialog was open — is
    // offered its recovery again, as the open that read it would have offered.
    const folder = resume.kind === 'folder' ? resume.root : resume.kind === 'recovery' ? resume.folder : null;
    const sessions = resume.kind === 'folder' ? await folderSessionsOf(pending.fs) : resume.sessions;
    return {
      kind: 'recover',
      recovery: await recoveryFor(pending.name, pending.fs, sessions, folder, folder === null ? new Map() : await projectFileDigests(pending.fs)),
    };
  }
  const lines = encodingResultLines(result, loaded.state);
  switch (resume.kind) {
    case 'bundle':
      return { kind: 'opened', opened: await adoptBundle(store, loaded, resume, lines) };
    case 'recovery':
      // As the accepted recovery itself would open it: the conversion lines are the whole report, since the recovery
      // dialog already said which copy was used. The answers are what completes the recovery, so a paused one takes the
      // folder path too instead of opening a copy in the browser (#744).
      return { kind: 'opened', opened: await openRecovered(store, pending.fs, resume.folder, loaded.state, resume.sessions, lines) };
    case 'folder':
      return finishFolderOpen(store, resume.root, pending.fs, loaded, await readManifestText(pending.fs), await projectFileDigests(pending.fs), lines);
  }
}
