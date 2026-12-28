export {
  FORMAT_VERSION,
  FIXED_ROOT_IDS,
  type Manifest,
  type ProjectIdentity,
  type TreeNode,
  type VocabularyTerm,
  type CodexEntry,
  type CodexIncludePolicy,
  type SavedFilter,
  type ProjectGoal,
  type ProjectHook,
  type ProjectMacro,
} from './manifest.js';
export {
  MIGRATIONS,
  MigrationError,
  PRODUCTION_FORMAT,
  asManifest,
  migrateToCurrent,
  runMigrations,
  type FormatContext,
  type Migration,
  type MigrationRegistry,
} from './migrations.js';

export { validateManifest } from './validate.js';
/**
 * codex.md §2's enum membership and its three load-time coercions, exported
 * because they are the single implementation both the manifest validator and the
 * redundancy-file codec call — a caller that needs to know
 * what §2 considers a legal value reads it here rather than retyping the list.
 */
export { CODEX_INCLUDE_POLICIES, CODEX_ORIGINS, CODEX_TYPES } from './codex-fields.js';
export {
  parseRules,
  type PermissionRule,
  type RuleAccess,
  type RuleEffect,
  type RuleScope,
} from './agent-rules.js';
export { createEmptyManifest, isFixedRoot, nextSiblingOrder } from './create.js';

export {
  ArtifactNotFoundError,
  MemoryArtifactFs,
  assertContained,
  joinPath,
  type ArtifactFs,
} from './artifact-fs.js';

export {
  CODEX_DIR,
  DOCS_DIR,
  EXPORTS_DIR,
  FOUNTAIN_BODY_EXT,
  INK_BODY_EXT,
  LEGACY_SNAPSHOT_FILE,
  MANIFEST_FILE,
  PROSE_BODY_EXT,
  SESSIONS_FILE,
  SKILLS_DIR,
  SNAPSHOT_COUNT,
  bodyExtensionOf,
  bodyFile,
  bodyFileName,
  bodyNamesOf,
  bodyStemOf,
  isBodyFileName,
  isBodyType,
  snapshotFile,
} from './paths.js';
export { runRestoreRegistrations, runRestoreSignature, type StagedRunRestore } from './commands-run-restore.js';
export { readRunBaseline, readRunBaselines, rowHasRunBaseline, writeRunBaseline, type RunBaseline } from './runtime/run-baseline-store.js';
export { createSkillStaging, type SkillStaging } from './commands-skills.js';
export { setCalendarApply } from './commands-calendar.js';
export {
  INSTRUCTIONS_FALLBACK,
  INSTRUCTIONS_FILE,
  MEMORY_INDEX,
  agentFileTexts,
  cloneAgentFiles,
  emptyAgentFiles,
  hasAgentFiles,
  isMemorySlug,
  memoryIndexOf,
  parseAgentFiles,
  parseMemoryFile,
  serializeMemoryFile,
  slugOf,
  type AgentFiles,
  type MemoryFile,
} from './agent-files.js';
export { createBinderNode } from './commands-media.js';

export { formatFrontMatter, parseFrontMatter, parseFrontMatterFields, type DocumentFrontMatter } from './frontmatter.js';

export { parseDocumentFile, serializeDocumentFile } from './document-file.js';
export {
  codexFile,
  formatCodexFrontMatter,
  parseCodexFile,
  serializeCodexFile,
  type CodexFrontMatter,
} from './codex-file.js';
export { OPTIONAL_NODE_FIELDS, serializeManifest } from './manifest-json.js';

export {
  SessionsShrinkError,
  createSessionTracker,
  isSessionRecord,
  parseSessionsLog,
  serializeSessionRecord,
  serializeSessionsLog,
  writeSessionsFile,
  type SessionRecord,
  type SessionTracker,
  type SessionWrite,
} from './sessions.js';

export {
  addDocument,
  addFolder,
  addNode,
  createProjectState,
  documentIds,
  getBody,
  getRevision,
  getRevisionFloor,
  moveNode,
  nodeById,
  rebuildDerived,
  removeNode,
  removeDocument,
  setBody,
  siblingOrderAt,
  cloneProjectState,
  type AddDocumentOptions,
  type DocumentRecord,
  type ProjectState,
} from './state.js';

export { emptyCoherenceState, type CoherenceFindingState, type CoherenceRunState, type CoherenceState } from './coherence-state.js';
export { checkWordsOf, dismissalLabelOf } from './coherence-words.js';

export { countBody, WORD_RULE_VERSION, wordRuleInUse } from './word-count.js';
export {
  LIMIT_EXCLUSIONS,
  LIMIT_WORDS_PER_PAGE,
  SectionLimitCapError,
  limitBodyText,
  sectionLimitCount,
  type LimitExclusion,
  type LimitMetric,
  type SectionLimitOptions,
} from './section-limits.js';
export { folderRole, isPartFolder, isStructuralFolder, partFolderIds } from './structure.js';

