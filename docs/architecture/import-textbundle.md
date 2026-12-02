# import-textbundle — the TextBundle and TextPack reader

Status: built (#282, epic #263); reader, Worker, preview and UI. Package `@caotang/import-textbundle`.

TextBundle (a `.textbundle` folder) and TextPack (its zip) are the open interchange of the Apple writing apps: Markdown plus `assets/`
plus `info.json`. This reader is a **thin layer over the Markdown reader** ([import-markdown.md](import-markdown.md), #280): it finds the
bundle's text and info, names the app, applies that app's comments, tags and Content Blocks, and hands the body to the Markdown reader.
Like the other readers it has **no DOM and no third-party dependencies**, so it runs on the main thread, in a `'self'` Worker and in Node.

## 1. Inputs and outputs

- `readTextBundle(archive, options?)` reads a TextBundle folder, a TextPack zip, a Ulysses group export or a Bear `.bear2bk` backup opened by
  `@caotang/import-read/zip`; the app boundary passes `bearBackup` when the chooser file name ends in `.bear2bk`, because a one-note backup carries no other truthful container signal in its bytes. It returns `{ ok: true, value }` or `{ ok: false, error }`; nothing throws for anything about the input.
- The value is a `TextBundleImport`: the Markdown reader's `ImportDocument`, per-file front-matter facts (their scene metadata carried once onto the leaf scene), title, resolved picture bytes,
  the detected `app`, `notices` naming what was mapped or kept out, `bundles` (one `TextBundleNote` per bundle, in import order, with its
  title, Markdown-or-Fountain kind, tags, unit and dates) and `container` (`single`, `bear-backup` or `group`).
- **One bundle is one document**, unchanged: its unit is its text file's name and no heading is added. **Many bundles are one document
  with a chapter per note**: each note gets an `# <title>` heading, its unit is its own `text.md` path, and its picture tokens are
  namespaced so two notes' pictures keep their own bytes. A Bear backup reads oldest first by `creationDate`; every other container keeps
  its folder order, numbers natural (`2` before `10`).
- Errors: `no-text` (no `text.md`/`.markdown`/`.mdown`/`.mkd` and no `text.fountain`), `fountain` (a lone `text.fountain` bundle, or a lone bundle whose `info.json` type names Fountain, routes to the screenplay importer),
  `ask-encoding`, `too-large`, `too-many-lines`, `archive`.
- A mixed container is classified per bundle, never by its first metadata file: every Markdown or TextBundle note stays on the Markdown path, and every Fountain bundle becomes one screenplay-kind document beside them in source order. One Fountain bundle next to Markdown notes never diverts or drops the container.

## 2. App detection and mappings

`info.json`'s `creatorIdentifier` names the app; without it, or when the JSON is malformed or not an object, the bundle is `generic`. In a container the first app named wins.

- **Ulysses** — `%%` comments (a whole line or inline, to the line's end) and `++inline++` comments become notes, never dropped. Material
  sheets are excluded by Ulysses itself, so an export holds only the sheets the writer chose.
- **Bear** — `#tag`, `#nested/tag` and closed `#multi word tag#` become keywords **in the order the note wrote them**, with Unicode letters and numbers whole; a leading `# H1`
  equal to the title is stripped. A `.bear2bk` backup is a zip of TextBundles, even when it holds only one note; `bundleDates` reads `creationDate`/`modificationDate` from
  `info.json` or from Bear's own `net.shinyfrog.bear` dictionary. The project has no date field, so the preview keeps them once per note as a note line
  (`Created …` · `Modified …`) and the report says so.
- **iA Writer** — the trailing Authorship block (`---` … `...`) is kept out of the body and reported; `[%key]` variables stay as text.
  **Content Blocks** (`src/ia.ts`), only in a bundle iA Writer made: a line holding only a path rooted at `/` stands for that file, in the order the index lists them.
  `/Chapter 1.md` takes the file's text in (recursively, depth 8, a cycle kept out and reported); `/images/x.png "caption"` becomes
  `![caption](images/x.png)` so the bundle resolves its bytes, with a space in the path percent-encoded so Markdown still reads it as an image; `/data.csv` (or `.tsv`) becomes one paragraph per row, its cells joined with
  a comma and a space, reported as an approximation because the columns are not kept; quotes keep a comma or a newline inside its cell, and a `.tsv` separates at tabs. A path no file carries, and a file the import does
  not read (a `.pdf`), keep their line as text and are named in the report. A fenced code block is never read for blocks; a fence closes only on the same mark, so a mismatched marker does not expose its contents as blocks. The archive's
  text files are read only when a body actually names one.

## 3. Pictures and the keep-everything rule

Each picture resolves against its own bundle's folder and `assets/` first, then anywhere in the container. The target is joined to the
bundle's folder with `.` and `..` walked, so a Ulysses sheet reaches its group's pictures with `../assets/x.png`; a path that climbs out
of the container answers to no entry and is not read. A remote target is never fetched: this source has no network option, and the
preview offers none. A target the container does not carry, and bytes the picture pipeline would refuse (not PNG, JPEG or WebP, or
over its size budget), keep their alt text in the block and are named as losses: an unresolved `import:` token is never written, so one
unsupported picture cannot refuse the rest of the import. Footnotes stay as `[^n]` (decision 3). Comments go to notes, never dropped. The commit is the
shared preview's one `binder.importTree`, so one Undo takes all of it back, pictures included.

## 4. The preview

`apps/desktop/src/import-preview/textbundle-source.ts` shows the container through the shared splitter source. The file choice first asks
the opened Worker only whether the input is one lone Fountain screenplay; a Markdown bundle or mixed container is not parsed before its dialog, so its full read
keeps the preview's progress, cancel and timeout. In a mixed container the Fountain bundles are marked `kind: 'screenplay'` in the proposed tree and the report counts both kinds: screenplay documents beside prose documents. Two choices belong to the writer, not the reader:

- **Bear tags** — a chip offered when a Bear container has tags: `Keywords on each note` (the default) or `A folder per tag`. With folders,
  the notes are grouped under a folder per tag segment (`#harbour/night` nests), the first tag placing the note and every tag staying on it
  as a keyword; an untagged note stays at the top. A tag folder spans the blocks of the notes it holds. This is a plan choice, so it does
  not re-read.
- **Where it goes** — a Bear backup is a note app's archive, so its top-level nodes carry `place: 'research'` and the import lands in
  Research. The preview's **Into** control is fixed to “This project, Research” there, rather than offering a manuscript target the
  plan would not use; sorting it by tag into folders sends it to the manuscript instead and the ordinary **Into** choice returns.
  Every other container goes where the writer's **Into** choice says.

The report names each mapping and each approximation: Ulysses comments, Bear tags, Bear dates, Content Blocks taken in, CSV as paragraphs,
and every block line that stayed as text.
