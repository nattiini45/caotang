/**
 * What a plan card shows of a step's preview, as data (agent-harness §3 rows 7, 9 and 13). The harness puts a preview on each
 * step: a synopsis batch's rows, a codex write's entry diffs, and a restructure's tree. This module reads those values into the
 * view the card draws, so the writer sees what the step will write before the approval covers it (agent-harness §2). It also
 * formats the cost estimate and the window warning that the prompt preview carries (context-assembly §5, §7). Nothing here
 * touches the DOM, and every id in the preview is named by its title, never shown raw.
 *
 * The parts live in `plan-preview/`: `views` (the view shapes), `words` (the writer's words for preview values), `readers` (the
 * per-tool readers and the refusal sentence) and `cost` (the cost estimate lines). This module re-exports them as one model.
 */

export { wordDiff } from '@caotang/harness';

export { NEW_ENTRY_FROM } from './plan-preview/views.js';
export type { CodexPreviewChange, CodexPreviewEntry, InkPreviewView, NotesPreviewView, ReviewPreviewDocument, ReviewPreviewView, ShotPreviewRow, ShotsPreviewView, StepPreviewView, SynopsisPreviewRow, TranscriptionPreviewPage, TranscriptionPreviewView, TranscriptionRouteView, TreePreviewRow } from './plan-preview/views.js';
export { refusalReasonOf, stepPreviewOf } from './plan-preview/readers.js';
export { costLineOf, formatUsd, planCostOf } from './plan-preview/cost.js';
