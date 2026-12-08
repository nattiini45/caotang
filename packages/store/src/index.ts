export {
  APP_ID,
  FORMAT_VERSION,
  FIXED_ROOT_IDS,
  type Manifest,
  type ProjectIdentity,
  type TreeNode,
  type NodeType,
  type VocabularyTerm,
  type Derived,
  type CodexCitation,
  type CodexEntry,
  type CodexIncludePolicy,
  type CodexSource,
  type SavedFilter,
  type ProjectGoal,
  type ProjectTimelineSettings,
  type ProjectHall,
  type ProjectHook,
  type ProjectMacro,
} from './manifest.js';
export {
  FIRST_FORMAT_VERSION,
  MIGRATIONS,
  MigrationError,
  PRODUCTION_FORMAT,
  asManifest,
  migrateToCurrent,
  readFormatVersion,
  runMigrations,
  type AppliedMigration,
  type FormatContext,
  type Migration,
  type MigrationRegistry,
  type MigrationResult,
} from './migrations.js';

export { validateManifest, type ValidationReport, type ValidationError, type ValidateOptions } from './validate.js';
/**
 * codex.md §2's enum membership and its three load-time coercions, exported
 * because they are the single implementation both the manifest validator and the
 * redundancy-file codec call — a caller that needs to know
 * what §2 considers a legal value reads it here rather than retyping the list.
 */
export {
  CODEX_INCLUDE_POLICIES,
  CODEX_ORIGINS,
  CODEX_TYPES,
  coerceIncludePolicy,
  coerceOrigin,
  coerceType,
  type CodexCoercion,
  type CodexOrigin,
} from './codex-fields.js';
export {
  RULES_MAX,
  RULE_ACCESSES,
  RULE_EFFECTS,
  parseRules,
  sameRule,
  type ParseRulesOptions,
  type ParsedRules,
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
  dirName,
  joinPath,
  type ArtifactFs,
} from './artifact-fs.js';

export {
  CODEX_DIR,
  DOCS_DIR,
  EXPORTS_DIR,
  FOUNTAIN_BODY_EXT,
  GITIGNORE_FILE,
  INK_BODY_EXT,
  LEGACY_SNAPSHOT_FILE,
  MANIFEST_FILE,
  PROSE_BODY_EXT,
  SESSIONS_FILE,
  SKILLS_DIR,
  SNAPSHOT_COUNT,
  bodyExtOf,
  bodyExtensionOf,
  bodyFile,
  bodyFileName,
  bodyNamesOf,
  bodyStemOf,
  corruptManifestFile,
  docFile,
  isBodyFileName,
  isBodyType,
  skillFilePath,
  snapshotFile,
} from './paths.js';
export { agentFileCommandRegistrations } from './commands-agent-files.js';
export { runRestoreRegistrations, runRestoreSignature, type RunRestorePort, type StagedRunRestore } from './commands-run-restore.js';
export { readRunBaseline, readRunBaselines, writeRunBaseline, type RunBaseline } from './runtime/run-baseline-store.js';
export { createSkillStaging, type SkillStaging, type StagedSkill } from './commands-skills.js';
export { createExtensionStaging, type ExtensionStaging, type ExtensionStorePort, type StagedExtension, type StoredExtension } from './commands-extensions.js';
export { SET_CALENDAR_COMMAND, calendarCommandRegistrations, setCalendarApply, type CalendarClock } from './commands-calendar.js';
export { isSkillFilePath, readSkills, type ReadSkills, type SkillsNotice } from './skills-fs.js';
export {
  INSTRUCTIONS_FALLBACK,
  INSTRUCTIONS_FILE,
  INSTRUCTIONS_MAX_CHARS,
  MEMORY_BODY_MAX_CHARS,
  MEMORY_DIR,
  MEMORY_INDEX,
  MEMORY_MAX_FILES,
  MEMORY_SLUG_MAX_CHARS,
  MEMORY_TITLE_MAX_CHARS,
  MEMORY_TYPES,
  agentFileTexts,
  cloneAgentFiles,
  emptyAgentFiles,
  hasAgentFiles,
  isAgentFilePath,
  isMemorySlug,
  memoryIndexOf,
  memoryPath,
  memorySlugOfPath,
  parseAgentFiles,
  parseMemoryFile,
  serializeMemoryFile,
  slugOf,
  type AgentFiles,
  type MemoryFile,
  type MemoryParse,
  type MemoryType,
  type ParsedAgentFiles,
} from './agent-files.js';
export { listAgentFilePaths, readAgentFiles, type ReadAgentFiles } from './agent-files-fs.js';
export { createBinderNode, type MediaCreateParams } from './commands-media.js';