export {
  createProjectCommandRegistry,
  systemCommandClock,
  type BodySnapshot,
  type ExportCommandDigest,
  type ExportCommandPort,
  type McpInvokeCommandPort,
  type McpReadResourceCommandPort,
  type ShotCommandPort,
  type ShotCommandReport,
  type ProjectCommandOptions,
} from './commands.js';

export { reconcileAdoptedBody } from './body-write.js';

export { FolderDriftError, writeProject, type WriteOptions, type WriteReport } from './write.js';

export {
  changesInWords,
  isTransientFileError,
  joinWords,
  digestOfBytes,
  digestOfFile,
  digestsAfterWrite,
  driftOf,
  hasDrift,
  isProjectFile,
  projectFileChanges,
  projectFileDigests,
  projectFileLabel,
  projectFileTitles,
  type FolderDrift,
  type ProjectFileChange,
} from './folder-digests.js';

export {
  KNOWN_NODE_KEYS,
  ManifestUnreadableError,
  ProjectRefusedError,
  ProjectValidationError,
  RECOVERED_TITLE,
  readProject,
  type LoadNotice,
  type LoadResult,
} from './read.js';

export {
  decodeAs,
  decodeForPreview,
  decodeStrict,
  detectEncoding,
  ENCODING_CANDIDATES,
  encodingName,
  guessEncoding,
  type DecodableEncoding,
  type EncodingDetection,
  type EncodingIssue,
} from './encoding.js';
export { decodeWindows1252, WINDOWS_1252_HIGH } from './windows-1252.js';

export { commitRecovery, recoverProject, type RecoveryOffer, type RecoverySource } from './recovery.js';

export { MemoryIndexedDb } from './runtime/memory-idb.js';
export { createRuntimeObjectStores } from './runtime/store.js';
export {
  DEFAULT_AGENT_SESSION_RETENTION,
  agentSessionReferences,
  planAgentSessionEviction,
  pruneAgentSessions,
  readAgentSessions,
  removeAgentSession,
  HOME_AGENT_SESSION_PROJECT_ID,
  saveAgentSession,
  settleAgentSessionTurn,
  type AgentSessionRow,
  type AgentSessionTurnRef,
  type SessionSummary,
} from './runtime/agent-sessions.js';

export { RESEARCH_FILE_NAME, SOURCES_FILE_NAME, isSourceArtifactPath, isSourceRetextProjectionPath } from './source-paths.js';

export {
  dropUnreachableSourceProjections,
  reachableSourceProjectionPaths,
  shelfProjectionReferences,
  sourceProjectionPathsOf,
  undoGroupSourceProjections,
  unreachableSourceProjectionPaths,
  type ParsedShelfEntries,
  type ShelfProjectionReferences,
  type SourceProjectionReach,
  type SourceProjectionReachReader,
} from './source-projections.js';

export {
  BUNDLE_EXTENSION,
  MissingManifestError,
  NestedManifestError,
  UnsafeZipEntryError,
  ZIP_ENGINE,
  buildToc,
  bundleFilename,
  exportProjectZip,
  importProjectZip,
  isRecoverySnapshot,
} from './zip.js';

export {
  AUTOSAVE_DEBOUNCE_MS,
  createAutosave,
  domFlushSignals,
  type Autosave,
  type AutosaveClock,
  type AutosaveOptions,
  type AutosaveState,
  type AutosaveStatus,
  type BodySource,
  type DocumentWriteRequest,
  type DocumentWriter,
  type FlushReport,
} from './runtime/autosave.js';

export {
  appendGoalCheckpoint,
  checkpointReadable,
  goalRowReadable,
  createGoalRun,
  deleteGoalRun,
  markGoalsInterrupted,
  openGoalRecovery,
  readGoalRun,
  readGoalRuns,
  recordGoalIteration,
  resumeGoalRun,
  settleGoalRun,
  type GoalRunRow,
} from './runtime/goal-run-store.js';
export { GOAL_VERIFIER_LIMITS, GOAL_VERIFIER_UNAVAILABLE_CODES, goalVerifierDefinitionProblem } from './runtime/goal-verifier-data.js';

export {
  AGENT_SESSION_PROJECT_INDEX,
  AGENT_SESSION_STORE,
  GOAL_RUN_STORE,
  DOCUMENT_STORE,
  PROJECT_STORE,
  RUNTIME_DB_NAME,
  RUNTIME_DB_VERSION,
  MAX_RUNTIME_DB_VERSION,
  RUN_EVENT_STORE,
  RUN_STORE,
  SESSION_STORE,
  SNAPSHOT_STORE,
  DocumentExistsError,
  ProjectNotFoundError,
  RevisionConflictError,
  RuntimeStoreNewerError,
  RuntimeStoreStaleError,
  SnapshotExistsError,
  appendSession,
  commitProject,
  deleteProject,
  listProjectIds,
  openRuntimeStore,
  readBodySnapshots,
  readCoherenceFiles,
  readProjectState,
  ProjectWriteConflictError,
  readSessions,
  readTaskFiles,
  writeBodySnapshot,
  writeCoherenceFiles,
  writeDocumentBody,
  writeProjectAgentFiles,
  writeProjectSkills,
  writeProjectState,
  writeTaskFiles,
  type RuntimeStore,
  type SnapshotRow,
  type WriteDocumentResult,
} from './runtime/store.js';

