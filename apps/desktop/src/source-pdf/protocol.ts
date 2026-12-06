/** Messages between the source shelf and its PDF extraction Worker. */

import type { SourcePdfExtraction } from './extract.js';

export interface SourcePdfExtractRequest {
  readonly id: number;
  readonly bytes: Uint8Array;
}

export interface SourcePdfFailure {
  readonly message: string;
  readonly name?: string;
  readonly code?: string;
}

export interface SourcePdfExtractReply {
  readonly id: number;
  readonly ok: boolean;
  readonly extraction?: SourcePdfExtraction;
  readonly failure?: SourcePdfFailure;
}
