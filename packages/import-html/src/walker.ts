/**
 * The own XHTML-to-blocks walker (#299, epic #263), shared by the HTML, EPUB, AO3, Kanka and Notion imports.
 * It reads well-formed XHTML (a Google Docs "Web page", a Ulysses/Bear/iA HTML export, a saved page) with the
 * shared XML reader — no DOM, no dependency — and emits the import block list with the structure signals the
 * splitter uses. `<script>`, `<style>`, event attributes and iframes are dropped and never run; links pass the
 * safe-href rule; `data:` and relative images are kept as refs, remote ones listed. No `eval`, `new Function`
 * or WebAssembly anywhere in the chain.
 *
 * This is the walk's entry point: it normalises the page, parses it with the shared reader and builds the walk
 * state. The block walk lives in blocks.ts, inline rendering in inline.ts, class rules in css.ts, footnotes in
 * footnotes.ts and the lenient-HTML prep in entities.ts.
 */

import { readXml } from '@caotang/import-read/xml';

import { countDropped, findBody, stylesheetsIn, walkChildren } from './blocks.js';
import { classStyles } from './css.js';
import { normaliseHtml } from './entities.js';
import type { WalkState } from './state.js';
import type { HtmlWalkOptions, HtmlWalkOutput } from './types.js';

export { isSafeLinkTarget } from '@caotang/import-core';
export { normaliseHtml } from './entities.js';
export { collectHtmlFootnotes } from './footnotes.js';
export { escapeText } from './inline.js';
export type {
  HtmlDropped,
  HtmlNote,
  HtmlNoteRef,
  HtmlSkipped,
  HtmlWalkError,
  HtmlWalkOptions,
  HtmlWalkOutput,
  HtmlWalkResult,
} from './types.js';

/** Walk an XHTML page into the import block list. */
export function htmlToBlocks(html: string, options: HtmlWalkOptions = {}): HtmlWalkOutput {
  const styles = classStyles(html);
  const parsed = readXml(normaliseHtml(html));
  if (!parsed.ok) return { ok: false, error: { kind: 'not-xml', message: parsed.error.message } };

  const root = parsed.document.root;
  const body = findBody(root) ?? root;
  const state: WalkState = {
    blocks: [],
    losses: [],
    images: new Map(),
    remoteImages: [],
    dropped: { scripts: 0, styles: stylesheetsIn(root), iframes: 0, forms: 0, eventAttrs: 0, unsafeLinks: 0, media: 0 },
    styles,
    unit: options.unit ?? '',
    refPrefix: options.refPrefix ?? 'import:html-image-',
    anchors: new Map(),
    pendingAnchors: [],
    noterefs: [],
    notes: [],
    noteLabels: new Map(),
    skip: options.skip ?? [],
    skipped: [],
    firstNoteLabel: options.firstNoteLabel ?? 1,
  };
  countDropped(root, state.dropped);
  walkChildren(body, state, {});
  return {
    ok: true,
    value: {
      blocks: state.blocks,
      losses: state.losses,
      images: state.images,
      remoteImages: state.remoteImages,
      dropped: state.dropped,
      anchors: state.anchors,
      noterefs: state.noterefs,
      notes: state.notes,
      skipped: state.skipped,
    },
  };
}
