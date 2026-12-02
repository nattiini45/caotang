# import-markdown — the Markdown reader

Status: built (#280, epic #263). Package `@caotang/import-markdown`.

The Markdown reader turns a single `.md` file, a folder of chapters and scenes, or a zip of either, into the import block list
([import-core.md](import-core.md) §2) with its front matter mapped and its losses. Like the other readers it has **no DOM and no
third-party dependencies**, so it runs on the main thread, in a `'self'` Worker and in Node. Deciding where chapters and scenes start
is the shared splitter's job; this reader only emits blocks and the per-file front-matter facts.

## 1. Inputs and outputs

- `readMarkdownFile(bytes, fileName, { encoding?, tokenNamespace?, dropUnresolved? })` reads one file. `readMarkdownArchive(archive, { encoding? })` reads a
  folder or zip opened by `@caotang/import-read/zip`. Both return `{ ok: true, value }` or `{ ok: false, error }`; nothing throws for
  anything about the input.
- **Picture tokens are per file.** `parseMarkdownBody(body, sourceUnit?, tokenNamespace?)` names a picture `import:markdown-image-<n>`, or
  `import:markdown-image-<namespace>-<n>` when a namespace is given. A caller merging several files into one document must give each a
  namespace (`readMarkdownArchive` uses the file's index): without it two files' first picture share one token and one file's bytes (#282).
- The value is a `MarkdownImport`: the `ImportDocument` (blocks, footnotes, losses, metadata, assets), a `frontMatter` record keyed by
  the blocks' `sourceUnit`, a `title`, the resolved picture bytes, every original picture target, the http(s) `remoteImages`, and the archive members `leftOut`.
- Errors: `ask-encoding` (the preview offers its encoding picker), `too-large`, `too-many-lines` (the plain-text reader's caps),
  `no-markdown` (an archive with no `.md`/`.markdown`/`.mdown`/`.mkd` file), `archive` (an entry could not be read).

## 2. Body dialect

The body is normalised to the Caotang dialect (CommonMark plus GFM strike and images, footnotes as inline `[^n]`; in an archive each file's syntactic footnote labels outside inline and fenced code are namespaced before the files are merged, so repeated labels cannot cross scenes and literal code stays unchanged):

- ATX headings (`#`…`######`) keep their level; an **empty heading** is left empty so the splitter reads it as a scene break.
- A **setext underline** (`===` level 1, `---` level 2) under a paragraph line is a heading, not a thematic break.
- Thematic breaks (`***`, `---`, `* * *`, `___`) become break blocks with their marker.
- **Tables degrade to prose** (cells joined by ` — `) with a `table` loss; **task lists degrade** to `[todo]`/`[done]` prose with a
  `formatting` loss. Both carry structured data so the preview composes their count in the interface language. Nothing is dropped silently.
- Footnote definitions are collected into the side table; `[^n]` references stay inline. Fenced code blocks are kept whole.
- Every block carries `src.sourceUnit` = the file it came from, so a change of file is a boundary the splitter can use.

## 3. Front matter

A leading `---` (YAML) or `+++` (TOML) fence is split from the body; an opener with no closer is not front matter; the closing fence counts only at column zero. YAML is read by the
store's own codec (`@caotang/store/frontmatter`, extended for imports — [project-format.md](project-format.md) §3); a valid YAML key outside the store's project-format subset is preserved non-fatally rather than rejecting the file. TOML is read by a small
reader for its common subset (`key = value`, strings, numbers, bools, arrays of scalars, including arrays written over several lines); double-quoted basic-string escapes are decoded, while single-quoted literal strings keep their backslashes.

The mapping: `title`/`author`/`language` → metadata; `synopsis`|`summary`|`description` → synopsis; `tags`|`keywords` → keywords;
`status`, `label`, `pov`/`POV` as written; `day`|`storyDay` → a numeric day offset only when it is an integer inside the command's range (an invalid value stays in notes); `prologue: true` / `epilogue: true` → the story part.
**Every other key is kept verbatim as a YAML block in `notes`** (the keep-everything rule), including nested lists and maps the codec
preserves as literal blocks; flow-sequence items copied there keep YAML-safe quoting so a comma inside one item does not become two items.

## 4. Folder and zip structure

Each Markdown file is a scene (`sourceUnit`) and every directory prefix is a chapter, with child directories nested beneath their parents. The splitter first keeps every file whole; the preview then replaces its per-file chapters with the nested directory grouping the archive itself declares, because a unit boundary names a file rather than a folder. Files are read in **numeric-prefix natural order** (`2.md` before `10.md`), residue (`__MACOSX/`, `._*`, `.DS_Store`) left out, and the order remains editable in the preview. The title is the first file's `title`, else the folder/file name with its extension and leading number stripped.

## 5. Pictures

Relative image targets are registered as assets and, in an archive, percent-escapes are decoded safely before they are resolved against the files nearest the referencing file's folder;
the asset keeps its byte count. Remote targets (`http:`, `https:`, protocol-relative) are **listed and never fetched**: this import offers no network switch, so it makes no request at all. A target that resolves to bytes the picture pipeline would refuse (not PNG, JPEG or WebP, or over its size caps) is not offered, and neither is a target with no bytes. In either case the reference becomes its alt text — the writer's own words — and the target is named as an `image-unreadable` loss; no internal `import:` placeholder is written, in body text or a footnote definition. The preview rewrites kept references to `import:assets/…` and routes the bytes through the picture pipeline.

Archive members that are neither Markdown nor pictures (residue apart) are returned as `leftOut` and named in the preview report; nothing is skipped silently.
