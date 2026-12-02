# The novelWriter import (#294)

The writer opens a novelWriter project as a zip from **Import novelWriter zip…** or as a project folder from
**Import novelWriter folder…**. Where the browser has the File System Access API the folder choice uses it; elsewhere the
browser's folder file list is the fallback. Both shapes become the shared archive interface and are read in the preview's Worker;
the whole import is the shared preview of [import-preview.md](import-preview.md). Nothing is written until Import,
which commits one `binder.importTree` with one undo. The reader is written from the published File Format
Specification (1.5-R6) and format documentation only. The upstream novelWriter application is GPL; none of its code is
consulted or copied.

§1 What it reads. Exactly one `nwProject.nwx` at the archive root or inside one containing folder, in a novelWriter 1.x
file format (1.0 through 1.5); another or missing `fileVersion` is refused. Its `<content>`
item tree names the ordered roots and documents; a child item without its own class inherits its root's class, as the format
permits. Document text is UTF-8 in `content/<handle>.nwd`, with `content/<handle>.md` accepted for older projects. Lines beginning `%%~` are novelWriter's own restore metadata and
are not imported. A missing, unreadable or non-UTF-8 document is empty in the import and is named in the losses rather
than rejecting the whole project.

§2 Manuscript structure. In `NOVEL` documents with the DOCUMENT layout, Markdown headings carry the structure: `#` a part, `##` a chapter and
`###` a scene; `####` stays in the scene text as a section heading. The current part and chapter continue across consecutive document files until another part or chapter heading opens one; a document with no headings at all starts its own item-named chapter. Text directly under a part or chapter heading is
imported as a scene because Caotang folders hold no text, and that approximation is named in the losses. `%Synopsis:`
and `%Short:` comments become synopsis text; the same `[b]`/`[i]` shortcode conversion as scene text applies there, with unsupported paired shortcodes keeping their words and counted (the two prefixes are interchangeable); other `%` comments become scene notes,
or a Comments section on a note's Research or codex page, rather than story text. `%~` ignored text stays out and is counted.

§3 Tags, references and declarations. Every heading section's `@tag: Tag | Display` names a codex row by its display name
when one is present, with the bare tag as an alias, so one note document can define more than one entry. CHARACTER notes become characters, WORLD locations, OBJECT objects
and ENTITY or CUSTOM lore. A tagged reference resolves case-insensitively and only in the root class its keyword requires. In a scene, `@pov` declares its point of view; the
point-of-view, `@focus`, `@char`, `@object`, `@entity` and `@custom` values declare expected presence; `@location`
values become scene-location attachments. A reference no note tag defines is left out and named in the losses. Caotang keeps
one point-of-view declaration; further `@pov` values and a story tag in a novel document stay in the scene notes and are
reported. Plot,
timeline, template, novel-layout note and untagged note documents become Research documents.

§4 Formatting and vocabulary. `[b]` and `[i]` shortcodes become Caotang's canonical Markdown strong and emphasis.
Other paired shortcodes keep their text but not their formatting, counted in the
losses. A `[footnote:key]` reference with its `%Footnote.key:` comment becomes a Markdown footnote in the scene; an unmatched
reference is left out and reported. `[br]` becomes a hard line break, while vertical-space, page-break and word-count field
codes are left out and reported. Alignment and indentation markers keep their text but not their placement, counted in the losses. The project file's status labels map document status keys to the preview's **Status** field and its importance
labels to **Importance**; when a document omits either key, novelWriter's first label of that kind is the value, as the format defines, so the shared vocabulary mapping decides whether unfamiliar terms are added, mapped or
ignored. A document inactive in novelWriter still imports because Caotang has no inactive document flag; the loss
list says so once for each inactive manuscript document, whether it makes scenes or only a synopsis-bearing chapter.

§5 Archive, Trash, losses and refusals. ARCHIVE and TRASH documents stay out by default and are counted in the
report. The explicit **Import Archive and Trash** choice brings them in as Research documents, with the same shortcode, comment and reference cleanup as other notes. A folder or zip with
no `nwProject.nwx`, more than one project file, unreadable XML, an oversized project or no importable scenes, notes
or entries is refused before the preview opens; an item without its required unique 13-character hexadecimal handle or name is invalid XML. The preview's loss list names unreadable documents, unresolved
references, duplicate tags, unsupported shortcodes and formatting aids, ignored text, inactive documents, untagged note rows
demoted to Research, over-long text that is cut, and folder text moved into scenes.
