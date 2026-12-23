/**
 * `@caotang/sdk/folder` — the Node folder session the MCP server and the SDK share. It is not the SDK's public surface (that is
 * `openProject`, in the package root): it is the seam through which `@caotang/mcp-server` reuses the lock, the folder-drift checks and
 * the write queue, so the two hosts cannot disagree about when a folder may be written.
 */

export { ArtifactPathError, NodeArtifactFs, byteArtifactsOver, resolveWithin } from './node-fs.js';
export { LOCK_FILE, LOCK_TAKEOVER_FILE, ProjectLockedError, acquireProjectLock, type ProjectLock, type LockRefusal } from './lock.js';
export { mergeServerDelta } from './coherence-file.js';
export type { StopReason } from './writer-stop.js';
export {
  coherenceFileOf,
  scopeNodeOf,
  timelineCsvOf,
  timelineModelOf,
  type TimelineReadOptions,
} from './timeline.js';
export {
  FolderChangedError,
  NoProjectError,
  isCodexFileName,
  isDocumentFileName,
  manifestOnDisk,
  manifestTextAt,
} from './folder-files.js';
export { openFolder, type OpenFolder, type OpenFolderOptions } from './folder.js';
export type { TimelineApplied, TimelineWriteResult } from './timeline-persistence.js';
export {
  PictureReadError,
  kib,
  pictureListOf,
  pictureRegistryOf,
  pictureSummaryOf,
  readPictureFile,
  tooLargeMessage,
  type PictureFile,
} from './pictures.js';
export { MCP_VOICE, type FolderVoice } from './voice.js';
// The project's agent rules as a headless host reads them, so the SDK and the MCP server cannot drift on the posture (agent-harness §4).
export { projectRules } from './rules.js';
export { defaultTaskStatePath, loadTaskState, saveTaskState, type TaskStateLoad } from './task-state.js';
// The dialogue module's facts for a coherence scan, so a host that reads a folder without the agent (`caotang scan`) runs the branch checks too.
export { dialogueFactsOf } from '@caotang/harness';
