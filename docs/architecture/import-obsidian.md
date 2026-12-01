# import-obsidian — the Obsidian vault and Longform reader

Status: built (#281, epic #263): reader, Worker, preview, UI, guides and e2e. Package `@caotang/import-obsidian`.

## 1. What it reads

Obsidian is a local-first notebook: a vault is a folder of Markdown notes plus `.obsidian/` config. The Longform plugin writes a
manuscript as an index note whose `longform:` front matter lists its scenes in order, optionally nested into Parts. This reader is
an adapter over the Markdown reader ([import-markdown.md](import-markdown.md)): it resolves Obsidian's syntax, names the Longform
index, classifies codex notes, and hands the manuscript to the Markdown reader. Because LegendKeeper and Milanote export plain
Markdown folders, those exports read through this same vault path. It reads a vault folder or a zip of one. No DOM, no
third-party dependencies; it runs on the main thread, in a `'self'` Worker and in Node.

## 2. The syntax it resolves

- Wikilinks `[[Note]]`, `[[Note|alias]]`, `[[Note#Heading]]`, `[[Note#^block]]` become their display text (the alias, else the note
  name without a heading or block anchor). Caotang's name-based mention index then links codex names automatically.
- Embeds `![[image.png|300]]` become picture tokens namespaced by note, so two notes cannot share one token; an unresolved or unusable picture keeps its alt text and is a loss, never an internal ref that resolves to nothing; `![[Other Note]]` inlines the target note's body (default on, a cycle guard falls back to the title text).
- `%%comments%%` (inline or across lines) become scene notes, never dropped; in a codex note they stay on its research page under `Comments`. `==highlights==` keep their text and drop the markers, counted.
- Callouts `> [!type]` stay blockquotes with a labelled type. A whitespace-separated trailing `^block-id` is stripped, counted.
- `#tags` become keywords; a heading (`# Word`) is left alone. `aliases:` front matter is kept for the codex entry, including a block sequence; `tags:` becomes keywords.
- Dataview fields (`Key:: value` on its own line, `[key:: v]` / `(key:: v)` inline) map like front matter: the keys the import
  understands (`status`, `pov`, `synopsis`, `tags`…) become scene facts, every other key is kept as a notes line, and front matter
  wins a shared key. Own-line fields leave the prose; inline ones keep their rendered value. All are counted.
- Fenced code and inline code are never rewritten.

## 3. The vault

`.obsidian/`, `.trash/`, templates, `.canvas` and `.base` are skipped and listed. Attachments resolve by shortest unique path across
the vault, honouring `.obsidian/app.json`'s `attachmentFolderPath` (`""` root, `"./"` the note's folder, `"./sub"` a subfolder, a named
folder). `.obsidian/app.json`'s `newLinkFormat` is honoured beside it: under `relative` and `absolute`, the exact path from the note's folder or the vault root wins, and a path with no file falls back to the shortest-name search. Codex notes are classified by folder (`Characters/`, `Locations/`, `Items/`…), a `type:`/`category:` property, or a `#character`
tag, into the codex types (character, location, object, lore, subplot, other); other properties stay on the research page, a front-matter or Dataview property whose value is one wikilink becomes a relation to that note, note and picture embeds on the page resolve like manuscript embeds, and the preview lists the rows to confirm or fix.

## 4. Longform

The index note's `longform:` block names its `format` (scenes or single), `title`, `draftNumber`, `sceneFolder`, ordered `scenes:` and
`ignoredFiles`; ignored files are left out and listed. The reader keeps every draft as `drafts` and reads the highest `draftNumber` unless the caller names one; an unknown number falls back to the highest. Scenes the chosen index does not list are named as `unlisted` by path, left out by default, and only imported under one top-level `Unlisted scenes` heading when the caller asks. Nested scene lists keep their depth as nested folders (decision 2), instead of flattening. A scene the index names but no note resolves is named in `missing`, left out, and reported. `format: single` goes to the splitter.

## 5. The preview and the commit

The reader runs in the preview's `'self'` Worker host (reader-host.ts) under the archive caps, with a timeout and Cancel. The shared
preview shows the proposed binder, the codex rows and a losses report; with two or more drafts it offers a **Longform draft** chip whose change re-reads the vault, and unlisted scenes are a count-named option that starts off. nothing is written until **Import**, which commits one
`binder.importTree` (pictures and codex included), and one Undo takes all of it back. A note's mapped facts attach once, on the leaf scene that carries its text, as commit-form scene metadata rather than prose. Every imported text goes through the import
injection scan.