export {
  FrontMatterError,
  emitFlowSequence,
  emitScalar,
  formatFrontMatter,
  parseFrontMatter,
  parseFrontMatterFields,
  type DocumentFrontMatter,
  type FrontMatterField,
} from './frontmatter.js';

export { parseDocumentFile, serializeDocumentFile, type ParsedDocument, type SerializeDocumentOptions } from './document-file.js';
export {
  codexFile,
  formatCodexFrontMatter,
  parseCodexFile,
  serializeCodexFile,
  type CodexFrontMatter,
  type ParsedCodexFile,
  type SerializeCodexOptions,
} from './codex-file.js';
export { OPTIONAL_NODE_FIELDS, serializeManifest } from './manifest-json.js';

export {
  SessionsShrinkError,
  assertSessionRecord,
  createSessionTracker,
  isSessionRecord,
  parseSessionsLog,
  sameSessionLine,
  serializeSessionRecord,
  serializeSessionsLog,
  writeSessionsFile,
  type ParsedSessionsLog,
  type SerializeSessionsOptions,
  type SessionAppender,
  type SessionProgress,
  type SessionRecord,
  type SessionTracker,
  type SessionTrackerOptions,
  type SessionWrite,
  type WriteSessionsOptions,
  type WriteSessionsReport,
} from './sessions.js';

export {
  addDocument,
  addFolder,
  addNode,
  type AddNodeOptions,
  createProjectState,
  documentIds,
  getBody,
  getRevision,
  getRevisionFloor,
  moveNode,
  nodeById,
  rebuildDerived,
  renormalizeSiblings,
  removeNode,
  removeDocument,
  type RemovedNode,
  setBody,
  siblingIndex,
  siblingOrderAt,
  RENORMALIZE_THRESHOLD,
  cloneProjectState,
  type AddDocumentOptions,
  type CreateStateOptions,
  type DocumentRecord,
  type ProjectState,
} from './state.js';

export { emptyCoherenceState, type CoherenceFindingState, type CoherenceRunState, type CoherenceState } from './coherence-state.js';
export { checkWordsOf, dismissalLabelOf } from './coherence-words.js';

export { countBody, WORD_RULE_VERSION, wordRuleInUse, type BodyCount } from './word-count.js';
export { folderRole, isPartFolder, isStructuralFolder, partFolderIds } from './structure.js';

export {
  createProjectCommandRegistry,
  systemCommandClock,
  synchronousSnapshotSink,
  type BodySnapshot,
  type CommandClock,
  type ExportCommandDigest,
  type ExportCommandOutcome,
  type ExportCommandPort,
  type McpInvokeCommandPort,
  type McpReadResourceCommandPort,
  type ShotCommandPort,
  type ShotCommandReport,
  type ExportCommandRequest,
  type ProjectCommandOptions,
  type SnapshotSink,
} from './commands.js';

export {
  anchorPortOf,
  mapLinksThroughWrite,
  paragraphLinksOfDoc,
  reconcileAdoptedBody,
  type AnchorPort,
  type BodyWriteUndo,
  type MappedLinks,
} from './body-write.js';

export {
  FolderDriftError,
  writeProject,
  type WriteOptions,
  type WriteReport,
} from './write.js';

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
  projectFilePaths,
  projectFileTitles,
  type DigestReader,
  type FolderDrift,
  type ProjectFileChange,
} from './folder-digests.js';

export {
  KNOWN_NODE_KEYS,
  ManifestUnreadableError,
  ProjectRefusedError,
  ProjectValidationError,
  RECOVERED_TITLE,
  importOrphanCodex,
  importOrphanDocuments,
  readProject,
  recoveredFolder,
  type LoadNotice,
  type LoadResult,
  type ReadOptions,
} from './read.js';

export {
  decodeAs,
  decodeForPreview,
  decodeStrict,
  detectEncoding,
  ENCODING_CANDIDATES,
  encodingName,
  guessEncoding,
  type CandidateEncoding,
  type DecodableEncoding,
  type DecodedEncoding,
  type DecodedPreview,
  type EncodingDetection,
  type EncodingGuess,
  type EncodingIssue,
  type EncodingIssueKind,
  type ScoredEncodingCandidate,
} from './encoding.js';
export { decodeWindows1252, WINDOWS_1252_HIGH } from './windows-1252.js';

export {
  commitRecovery,
  recoverProject,
  type RecoverOptions,
  type RecoveryCommit,
  type RecoveryOffer,
  type RecoveryResult,
  type RecoverySource,
} from './recovery.js';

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
  type AgentSessionRetention,
  type AgentSessionRow,
  type AgentSessionTurnRef,
  type SessionSummary,
} from './runtime/agent-sessions.js';

