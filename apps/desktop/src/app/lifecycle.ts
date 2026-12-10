/**
 * Project-level operations: create, open, list, remove, export, import, and the folder open and save. None of these is a bus command — a project's existence is not an edit
 * to it — so each one builds or reads a `ProjectState` and hands it to a session. They live in project-list.ts (the projects and their
 * sessions), project-bundle.ts (bundles, adopt and the stored open), folder-open.ts, folder-differs.ts, folder-save.ts, folder-preview.ts
 * and project-recovery.ts; this module is their one public entry.
 *
 * ## Identity on import
 *
 * A project's id is generated once (project-format §2). An import whose id is already
 * in this browser would make two projects answer to one id, so the copy is given a
 * fresh id and the caller is told. The original is never touched.
 *
 * ## One tab per project
 *
 * Every session takes its project's lease (project-lease.ts) before it is made, and gives it back when it closes. A project another tab has open is refused, not opened twice.
 *
 * ## A manifest that will not load
 *
 * A folder or bundle whose `caotang.json` cannot be read is not refused. The §5 recovery ladder is offered as a `PendingRecovery`, and nothing is written for it until the writer
 * accepts (`completeRecovery`). Recovery reads and reports first: writing is a separate, consented step. A folder recovery is also checked when it is accepted: the folder must
 * still hold the `caotang.json` the offer read, and a lock another program may hold needs the writer's yes, as a folder save does. Otherwise nothing is written.
 *
 * ## Saving to a folder another writer may share
 *
 * The desktop and the Caotang MCP server can both write one folder. `saveFolder` writes only when the folder still holds the `caotang.json` this session last loaded or saved **from that
 * folder** (a copy taken from another folder is no baseline for it), and every document and codex file this session held: a file another program changed, removed or added is
 * refused, named by its title, and written only when the writer says to replace it. The digests of those files are taken when the folder is opened and after each save (folder-digests.ts).
 * It never removes a document file the session did not delete (integrity-model.ts, write.ts `pruneDocumentIds`), and it never writes a project id the folder does not already hold.
 * What a confirmed save replaces is kept first: each document or codex file whose bytes the session did not last write is copied to `.caotang-backup/<time>/<path>` before it is replaced or removed,
 * and a save that cannot keep a copy stops before that file (folder-guard.ts). The browser has no compare-and-swap, so a change made between a file's last check and its rename cannot be
 * prevented, only narrowed and reported: the digest is read once more as the copy is made, and after the write the folder's files, `caotang.json` and the lock are read again. A file another program changed
 * meanwhile, or a lock that appeared, is named in a refusal marked `after`, and the copy the next save is checked against does not take it as the save's own.
 * A folder whose project this browser already keeps opens as that project when the stored copy is the same book (the same manifest, document text and codex entries), and the folder is then saved back to. A folder whose project another tab holds is refused, as the projects list refuses it. A folder whose project this browser keeps in a different version is not copied without a word: the writer is asked whether to use the folder's version, keep this browser's version and save it to the folder, or open the folder as a second copy with its own id, which cannot be saved into the folder (`answerFolderDiffers`). A project remembers the folder it was saved to or opened from as its own (folder-memory.ts), so the projects list can reopen it.
 * A session that a stale write has stopped saves nothing to a folder either.
 */

export {
  createProject,
  createSampleProject,
  hookNotice,
  imageDropNotice,
  leaseFor,
  listProjects,
  noteLeaveSuggestion,
  openDemoSample,
  openElsewhere,
  openOrCreateSample,
  openProject,
  orderProjects,
  peekLeaveSuggestion,
  projectOrder,
  removeProject,
  setSessionDefaults,
  takeLeaveSuggestion,
  folderSessionsOf,
  type DemoSettings,
  type LeaveSuggestion,
  type Opened,
  type ProjectSummary,
  type SessionDefaults,
} from './project-list.js';
export {
  adopt,
  droppedFieldsOf,
  exportBundle,
  exportStoredBundle,
  importBundle,
  linesNotHeld,
  noticesOf,
  openStored,
  type ExportedBundle,
} from './project-bundle.js';
export { createFolderProject, createNativeProject, openFolder } from './folder-open.js';
export { answerFolderDiffers, type FolderDiffers } from './folder-differs.js';
export {
  folderChanges,
  previewFolderChanges,
  type FolderFileChange,
  type FolderFilePreview,
  type FolderFilePreviewBatch,
  type FolderFilePreviewTarget,
  type FolderFilePreviewTargets,
} from './folder-preview.js';
export {
  folderOverwriteSnapshotFor,
  saveFolder,
  type FolderOverwriteSnapshot,
  type FolderSaveAnswers,
  type FolderSaveOutcome,
} from './folder-save.js';
export {
  completeEncodingReview,
  completeRecovery,
  type EncodingResume,
  type OpenOutcome,
  type PendingEncoding,
  type PendingRecovery,
  type RecoveryAnswers,
  type RecoveryOutcome,
  type RecoveryRefusal,
} from './project-recovery.js';
