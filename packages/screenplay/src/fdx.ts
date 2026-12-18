/**
 * Final Draft's XML — [screenplay.md §5.2](../../../docs/architecture/screenplay.md).
 *
 * Import is the v0.1-of-track half. Every paragraph is typed, so the import is mechanical:
 * FDX paragraphs become the element model, the element model becomes Fountain text, and
 * the Fountain importer maps that onto sections and scenes. Emit is the v0.2-of-track half,
 * and it is written to D11's answer: typed paragraphs, the title
 * page, `SceneProperties` Length and Page where pagination computed them, scene numbers kept
 * verbatim from the heading, and the page-number header layer from the paginator's pages.
 * Revision marks, locked pages and their colours are never emitted, since the model stores none.
 *
 * Scene numbers use the `Number` attribute, scene lengths the whole-page-and-eighths fraction,
 * and the page-number layer the `HeaderAndFooter` encoding that Final Draft-written files carry.
 * Verification inside Final Draft itself remains the fixture task tracked in issue #22.
 *
 * The reader (`fdx-xml.ts`) builds a tree in one forward pass, so it reads nested paragraphs as Final Draft writes
 * them and stays linear in the size of the file. Only a paragraph directly inside `<Content>` (or at the top of a
 * fragment), or directly inside a `<DualDialogue>` there or in such a paragraph, is a script paragraph: the
 * paragraphs inside a scene's `SceneProperties`, a `ScriptNote`, the title page, the header and the other settings
 * blocks are not. Import is tested on hand-written XML in the shapes Final Draft and other writers use and on one file
 * Final Draft wrote (`test/fixtures/TestFDX-FD.fdx`, from wildwinter/screenplay-tools, MIT).
 *
 * The implementation is split by responsibility under `fdx/`: `types.ts` (the public shapes), `vocabulary.ts` (the
 * FDX paragraph-type map both ways), `text.ts` (shared helpers), `document.ts` (paragraphs, notes, the title page),
 * `importer.ts` (paragraphs to Fountain elements and `importFdx`) and `writer.ts` (the FDX emit). This module is the
 * public face that re-exports them.
 */

export { FDX_MIME, type FdxImportReport, type FdxImportedScript, type FdxParagraph, type FdxRenderOptions, type FdxRenderResult, type FdxRenderer, type FdxSegment } from './fdx/types.js';
export { lengthInEighths, parseFdxParagraphs, parseFdxTitlePage } from './fdx/document.js';
export { importFdx } from './fdx/importer.js';
export { renderFdx, createFdxRenderer } from './fdx/writer.js';