export { isSourceArtifactPath } from './source-paths.js';

export {
  BUNDLE_EXTENSION,
  MissingManifestError,
  NestedManifestError,
  SOURCES_FILE_NAME,
  UnsafeZipEntryError,
  ZIP_ENGINE,
  buildToc,
  bundleFilename,
  bundleStem,
  exportProjectZip,
  importProjectZip,
  isRecoverySnapshot,
  type ExportZipOptions,
  type ExportZipResult,
  type ImportZipResult,
} from './zip.js';

export {
  AUTOSAVE_DEBOUNCE_MS,
  createAutosave,
  domFlushSignals,
  systemClock,
  type Autosave,
  type AutosaveClock,
  type AutosaveEvent,
  type AutosaveOptions,
  type AutosaveState,
  type AutosaveStatus,
  type BodySource,
  type DocumentWriteRequest,
  type DocumentWriter,
  type FlushOutcome,
  type FlushReport,
  type FlushSignalSource,
  type FlushSignalTargets,
} from './runtime/autosave.js';

export {
  DEFAULT_GOAL_RETENTION,
  appendGoalCheckpoint,
  checkpointReadable,
  goalRowReadable,
  createGoalRun,
  deleteGoalRun,
  deleteGoalsOf,
  markGoalsInterrupted,
  openGoalRecovery,
  pruneGoalRuns,
  readGoalRun,
  readGoalRuns,
  readOpenGoalRuns,
  recordGoalIteration,
  resumeGoalRun,
  settleGoalRun,
  type GoalRecovery,
  type GoalRetention,
  type GoalRunResult,
  type GoalRunRow,
  type GoalRunStatus,
} from './runtime/goal-run-store.js';
export { GOAL_VERIFIER_LIMITS, GOAL_VERIFIER_UNAVAILABLE_CODES, goalVerifierDefinitionProblem } from './runtime/goal-verifier-data.js';

export {
  AGENT_SESSION_PROJECT_INDEX,
  AGENT_SESSION_STORE,
  GOAL_RUN_STORE,
  GOAL_RUN_PROJECT_INDEX,
  DOCUMENT_PROJECT_INDEX,
  DOCUMENT_STORE,
  PROJECT_STORE,
  RUNTIME_DB_NAME,
  RUNTIME_DB_VERSION,
  MAX_RUNTIME_DB_VERSION,
  RUN_EVENT_RUN_INDEX,
  RUN_EVENT_STORE,
  RUN_PROJECT_INDEX,
  RUN_STORE,
  SESSION_PROJECT_INDEX,
  SESSION_STORE,
  SNAPSHOT_PROJECT_INDEX,
  SNAPSHOT_STORE,
  SOURCE_ARTIFACT_PROJECT_INDEX,
  SOURCE_ARTIFACT_STORE,
  DocumentExistsError,
  ProjectNotFoundError,
  RevisionConflictError,
  RuntimeStoreNewerError,
  RuntimeStoreStaleError,
  SnapshotExistsError,
  appendSession,
  requireLiveConnection,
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
  type DocumentRow,
  type ProjectCommit,
  type ProjectRow,
  type RuntimeStore,
  type SessionRow,
  type SnapshotRow,
  type SourceArtifactRow,
  type WriteDocumentOptions,
  type WriteDocumentResult,
  type WriteProjectStateResult,
} from './runtime/store.js';

export {
  deleteSourceFile,
  listSourceFilePaths,
  readSourceFile,
  readSourceFiles,
  writeSourceFile,
  writeSourceFileBatch,
  writeSourceFiles,
  type SourceFileBatch,
} from './runtime/source-files.js';

export { runtimeSourceArtifactFs } from './runtime-source-artifact-fs.js';

export {
  DEFAULT_RUN_RETENTION,
  OPEN_RUN_STATUSES,
  RunExistsError,
  RunNotFoundError,
  RunStatusTransitionError,
  assertRunStatusTransition,
  appendRunEvents,
  createRunLogPort,
  createRun,
  deleteRun,
  markRunsInterrupted,
  pruneRuns,
  readOpenRuns,
  readRun,
  readRunEvents,
  readRuns,
  runStatusMachine,
  runStatusTable,
  updateRun,
  type RunEventInput,
  type RunEventRow,
  type RunPatch,
  type RunOutcome,
  type RunLogStorePort,
  type RunRetention,
  type RunRow,
  type RunStatus,
} from './runtime/run-log-store.js';

