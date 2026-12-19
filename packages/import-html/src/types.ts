/**
 * The HTML walker public result shapes (#299): what a page walk returns — blocks, losses, pictures, notes, anchors and
 * the regions a reader kept apart — and the options a caller hands it. Types only; the walker in walker.ts fills them.
 */

import type { ImportBlock, LossWarning } from '@caotang/import-core';
import type { XmlElement } from '@caotang/import-read/xml';

/** What the walker kept out, counted for the report. */
export interface HtmlDropped {
  scripts: number;
  styles: number;
  iframes: number;
  forms: number;
  eventAttrs: number;
  unsafeLinks: number;
  /** `<audio>` and `<video>` players, which an import cannot keep. */
  media: number;
}

/** A footnote reference in the text, and the note it points at, joined by their fragment. */
export interface HtmlNoteRef {
  fragment: string;
  label: string;
  blockIndex: number;
}

export interface HtmlNote {
  fragment: string;
  md: string;
  /** The block index the aside sat before, so an unreferenced note can follow its own place in the text. */
  blockIndex: number;
}

export interface HtmlWalkResult {
  blocks: ImportBlock[];
  losses: LossWarning[];
  /** Image asset refs to their targets (`data:` URIs and relative paths), for the reader to resolve. */
  images: Map<string, string>;
  /** Remote http(s) image targets, listed as not downloaded unless the writer opts in. */
  remoteImages: string[];
  dropped: HtmlDropped;
  /** Each element `id` to the first block it produced, so a reader can address a block by fragment (an EPUB nav entry). */
  anchors: Map<string, number>;
  /** `epub:type="noteref"` links, written as `[^n]` in the text. */
  noterefs: HtmlNoteRef[];
  /** `epub:type="footnote"` asides, kept out of the text and returned as their Markdown. */
  notes: HtmlNote[];
  /** The regions `options.skip` named, each with the block index it sat before, for the reader to keep apart. */
  skipped: HtmlSkipped[];
}

/** A region the reader took out of the text: the selector that matched, where it sat, and the element itself. */
export interface HtmlSkipped {
  selector: string;
  blockIndex: number;
  element: XmlElement;
}

export type HtmlWalkError = { kind: 'not-xml'; message: string };
export type HtmlWalkOutput = { ok: true; value: HtmlWalkResult } | { ok: false; error: HtmlWalkError };

export interface HtmlWalkOptions {
  /** `Signals.sourceUnit` for the blocks, when the reader knows the page or spine item they came from. */
  unit?: string;
  /** The image refs' namespace, so two pages' pictures never share a ref. `import:html-image-` by default. */
  refPrefix?: string;
  /**
   * Regions to keep out of the text, each `.class` or `#id`: a page's own metadata, summary or notes, which a reader keeps apart
   * rather than importing twice. They come back in `skipped` with the block index they sat before.
   */
  skip?: readonly string[];
  /** The first footnote label this walk may use. A reader of several pages passes the next unused label, so labels never collide. */
  firstNoteLabel?: number;
}
