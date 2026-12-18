/**
 * `@caotang/editor` — the editor's headless engine surface: the §3 schema, the §3.3 handler table,
 * `LossWarning`, §5's `DialectNotice` and load/save pair, §7's two-lane undo policy, and §4's
 * `EditorApi` seam with its projection map. Importing it must not require an engine, a DOM or a
 * store.
 *
 * Not exported here: the Tiptap adapter (its own entry point, `@caotang/editor/tiptap`, because it
 * needs a DOM, `@tiptap/core` and the store), and `@caotang/editor-audit`'s degrade table, which
 * `test/degrade.test.ts` holds apart from this one in both directions.
 */
export { caotangSchema } from './schema.js';
export {
  CANONICAL_STRINGIFY_OPTIONS,
  DEGRADE_MDAST_TYPES,
  EXACT_CLASS_MDAST_TYPES,
  SAVE_STRINGIFY_OPTIONS,
  SPEC_STRINGIFY_OPTIONS,
  TWO_SPACE_HARD_BREAK,
  createSerializeHandlers,
} from './handlers.js';
export type { LossWarning, SerializeHandlers } from './handlers.js';
export { createParseHandlers, warnMergedInlineRuns } from './parse-handlers.js';
export type { MdastParent, ParseHandlers, PmState } from './parse-handlers.js';
export type { DialectCause, DialectNotice } from './dialect.js';
export { sniffDialect } from './dialect.js';
export { canonicalizeBody, canonicalizeBodyWithWarnings, insertionOf, parse, parseFragment, parseWithDiagnostics, serialize } from './pipeline.js';
export {
  canonicalizeFootnoteTree,
  footnoteKey,
  isNumericLabel,
  planFootnotes,
  planPmFootnotes,
} from './footnotes.js';
export type { FootnotePlan, PlannedDefinition, PlannedNote, TreeFootnoteResult } from './footnotes.js';
export type { ParseResult } from './pipeline.js';
export { laneOf, markLane } from './lanes.js';
export type { Lane, LaneOptions } from './lanes.js';
export {
  bodyOffsetFromPmPos,
  buildProjectionMap,
  pmFromBodyOffset,
  textPositionFor,
} from './projection.js';
export type { PmAssoc, ProjectionBlock, ProjectionMap, ProjectionRun, RunMatch } from './projection.js';
export { groupLossWarnings } from './seam.js';
export type {
  AgentEditInfo,
  AgentEditOutcome,
  EditorApi,
  EditorInstance,
  EditorMountOptions,
  EditorSelection,
  GhostController,
  LoadDiagnostics,
  LossWarningGroup,
  ReviewApi,
  ReviewState,
  ReviewSuggestion,
  ReviewableEditorInstance,
  TextAnchor,
} from './seam.js';

// edit-anchors §3's ladder and §4's apply path, on the body projection only (§5: engine-agnostic by construction).
export {
  anchorLibrariesLoaded,
  bindAnchorLibraries,
  boundAnchorLocator,
  contextMatches,
  editBudget,
  preloadAnchorLibraries,
  resolveAnchor,
  similarity,
  CONTEXT_CHARS,
  CONTEXT_MATCH_FLOOR,
  FUZZY_SIMILARITY_FLOOR,
  LOCATOR_CONFIGURATION,
  MATCH_MAX_BITS,
  MAX_CANDIDATES,
  MAX_EXACT_CHARS,
  NEAR_OFFSET_WINDOW,
} from './edit-anchors.js';
export type {
  AnchorCandidate,
  AnchorMethod,
  AnchorRange,
  AnchorResolution,
  BitapLocator,
} from './edit-anchors.js';
// editor-engine §14.1–§14.2's word-granular diff, behind the same lazy edge (load-dmp.ts) as the anchor ladder.
export { diffStats, diffTexts, loadProseDiff, LARGE_TEXT_CHARACTERS } from './prose-diff.js';
export type { ProseDiffChunk, ProseDiffOptions } from './prose-diff.js';
export { ASK_BACK_OPTIONS, applyAnchoredEdit } from './anchored-apply.js';
export type {
  AnchoredEditCommand,
  AnchoredEditDispatch,
  AnchoredEditOutcome,
  AnchoredEditRequest,
  AnchoredEditResult,
} from './anchored-apply.js';