export {
  DEFAULT_RETENTION,
  InvalidRetentionConfigError,
  evictSnapshots,
  planSnapshotEviction,
  resolveRetentionConfig,
  snapshotBudget,
  snapshotKey,
  type EvictionPlan,
  type RetentionConfig,
  type SnapshotBudget,
} from './runtime/retention.js';

// Project export: the project block's identity (epub-metadata.md), the cover import and its staging, the recipe
// options, and the zip engine loader the desktop uses to bundle a multi-file export.
export {
  BACKFILLABLE_FIELDS,
  IDENTIFIER_PREFIX,
  appLocale,
  backfillProjectIdentity,
  defaultLanguage,
  identifierUrn,
  languageSubtag,
  mintIdentifier,
  type BackfillOptions,
  type UuidSource,
} from './project-identity.js';
export { DEFAULT_RECIPE_NAME } from './create.js';
export {
  COVER_MAX_BYTES,
  createAssetStaging,
  projectCommandRegistrations,
  sniffCoverImage,
  type ApplyClock,
  type AssetStaging,
  type CoverImageKind,
  type ProjectAssetPort,
} from './commands-project.js';
export { loadZipEngine } from './zip.js';
export type { AssetRecord, ExportRecipe, ExportRecipeOptions } from './manifest.js';
// The shared import preview's commit (import-preview.md §5): the round-trip check the preview runs before Import, and the term colour.
export { IMPORTED_TERM_COLOR, keepsImportedBody, rewritePictureRefs } from './import-body.js';

// Storyboard: the browser's copy of the project's images, in its own IndexedDB database (storyboard.md §2.2). Version 2 adds only
// the `thumbs` store (pictures.md §6.5): derived, per-browser thumbnails, never in the app database, the folder or a bundle.
export {
  ASSET_DB_NAME,
  ASSET_DB_VERSION,
  ASSET_PROJECT_INDEX,
  ASSET_STORE,
  deleteAssetBytes,
  deleteProjectAssets,
  getAssetBytes,
  getThumb,
  listAssetPaths,
  listThumbs,
  openAssetStore,
  putAssetBytes,
  putThumb,
  THUMBS_PROJECT_INDEX,
  THUMBS_STORE,
  type AssetRow,
  type AssetStore,
  type ThumbRow,
} from './runtime/asset-store.js';
export { shotImageCommandRegistrations } from './commands-shot-image.js';
export { pictureCommandRegistrations } from './commands-pictures.js';
export { applyAssetTranscribe, type TranscribePage, type TranscribeParams } from './commands-transcription.js';
export { StagingError, isRetryable } from './asset-staging.js';
export type { AssetReservation, RetryableAssetStaging } from './asset-staging.js';
export { createMemorySourceStaging } from './source-staging.js';
export type { SourceReservation, SourceStaging, StagedSource, StagedSourceExtraction, StagedSourceMetadata } from './source-staging.js';
export type { ProjectSourcePort } from './commands-sources-import.js';
export { backfillAssetRecords } from './picture-backfill.js';
export type { BackfillResult } from './picture-backfill.js';
export { PictureWriteError, planPictureImport, publishPlan, undoPublished } from './picture-import.js';
export type { ImportOptions, ImportPlan, ImportWording, PictureRequest, PlannedPicture, PublishedImport } from './picture-import.js';
// Retention-safe picture storage (pictures.md §6.4.2, §6.5, §6.6.1): the retention inventory's root contracts, the sweep's preview
// and rechecked execution, the rename-by-hash re-link, the bulk working-copy reference rewrite, the storage budget and the bundle's
// file set, and the undo-capture ledger. The deletion port is declared on `ProjectAssetPort.deletion`.
export {
  applyRelink,
  assetIdPathsIn,
  assetIdsInText,
  assetIdsInValue,
  bundleAssetFileNamesOf,
  collectRetention,
  executeSweep,
  idsRetentionRoot,
  PICTURE_STORAGE_BUDGET_BYTES,
  pictureStorageReport,
  planRelinkPairs,
  previewSweep,
  refusingRetentionRoot,
  rewriteInlineRefs,
  rewriteTypedRefs,
  stateRetentionRoots,
  textsRetentionRoot,
  typedRefsOf,
  undoGroupRetention,
  UndoRetentionLedger,
  unknownInlineShapes,
  usesSnapshotOfState,
  valueRetentionRoot,
} from './picture-retention.js';
export type {
  AssetDeletionPort,
  AssetRetentionSnapshot,
  PictureStorageReport,
  RelinkPair,
  RelinkPlan,
  RetentionRoot,
  RetentionRootListing,
  RewrittenRefs,
  SweepCandidate,
  SweepPort,
  SweepPreview,
  SweepReport,
} from './picture-retention.js';
