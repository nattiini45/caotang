# Scrivener import spec (v1)

> Input: a `.scriv` folder/package or a zip of one, held locally. Output: a proposed binder tree in the shared import preview, then one `binder.importTree` commit. Covers the project reader and upload path (#275); codex metadata (#276), comments/footnotes beyond the shared RTF reader (#277) and snapshots (#278) are their own specs when they land.

## 1. Input and projects

- The manuscript import menu has one Scrivener section, **Import Scrivener project…**. It accepts a zip, a dropped `.scriv` folder/package, and Chromium's folder picker. The inline Mac instruction is: “On a Mac: Control-click the project → Compress, then drop the .zip here”.
- A `.scrivx` file may be at any depth. This version needs only `.scrivx`/`.scrivproj`, `synopsis.txt`, `notes.rtf` and `content.rtf` members; `search.indexes`, `binder.*`, `QuickLook/`, snapshots, comment sidecars, settings and external media are never read as content. A folder pick filters unneeded members before reading bytes; their titles still come from the binder, so a research-heavy project does not load unneeded media. A zip is opened through the shared central-directory reader, and entry bytes are inflated only when the member is needed. Its own finite caps are a 1 GB compressed archive and 10,000 central-directory entries; unneeded members are omitted before the total-content cap counts, so research-heavy projects do not allocate memory for bytes the import never reads, while the raw central-directory count stays capped before filtering.
- A zip or folder holding several `.scrivx` files shows a **Project** choice in the preview. Changing it re-reads that project in the Worker; the first project is only the initial choice.
- Scrivener 3 (`Version="2.0"` in the `.scrivx`) is read. Scrivener 1 `.scrivproj` and other versions/creators are refused with the upgrade message: open the project once in Scrivener 3, save it, and import that copy. Scrivener 2/1.9 read-only import is not built; the same honest upgrade path is used rather than a partial read.
- Untrusted input rules are the shared archive rules: path normalisation, entry/count/byte caps, no network access, no scripts, and the shared namespace-aware XML reader. The reader runs in the import-preview Worker and the reader package is loaded only when this import is used.

## 2. Binder mapping

- `DraftFolder` is the manuscript subtree; its own node is not imported. `Folder` becomes a folder and `Text` a document. Nested parts remain nested at whatever depth the project has.
- A text item with children, or a folder with body text, becomes a folder plus a first child document holding that text. The child takes the first synopsis line, then the first words of the body, as its adaptive title when the item has no better title.
- `ResearchFolder` and every other top-level folder become Research. `TrashFolder` stays out by default; the preview offers **Import Trash** with its document count and imports its children into Research only when chosen. `Template Sheets` stay out and are counted in the report.
- A document's `synopsis.txt` becomes its synopsis, capped at 2,000 characters with truncation listed. `notes.rtf` becomes notes, capped at 50,000 characters with truncation listed. `content.rtf` becomes the body through the shared RTF reader, capped at one million characters. Inline pictures use the preview's picture registry path; external PDFs/WebArchives/media are not read.
- A folder or document with `IncludeInCompile` explicitly `No`, or with non-empty `MetaData` that omits the element as Scrivener for Windows writes the cleared box, is imported into the manuscript and marked **Excluded from compile**. An absent or empty `MetaData` block is ambiguous and stays included rather than silently dropping text. The marker is visible in the binder and compile skips the document, or the folder’s whole subtree, with a compile-log note; there is no separate non-compile folder.
- Label and status vocabularies are read by id and offered in the field mapping as `Label` and `Status`. When the writer chooses to add a missing term, the import carries its Scrivener colour as `#rrggbb` where the project gives one. Keyword trees are flattened as `Parent/Child`, capped at 32 keywords of 64 characters per item.
- PDF, image and other media binder items are named losses. By default each also becomes a Research stub document with its title, synopsis and notes but no binary payload; the preview can turn the stubs off. Section types, compile formats and `compile.xml`, screenplay layout, highlights and colours inside prose, and unreadable bodies are named losses rather than silently dropped.

## 3. Preview and commit

- The preview tree is read-only in this version: the source itself owns the structure, so split/merge/reorder controls do not misrepresent the binder. The normal exclude, destination, field/vocabulary mapping, injection scan, loss report, picture choice and one-undo commit apply.
- Titles and RTF reader scan extras join the injection scan. Trash titles join it only when Trash is chosen.
- Nothing is written during preview. Import commits through `binder.importTree` as one undo group; pictures keep their bytes in the normal staging/picture pipeline.
