# The Scapple import (#295)

> Status: **built** (#295). `packages/import-scapple` (`@caotang/import-scapple`) reads Scapple `.scap` XML in the import preview's `'self'` Worker, and **Import Scapple…** opens the shared preview. Epic: #263.

The writer opens a `.scap` board from **Import Scapple…** in the manuscript menu. The file is XML, read locally in the
preview's `'self'` Worker through the shared XML reader; there is no zip, network fetch, script execution, DOM parser,
WASM or third-party dependency. The whole import is the shared preview of [import-preview.md](import-preview.md): nothing
is written until Import, which commits one `binder.importTree` with one undo. Scapple 1.1 and 1.2 files are read;
another version, malformed XML, an oversized board or one over its 2,000-note cap, another XML document and a board with no notes are named refusals.

§1 What it reads. Every `Note` keeps its id, text, position, size, `ConnectedNoteIDs` lines and `PointsToNoteIDs` arrows.
The id lists use Scapple's comma-and-inclusive-range spelling (`1,3-5,7`), capped at 64 entries in one note's list with the rest reported; a reference to a missing note does not reject
the board and is listed as a dangling connection. `BackgroundShapes` carry only geometry in the format; a note belongs to
the smallest shape that contains its centre. `NoteStyles` are read with the file's own names and affect flags. Scapple
does not store a style reference on a note: a note belongs to a style only when every property that style says it affects
matches the note's own appearance, within the colour precision the file writes. That inference is named in the losses.

§2 The three modes. The default **one Research document** keeps every note in reading order — top to bottom, then left
to right — as one document named `Scapple: <file>`, followed by a Connections section. Each source note is a first-level
list item there and each outgoing arrow or undirected line an indented item, so the whole board's text and links survive
together. **Research cards grouped by background shapes** makes one Research document for each note; the note's text is
its synopsis as well as its card body, embedded notes are grouped under a folder for their background shape, and notes
outside every shape stay ungrouped. **Style-classified codex entries** offers the file's style names and Caotang's codex
types. Notes matching the chosen style become codex rows of the chosen type with their full text on Research pages; notes
that do not match stay as grouped Research cards. The writer can still skip, rename or import each codex row as a page
only in the shared codex table.

§3 Connections and relations. A `PointsToNoteIDs` entry is a directed arrow from the note that carries it to the target.
In the style-classified mode, an arrow to another imported entry or an existing codex entry becomes a typed codex relation; the preview carries the target note's identity internally and resolves it only after the writer's row answers are known, so a skipped or duplicate-titled target cannot resolve to the wrong entry. The shared batch
import creates the relation after the batch entries exist; a relation whose target is left out or impossible is omitted and reported. Undirected `ConnectedNoteIDs` lines have no direction, so they are
kept as text in the note or board rather than inventing one. An incoming arrow is marked as incoming in a note's own connection list; the board-wide list writes each undirected line once. Arrows past the codex's 40-relation cap, connections to notes that are neither imported entries nor existing codex entries, and every
connection in the board and card modes, are text in the same way. Dangling ids are named with their source note.

§4 Images, formatting and losses. `<ImageData>` is base64. PNG, JPEG and WebP payloads become picture assets linked in
the note or page that carries them. Only the shared batch's first 500 pictures are offered to Import; later supported pictures are left out before commit and reported. Another payload, invalid base64 and an image over the image cap are left out and
named; Scapple commonly embeds TIFF data, which Caotang's picture registry does not accept. Note positions, colours,
borders, fonts and alignment are visual layout rather than manuscript content and are not kept; the import preserves the
board's structure through reading order, background-shape grouping and the chosen style classification, and the loss list
says so. Inline bold, italic and font ranges are flattened to plain text and counted. Text over the per-note cap is cut
and counted. While the preview is built, the generated Research-document bodies share the import batch's 20,000,000-character aggregate budget, and codex pages share the codex batch's matching budget: whole Markdown blocks are kept only while their canonically serialized length fits, so an image expression is never cut in half, and blocks past the budget are left out with the omission reported rather than letting the whole import fail validation. Board display, auto-fit and print settings are application layout, not manuscript content, and are counted in the losses. Every imported title, body, synopsis, codex description and page goes through the preview's injection scan.

§5 Shared batch relations. `codex.importBatch` entries may carry `relations`, each naming another entry of the batch or
an existing codex entry by name or alias. Preview sources may additionally carry an internal target-row identity with the name; the commit uses that identity after skip, rename and page-only answers are known, then emits only the final entry name, with an optional label. The validator refuses a missing target, a self-link,
more than §2.3's 40 relations, an over-long label and unknown fields before anything is written. The apply resolves the
names after every entry exists and mints ordinary `rel_` relations, so Undo of the import removes the links with their
entries. `binder.importTree` passes the same rows through the same validation and performs the same resolution inside its
one undo group.
