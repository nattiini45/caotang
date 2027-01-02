# Import: Word `.docx` (#279)

Status: **built**. Own reader `@caotang/import-docx` on the shared zip reader ([import-read.md](import-read.md)) and XML reader; the
blocks go to the splitter ([import-core.md](import-core.md)) and the preview ([import-preview.md](import-preview.md)).

Decision 1 (2026-10-31, owner): **an own reader on the shared XML layer**, not mammoth. No new dependency, no second zip library,
and a reject mode for tracked changes that mammoth does not have. pandoc and mammoth are behavioural references only; no code is
copied. There is no `eval`, `new Function` or WebAssembly in the chain, and the reader is a lazy chunk.

## 1. What it reads

| In the zip | What it gives |
|---|---|
| `word/document.xml` | the body: paragraphs, tables, content controls |
| `word/styles.xml` | style names, `w:basedOn` chains, outline level, alignment, bold, caps, size |
| `word/numbering.xml` | list levels: bullet or decimal, and the level's indent |
| `word/_rels/document.xml.rels` | relationship ids to pictures and hyperlinks |
| `word/footnotes.xml`, `word/endnotes.xml` | note definitions |
| `word/comments.xml` | comment text, author and date |
| `word/media/*` | the pictures |
| `docProps/core.xml` | title and creator |

A `.docx` that is not a zip, or a zip with no `word/document.xml`, is refused with a plain message. A zip **of** `.docx` files is
read as a batch: one unit per file, so the splitter makes a chapter per file. A member that cannot be read, opened or parsed is
named as a loss before confirmation, so an incomplete batch is never offered as complete. When no member yields importable text, the refusal names every skipped file and its reason.

## 2. Paragraphs and signals

A paragraph's style is resolved through `w:basedOn` (a cycle stops at the style already seen). The reader keeps, as `Signals`:
`styleName` (always, so the preview can make any style a chapter), `outlineLevel` (from the style or the paragraph),
`align`, `allBold`, `allCaps`, `fontSizeRel` (the paragraph's median run size over the document's), `pageBreakBefore`,
`emptyBefore` / `emptyAfter`, and `toc` for a generated table of contents.

A heading is a paragraph whose resolved outline level is 1–6, or whose style name is Title / Heading n / a localised equivalent
Word writes (`Überschrift n`, `Titre n`, `标题 n`). The text stays as written; the splitter decides what a heading means.

**A TOC never becomes chapters.** A `w:sdt` whose `w:docPartGallery` is `TOC`, or a paragraph holding a `TOC` field instruction, is
marked `toc` and counted; the splitter leaves it out.

## 3. Runs

`w:t` is text (`xml:space="preserve"` keeps its spaces), `w:tab` a tab, `w:br` a line break, `w:br w:type="page"` a page break.
Source text is escaped before it reaches Markdown, so literal `*door*`, backticks, `[name](target)` or a line-start marker stays
prose; only the formatting the reader itself generates becomes Markdown. The plain `text` of a block is collected beside that
rendering, not reconstructed from the Markdown afterwards, so a generated hyperlink cannot leak its target into a title or preview. Bold, italic and strike become Markdown; **underline
becomes italics** by default and is counted (option: off). Small caps, fonts, colours, highlighting and indents are dropped and
counted. `w:hyperlink` keeps its text and, when the target passes the safe-href rule (http, https, mailto or relative), its link;
a `javascript:` target keeps the text only and is counted.

Lists: a paragraph with `w:numPr` becomes `- ` or `1. ` by its level's format, indented two spaces per level. A quote style
(`Quote`, `Block Text`, `Intense Quote`) becomes `> `.

## 4. Tracked changes, notes and comments

`w:ins` and `w:del` are read in one of four modes, chosen in the preview:

