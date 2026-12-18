/**
 * `pictures.transcribe` (pictures.md §8.4, #146 / C3): the tool's params, the plan the agent stages before its card,
 * and the async port that publishes the writer-reviewed pages through exactly one `asset.transcribe` command.
 *
 * The split is the one §8.4 draws: `stageTranscriptionPlan` is pure — it reads the records and the codex, plans the
 * batches and the estimate, and freezes each page's `expect` guard — and never calls a model or reads a file.
 * The generation (the vision reads) happens in the agent loop with its budgeted model call — the second read, when
 * one is selected, on its own pinned route as a separate budgeted call — which stages a `{plan, draft}` proposal on
 * the call; the port here only runs the host's review gate and dispatches what the writer approved. The port never takes a proposal from the model's params, never reads `expect` from the draft or the
 * review, and writes only through the bus.
 *
 * The metadata/table registry exposes the deferred tool, and the product harness wires this port when the host
 * supplies vision capability and a review gate.
 *
 * **Where each part lives.** The parts are split under `transcription/`: `params.ts` holds the params and limits,
 * `types.ts` the shapes, `plan.ts` the pure staging, `preview.ts` the review and card data, `proposal.ts` the
 * proposal reader and `port.ts` the publish port. This file is the module's face: every name the rest of the
 * harness imports is re-exported here, so importers keep naming `tools/transcription.js`.
 */

// i18n: model-facing

export {
  TRANSCRIPTION_LARGE_BATCH_PAGES,
  TRANSCRIPTION_OUTPUT_TOKENS_PER_PAGE,
  TRANSCRIPTION_SECOND_READ_PROFILE_MAX,
  TRANSCRIPTION_SECOND_READ_MODEL_MAX,
  transcriptionParams,
} from './transcription/params.js';
export type {
  TranscriptionInto,
  TranscriptionSecondRead,
  TranscriptionWarning,
  PictureTranscriptionPagePlan,
  TranscriptionEstimate,
  PictureTranscriptionPlan,
  PictureTranscriptionGenerationPage,
  PictureTranscriptionGeneration,
  PictureTranscriptionProposal,
  PictureTranscriptionReviewPage,
  PictureTranscriptionReviewedPage,
  PictureTranscriptionReviewResult,
  PictureTranscriptionHost,
} from './transcription/types.js';
export { stageTranscriptionPlan } from './transcription/plan.js';
export { reviewPagesOf, transcriptionPreview, type TranscriptionPreviewPage, type TranscriptionPreview } from './transcription/preview.js';
export { transcriptionPort } from './transcription/port.js';
