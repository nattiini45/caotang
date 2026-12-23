/**
 * The agent's comic tools (comics.md §3.2): `comic.derive`, `comic.letter` and `comic.scriptFromPages` — the three
 * model-backed commands over `@caotang/comic`'s pure planners (`planComicDerive`, `planComicLetter`, `scriptFromPages`).
 * They are native deferred extension rows, like the picture tools: the model names a book (and a script, a page, a
 * panel or a line), and `prepare` fills every guard from the project as it stands — `nodeId`, `doc`,
 * `expectedRevision` and the complete current `expect` values — so a model can never send one, and a page or script
 * that changed since the card was prepared is refused by the bus rather than overwritten. Nothing here writes a
 * picture or any model bytes: derive and letter only ever carry a panel's `assetId` over from the page that was there.
 *
 * Every call dispatches the ordinary `comic.*` command through the bus, so the write is gated, logged and undoable
 * exactly as the spec's table says: derive and scriptFromPages are `write-confirm` (one compensable group), letter is
 * `write-auto` (an exact `comic.setPage` inverse). The plan card's preview is the pure plan itself, as JSON-safe
 * before/after data under one `kind` discriminator (`ComicPreview`), which the app renders.
 *
 * **The module is self-contained until the registry takes it.** `COMIC_TOOL_NAMES`, `COMIC_TOOL_METADATA` and
 * `COMIC_DEFINITIONS` are what `metadata.ts` and `table.ts` join; `COMIC_ACCEPT_EDITS_TOOLS` takes `comic.letter`
 * and not the other two (comics.md §3.2).
 *
 * **Where each tool lives.** The tools are split under `comics/`: `metadata.ts` holds the names and registry rows,
 * `shared.ts` the filters, speaker resolver and book param they share, `preview.ts` the card shapes, `derive.ts`,
 * `letter.ts` and `script.ts` each own one tool, and `definitions.ts` joins the tools for the registry. This file
 * is the module's face: every name the rest of the harness imports is re-exported here, so importers keep naming
 * `tools/comics.js`.
 */

// i18n: model-facing

export { COMIC_TOOL_NAMES, COMIC_TOOL_METADATA, type ComicToolName, type ComicToolMetadata } from './comics/metadata.js';
export { comicDeriveParams, prepareComicDerive } from './comics/derive.js';
export { comicLetterParams, refineComicLetter, prepareComicLetter } from './comics/letter.js';
export { comicScriptFromPagesParams, prepareComicScriptFromPages } from './comics/script.js';
export { COMIC_DEFINITIONS, COMIC_ACCEPT_EDITS_TOOLS, type ComicDefinition } from './comics/definitions.js';
export type {
  ComicNodeRef,
  ComicDerivePagePreview,
  ComicDerivePreview,
  ComicLetterPreview,
  ComicScriptCoveragePreview,
  ComicScriptFromPagesPreview,
  ComicPreview,
} from './comics/preview.js';
