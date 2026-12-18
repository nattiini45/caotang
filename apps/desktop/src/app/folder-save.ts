/**
 * The folder copy a session holds, and the save into a folder another writer may share (lifecycle.ts says what the save promises): the
 * baseline every folder open records, the checks a save makes before, during and after it writes, and the refusals it hands the shell.
 *
 * The parts live in `folder-save/`: `copy` (the folder copy a session holds, its baseline and the manifest helpers),
 * `outcome` (the overwrite snapshot, answers and refusal shapes) and `save` (the save flow and the native autosave). This
 * module re-exports them as one folder save.
 */

export { bindFolder, emptyReport, holdFolderCopy, readManifestText } from './folder-save/copy.js';
export { folderOverwriteSnapshotFor } from './folder-save/outcome.js';
export type { FolderOverwriteSnapshot, FolderSaveAnswers, FolderSaveOutcome } from './folder-save/outcome.js';
export { liveInItsFolder, saveFolder } from './folder-save/save.js';