export {
  SourceFileBatchOverlapError,
  deleteSourceFile,
  listSourceFilePaths,
  readSourceFile,
  readSourceFiles,
  writeSourceFile,
  writeSourceFileBatch,
  writeSourceFiles,
} from './runtime/source-files.js';

export { runtimeSourceArtifactFs } from './runtime-source-artifact-fs.js';

export {
  RunStatusTransitionError,
  assertRunStatusTransition,
  appendRunEvents,
  createRunLogPort,
  createRun,
  deleteRun,
  markRunsInterrupted,
  pruneRuns,
  readRun,
  readRunEvents,
  readRuns,
  updateRun,
  type RunEventInput,
  type RunPatch,
  type RunOutcome,
  type RunRow,
  type RunStatus,
} from './runtime/run-log-store.js';

export {
  DEFAULT_RETENTION,
  evictSnapshots,
  planSnapshotEviction,
  resolveRetentionConfig,
  snapshotBudget,
  type RetentionConfig,
  type SnapshotBudget,
} from './runtime/retention.js';

// Project export: the project block's identity (epub-metadata.md), the cover import and its staging, the recipe
// options, and the zip engine loader the desktop uses to bundle a multi-file export.
export {
  BACKFILLABLE_FIELDS,
  backfillProjectIdentity,
  defaultLanguage,
  identifierUrn,
  languageSubtag,
  mintIdentifier,
  type BackfillOptions,
} from './project-identity.js';
export { COVER_MAX_BYTES, createAssetStaging, sniffCoverImage, type ProjectAssetPort } from './commands-project.js';
export { loadZipEngine } from './zip.js';
export type { ExportRecipe, ExportRecipeOptions } from './manifest.js';
// The shared import preview's commit (import-preview.md §5): the round-trip check the preview runs before Import.
export { keepsImportedBody, rewritePictureRefs } from './import-body.js';

// Storyboard: the browser's copy of the project's images, in its own IndexedDB database (storyboard.md §2.2). Version 2 adds only
// the `thumbs` store (pictures.md §6.5): derived, per-browser thumbnails, never in the app database, the folder or a bundle.
export {
  ASSET_DB_NAME,
  ASSET_DB_VERSION,
  deleteAssetBytes,
  deleteProjectAssets,
  getAssetBytes,
  getThumb,
  listAssetPaths,
  openAssetStore,
  putAssetBytes,
  putThumb,
  type AssetStore,
} from './runtime/asset-store.js';
export type { RetryableAssetStaging } from './asset-staging.js';
export { createMemorySourceStaging } from './source-staging.js';
export type { SourceStaging, StagedSource, StagedSourceExtraction } from './source-staging.js';
export type { ProjectSourcePort } from './commands-sources-import.js';
// The shelf's pure quote verification and record shapes (sources-and-evidence.md §3.2, §5.6): exported through the store for packages
// that already depend on it (the coherence citation checks), so no second dependency edge is needed.
export {
  SOURCE_LIMITS,
  projectionLines,
  sourceProjectionArtifactPath,
  validProjection,
  verifyAnchor,
  type ReadingProjection,
  type Source,
  type SourceAddress,
  type SourceAnchor,
  type SourceAnnotation,
  type VerificationResult,
  type VerificationStatus,
} from '@caotang/sources';
export { backfillAssetRecords } from './picture-backfill.js';
// Retention-safe picture storage (pictures.md §6.4.2, §6.5, §6.6.1): the retention inventory's root contracts, the sweep's preview
// and rechecked execution, the rename-by-hash re-link, the bulk working-copy reference rewrite, the storage budget and the bundle's
// file set, and the undo-capture ledger. The deletion port is declared on `ProjectAssetPort.deletion`.
export {
  bundleAssetFileNamesOf,
  collectRetention,
  executeSweep,
  idsRetentionRoot,
  PICTURE_STORAGE_BUDGET_BYTES,
  pictureStorageReport,
  planRelinkPairs,
  previewSweep,
  refusingRetentionRoot,
  stateRetentionRoots,
  textsRetentionRoot,
  undoGroupRetention,
  UndoRetentionLedger,
  usesSnapshotOfState,
  valueRetentionRoot,
} from './picture-retention.js';
export type {
  RelinkPair,
  RelinkPlan,
  RetentionRoot,
  SweepCandidate,
  SweepPreview,
} from './picture-retention.js';
