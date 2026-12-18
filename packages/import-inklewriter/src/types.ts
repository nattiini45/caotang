/**
 * The shapes a read Inklewriter story takes (#286): its stitch images, the renames given to section labels and
 * flag names the converter cannot hold, the Ink import plan, and the flattened read-or-refusal result. Shared by the
 * reader and the rename module beside it; no DOM and no dependency.
 */

import type { InkImportPlan } from '@caotang/dialogue';

/** One stitch image, listed by its URL; the import never fetches it (Decision 10). */
export interface InklewriterImage {
  readonly url: string;
  readonly stitch: string;
}

/**
 * A section label or flag name the converter cannot turn into a name, and the name it was given instead. The writer sees
 * the new name in the imported dialogue, so the rename is reported rather than made silently.
 */
export interface InklewriterRename {
  readonly kind: 'section' | 'flag';
  readonly from: string;
  readonly to: string;
}

/** An Inklewriter story read: the Ink import plan, the Ink text, its title, its images, and what was left behind. */
export interface InklewriterImport {
  readonly plan: InkImportPlan;
  readonly ink: string;
  readonly title: string;
  readonly images: readonly InklewriterImage[];
  /** The parts not imported, each named for the losses report. */
  readonly losses: readonly string[];
  readonly notices: readonly string[];
  readonly renames: readonly InklewriterRename[];
}

/** A read, or a refusal flattened to a code and a message so it survives a Worker clone. */
export type InklewriterResult =
  | { readonly ok: true; readonly value: InklewriterImport }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
