/**
 * The shapes `pictures.transcribe` carries between the agent loop and the host (pictures.md §8.4): the staged
 * plan and its guards, the generation, the proposal the loop stages, and the review gate's pages and answer.
 */

import type { ASSET_TRANSCRIBE_INTO } from '@caotang/bus';
import type { AssetTranscription } from '@caotang/pictures';

import type { TranscriptionDisagreement, TranscriptionRequestBatch } from '../transcription-model.js';

/** Where a reviewed batch is published (pictures.md §8.4 steps 4–5). */
export type TranscriptionInto = (typeof ASSET_TRANSCRIBE_INTO)[number];

/**
 * The second read's route (the P14 appendix, grounded-pine-eel.md §6): an explicitly selected other vision
 * profile, never a silent repeat of the first read. The loop checks this route's vision capability and builds its
 * separately pinned budgeted model call, so staging validates the shape only, never the route's capabilities.
 */
export interface TranscriptionSecondRead {
  readonly profileId: string;
  readonly model?: string;
}

/** The plan card's typed warnings (pictures.md §8.4 step 1, the re-transcription rules of steps 4–6, and the language hint). */
export type TranscriptionWarning = 'large-batch' | 'new-document' | 'searchable' | 'non-english';

/** One page of the staged plan: what the card shows and what the command's `expect` guard is frozen from. */
export interface PictureTranscriptionPagePlan {
  readonly assetId: string;
  /** The stored file name (`a_….png`), as the record names it. */
  readonly file: string;
  readonly caption?: string;
  readonly width?: number;
  readonly height?: number;
  readonly bytes: number;
  /** A deep copy of the record's complete current `transcription`, or `null` when it holds none. */
  readonly expect: AssetTranscription | null;
}

/**
 * The plan card's cost estimate. An estimate, never a provider guarantee: the prompt tokens come from the exact
 * `buildTranscriptionPrompt` text plus the conservative image rule below, the output from a per-page figure.
 */
export interface TranscriptionEstimate {
  /** Model requests at the planned batching: batch requests × reads. */
  readonly requests: number;
  /** Worst case when every batch fails and falls back to one page per request: pages × reads. */
  readonly maxRequests: number;
  readonly promptTokens: number;
  readonly outputTokens: number;
}

/** The plan the agent stages for `pictures.transcribe` before its card is shown. */
export interface PictureTranscriptionPlan {
  readonly kind: 'pictures.transcribe';
  readonly into: TranscriptionInto;
  /** The language hint for the prompt: the override, else the project language, else `'en'`. */
  readonly language: string;
  /** The second read's route, or absent for one read; `reads` is 1 without it and 2 with it. */
  readonly secondRead?: TranscriptionSecondRead;
  /** The codex vocabulary (entry names and aliases) the prompt offers as context only. */
  readonly vocabulary: readonly string[];
  /** The pages in the order the writer selected them. */
  readonly pages: readonly PictureTranscriptionPagePlan[];
  /** The model requests, from `planTranscriptionBatches` at the §8.4 cap of 6 pages. */
  readonly batches: readonly TranscriptionRequestBatch[];
  readonly estimate: TranscriptionEstimate;
  readonly warnings: readonly TranscriptionWarning[];
}

/** One page of the loop's generation: the first read, and the second read when `secondRead` ran. */
export interface PictureTranscriptionGenerationPage {
  readonly assetId: string;
  readonly text: string;
  readonly secondText?: string;
}

/** What the app/loop generates after the plan is approved, with its budgeted model call. */
export interface PictureTranscriptionGeneration {
  readonly pages: readonly PictureTranscriptionGenerationPage[];
  readonly model?: string;
}

/**
 * What the loop stages on the call (`PortContext.proposal`): the approved plan plus the generated draft. Never
 * model-written params — the runtime only fills `proposal` from what the loop staged.
 */
export interface PictureTranscriptionProposal {
  readonly plan: PictureTranscriptionPlan;
  readonly draft: PictureTranscriptionGeneration;
}

/** One page as the review gate shows it: both reads and the word-level spans between them. */
export interface PictureTranscriptionReviewPage {
  readonly assetId: string;
  readonly text: string;
  readonly secondText?: string;
  /** UTF-16 spans into `text` where the second read disagrees, for inline review marks. Absent without a second read. */
  readonly disagreements?: readonly TranscriptionDisagreement[];
  readonly caption?: string;
  readonly file?: string;
}

/** One page the writer approved, with its final text. */
export interface PictureTranscriptionReviewedPage {
  readonly assetId: string;
  readonly text: string;
}

/** The host review's answer: the approved subset in plan order, and a title for the new document. */
export interface PictureTranscriptionReviewResult {
  readonly pages: readonly PictureTranscriptionReviewedPage[];
  readonly title?: string;
}

/**
 * What `pictures.transcribe` needs from the host. The harness has no model and no UI: the loop generates the draft
 * with its budgeted model call, and the host shows the review gate and waits for the writer.
 */
export interface PictureTranscriptionHost {
  /** Whether the active model for this turn accepts image parts (the route's `caps.vision`). */
  readonly vision: () => boolean;
  /**
   * Shows the draft beside the plan and waits for the writer. Answers the approved pages — a subset, in the plan's
   * order, each text possibly edited — or `null` when the writer cancelled. No model call lives here.
   */
  readonly review: (draft: PictureTranscriptionProposal, signal?: AbortSignal) => Promise<PictureTranscriptionReviewResult | null>;
}