| Mode | What happens |
|---|---|
| **accept** (default) | insertions kept, deletions dropped; both counted |
| **reject** | insertions dropped, deletions kept; both counted |
| **keep** | insertions kept, deletions listed in the notes of the scene that holds them |
| **review** (#439) | the accepted text becomes the document, and the same file with every change rejected is returned beside it with each change and each comment, so the import can store them as pending suggestions ([review.md](review.md)) |

`w:moveFrom` / `w:moveTo` follow the same rule. A paragraph mark that was inserted or deleted (`w:rPr/w:ins` inside `w:pPr`) does
not merge or split paragraphs: the reader keeps the paragraph as it stands and counts it.

Footnotes and endnotes become inline `[^n]` where the reference stands, with the definition returned for the scene that holds it
(decision 3). Comments become the notes of the chunk that owns their anchor, as `> "anchored text"` then the comment, its author
and its date.

**Review mode (#439).** `tracked: 'review'` reads the file twice: once as a reader who accepted every change (the document the
import stores) and once as one who rejected every change. The pair, with the changes and the comments the first walk recorded, is
what a pending review is derived from, so the two texts can never disagree about anything but the tracked changes themselves. Each
block is returned with the block of the other walk that came from the same paragraph (`alignment`), so a paragraph only one walk holds
is a whole paragraph a change deleted or inserted. They differ in nothing else by construction: a note reference inside a change still
counts in both walks, so the labels after it agree, and **a picture inside a tracked change is left out of both** with a
`tracked-change` loss, because a review holds words only. A fragment a walk does not hold — a deletion in the accepted walk, an
insertion in the rejected one — leaves that walk as it was: the fragment's run sizes and page breaks are put back, and a comment
range open around it keeps the passage it had anchored before it. A comment is still a note of the scene that owns its anchor, and
is additionally returned as a review comment with the passage it anchored, with the emphasis the block's Markdown gives it and
without the words of a change the walk does not hold: a comment spanning `A`, a deleted `old` and `B` is anchored to `AB`. A change or
a comment is keyed to the block its paragraph produced in the accepted document, or, when a change deleted the whole paragraph, to the
block of the rejected document. A change is recorded whenever its fragment rendered to anything at all, a space or a tab included;
only a fragment that rendered to nothing — the picture a change carried — is not recorded. A batch zip offsets each file's changes and comments to the merged document, and the rejected
document's own notes, comments and losses to the rejected document's blocks.

## 5. Pictures, tables and what is dropped

`w:drawing` (and legacy `w:pict`) resolve `r:embed` through the relationships to `word/media/…`, including pictures inside a
grouped drawing. PNG, JPEG, GIF and WebP come in as `import:docx-image-<n>` with the alt text from the picture shape's label
(`wp:docPr` or `pic:cNvPr`); **EMF/WMF are listed and skipped**, and **SVG is refused** (the
picture registry's rule). A paragraph holding only pictures emits every placement in document order, each reference paired with
its own alt text. A batch gives each file its own ref namespace.

A table becomes one paragraph per row, its cells joined with ` — `, with a `table` loss. Headers and footers are not read. Text
boxes are listed as a loss with their text kept as a paragraph, whether the box is attached to a run or nested inside a Word
drawing, VML shape or object. Nested boxes flatten in document order with their paragraph boundaries kept, and a picture inside one is registered only once.

## 6. Safety and limits

The binder refuses a `.docx` or batch zip above the shared archive size cap before reading the file.

The zip is opened with the shared caps and zip-bomb guard; the XML reader skips DOCTYPEs and never expands entities. The parse runs
in the preview's `'self'` Worker with a timeout and Cancel. Every imported text goes through `scanImport`. Nothing is written before
**Import**, which commits one `binder.importTree` that one Undo takes back, pictures included.

## 7. Tests

`packages/import-docx/test` builds synthetic `.docx` zips: heading styles and a `basedOn` chain, a Shunn manuscript (centred
"Chapter One" and `#` breaks), a Google Docs export, German style names, a TOC field, tracked changes in all four modes —
review mode's two renderings, its comments, and the note and the pictures inside a change, a discarded run's page break and size,
and a whitespace-only change —, footnotes,
endnotes, comments, literal Markdown punctuation beside real formatting, a list, a quote, a table, direct and nested text boxes,
a PNG, two pictures in one picture-only paragraph, grouped drawings with pictures and text boxes, an EMF and an SVG, a `javascript:` link, and a batch zip with unreadable members.
