/**
 * What the review gate and the agent card see of a transcription plan and proposal: each page's reads with the
 * second read's disagreements beside them (`reviewPagesOf`), and the card's data minus the `expect` guards.
 */

import { compareTranscriptionReads } from '../transcription-model.js';
import type {
  PictureTranscriptionPlan,
  PictureTranscriptionProposal,
  PictureTranscriptionReviewPage,
  TranscriptionEstimate,
  TranscriptionInto,
  TranscriptionSecondRead,
  TranscriptionWarning,
} from './types.js';

/** The review gate's pages for a proposal: each read, and the second read's word-level disagreements beside it. */
export function reviewPagesOf(proposal: PictureTranscriptionProposal): readonly PictureTranscriptionReviewPage[] {
  const byId = new Map(proposal.plan.pages.map((page) => [page.assetId, page]));
  return proposal.draft.pages.map((page) => {
    const planPage = byId.get(page.assetId);
    return {
      assetId: page.assetId,
      text: page.text,
      ...(page.secondText === undefined ? {} : { secondText: page.secondText }),
      ...(page.secondText === undefined ? {} : { disagreements: compareTranscriptionReads(page.text, page.secondText) }),
      ...(planPage?.caption === undefined ? {} : { caption: planPage.caption }),
      ...(planPage === undefined ? {} : { file: planPage.file }),
    };
  });
}

/** One page of the agent card's preview, without the `expect` guard (the card shows what will run, not the guard). */
export interface TranscriptionPreviewPage {
  readonly assetId: string;
  readonly file: string;
  readonly caption?: string;
  readonly width?: number;
  readonly height?: number;
  readonly bytes: number;
}

/** The agent card's data for a staged plan. */
export interface TranscriptionPreview {
  readonly kind: 'pictures.transcribe';
  readonly into: TranscriptionInto;
  readonly language: string;
  readonly secondRead?: TranscriptionSecondRead;
  readonly batchSizes: readonly number[];
  readonly warnings: readonly TranscriptionWarning[];
  readonly estimate: TranscriptionEstimate;
  readonly pages: readonly TranscriptionPreviewPage[];
}

/** The plan card's data: counts, batch sizes, warnings and the estimate, with the pages minus their guards. */
export function transcriptionPreview(plan: PictureTranscriptionPlan): TranscriptionPreview {
  return {
    kind: plan.kind,
    into: plan.into,
    language: plan.language,
    ...(plan.secondRead === undefined ? {} : { secondRead: plan.secondRead }),
    batchSizes: plan.batches.map((batch) => batch.pages.length),
    warnings: [...plan.warnings],
    estimate: { ...plan.estimate },
    pages: plan.pages.map((page) => ({
      assetId: page.assetId,
      file: page.file,
      ...(page.caption === undefined ? {} : { caption: page.caption }),
      ...(page.width === undefined ? {} : { width: page.width }),
      ...(page.height === undefined ? {} : { height: page.height }),
      bytes: page.bytes,
    })),
  };
}
