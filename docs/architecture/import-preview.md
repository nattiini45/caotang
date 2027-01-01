# Import preview — one dialog for every structured import, committed as one undo step

> Status: **built** (#267). Built: the shared preview dialog (`apps/desktop/src/import-preview/`), its source interface, its
> model (manual edits, the virtualised text pane, the mapping, the codex rows, the report, the commit), the commit command
> `binder.importTree` (bus `descriptors-import.ts`, store `commands-import.ts`), the Twee import moved onto it, the splitter source
> for the block list of #266 (`splitter-source.ts`, import-core.md §5.1), and the preview source of every format reader, each reading in
> the `'self'` Worker host (`reader-host.ts`, `reader.worker.ts`) with a hard timeout and the dialog's Cancel (#390): plain text (#283), RTF and RTFD (#274), Word (#279),
> OpenDocument (#298), Markdown and Obsidian (#280, #281), TextBundle and TextPack (#282), HTML (#299), EPUB (#296), AO3 (#297), captions (#287),
> spreadsheets (#288, #289), Scrivener (#275–#278), Plottr (#290), yWriter (#291), novelWriter (#294), NovelCrafter (#292), Kanka (#293), Scapple (#295), screenplay scripts (#389),
> Highland (#284) and Inklewriter (#286). POV and day are mapping targets (`FIELD_TARGETS` in `model.ts`), and the import can also go into a new project in this browser or in a folder.
> Cross-refs: block list and splitter = Imports epic #263 (research notes `doc-formats.md` §10); commands = [command-bus.md](command-bus.md) §9
> (`binder.importTree`) · codex rows = [codex.md](codex.md) §7.1 · pictures = [pictures.md](pictures.md) D5 (inline spelling) and §6.4
> (the pipeline) · Twee = [dialogue-narrative.md](dialogue-narrative.md) §4 · the injection scan = issue #54.

## 1. What it is for

A Word file, a Scrivener project, a Markdown folder or a CSV of characters arrives as one long thing that has to become chapters,
scenes, notes and codex entries. The writer has to see that proposal and correct it before anything is written, and one Undo has
to take the whole import back. Every structured import shows the same dialog, after the Twee and Script import precedent: nothing
is written until **Import**; the import is one undo step; what the import cannot keep, and what reads like instructions to an AI,
is listed first.

## 2. Sources: readers plug in

The dialog never parses. A **source** (`ImportPreviewSource`, `model.ts`) has read its file (in a `'self'` Worker where the format
needs one) and answers one question as often as asked: *given these rule chips, these options and these manual splits, what is the
proposed tree?* A source gives:

| Part | What it is |
|---|---|
| `load(progress, signal)` | Reads the file once, with a progress line the dialog shows and the dialog's Cancel as the abort. Optional. |
| `prepare(settings, signal)` | Ensures the document for these settings is read, off the main thread where the reader runs in the Worker host (#390). The dialog calls it before planning whenever a reader chip or option changes; a source that caches by its own read key returns at once when the settings are already read. `plan` then reads the cached document synchronously. Optional. |
| `prepared(settings)` | Whether `prepare` would return at once (the document is already read), so the dialog shows no reading flash for the default settings. Optional. |
| `fixedDestination(settings)` | `research` when the source's plan already fixes the whole import there (a Bear `.bear2bk` backup in its note order); the dialog names that destination instead of offering a manuscript target the plan would not use. Optional. |
| `dispose()` | Releases the source's reader (its Worker) when the preview closes or a newer import replaces it. Optional. |
| `chips()` | The rule chips, each a choice: chapters at (Heading n / style "X" / "Chapter N" lines / page breaks / none), scenes at, Parts nest or flatten, front matter to manuscript / Research / skip. The splitter source (`splitter-source.ts`) makes these from #266's `Detected`. |
| `options()` | Reader toggles: tracked changes, comments → notes, underline → italics, images, snapshots, codex auto-detect (decisions 5 and 6, on by default). An option with `network` (host, count, size) is a network step (decision 10): it starts **off** whatever the source says, and its label names the host, the count and the size. |
| `plan(settings, overrides)` | The proposed tree (`PreviewNode`: part, chapter, scene, text, front, back), the text pane's blocks, the ✂ markers with the reason for each, the counts, the losses (`LossWarning`s) and the sanity flags, a flag with a one-click fix as overrides. A plan may instead carry a writer-facing `refusal` when its shape cannot be committed at all. Pure and fast: it is run again on every chip change. |
| `fields()`, `codexRows()`, `pictures()`, `metadata()` | What there is to map: front-matter keys or columns, codex rows (name, type, the passage that names it, a page of its own text, and the source's own `keywords`, `aliases` and `includePolicy`), pictures (staged bytes behind an `import:` ref the bodies use). A row with `preferPage` always gets its page, even when its name also appears in the tree (a Kanka entity, whose name is in the world-history index); without it a name found in the tree is cited there and no page is made. |
| `grid(settings)` | Optional tabular rows with a dropdown-bearing header per column (the table import, import-table.md §3): the first rows as text plus each column's chip id, current value and choices. The dialog renders it before the text panes. |
| `scanExtra()` | Text the reader kept out of the tree (RTF hidden text, deleted revisions, field codes, link targets) that the injection scan reads too; its hits are listed by what they are, with no node. |
| `report(plan, asked?)`, `importLabel(plan)`, `commit`, `readOnly` | For a source whose import is not a binder tree: Twee writes one dialogue container, Inklewriter one per knot-cluster, and each import uses one `dialogue.importInk` command. `asked` is what the dialog hands a source that read something beside the document (the plan, the settings it was made with, the writer's overrides and exclusions, the helpers). |

The sources built on this contract, every one reading its file in the `'self'` Worker host (`reader-host.ts`): the splitter source (`splitter-source.ts`) with the plain-text (#283), RTF and RTFD (#274), Word (#279), OpenDocument (#298), Markdown (#280), Obsidian (#281), TextBundle and TextPack (#282), HTML (#299), EPUB (#296), AO3 (#297) and NovelCrafter (#292) readers on it; the sources of their own, each committing one `binder.importTree`: Scrivener (`scrivener-source.ts`, #275–#278), Plottr (`plottr-source.ts`, #290), yWriter (`yw7-source.ts`, #291), novelWriter (`novelwriter-source.ts`, #294), Kanka (`kanka-source.ts`, #293), Scapple (`scapple-source.ts`, #295), screenplay scripts (`screenplay-source.ts`, #389), Highland (`highland-source.ts`, #284), the captions source (`captions-source.ts`, #287), which proposes **one AV script episode in a show folder** instead of chapters and scenes and carries the node kinds `binder.create` takes ([import-captions.md](import-captions.md) §5), and the table source (`table-source.ts`, #288), which proposes codex rows or timeline scenes from CSV/TSV or one Excel worksheet ([import-table.md](import-table.md), [import-xlsx.md](import-xlsx.md)); and the sources with a custom commit, the Twee source (`twee-source.ts`, #285), which writes one dialogue container through one `dialogue.importInk` command, and the Inklewriter source (`inklewriter-source.ts`, #286), which writes one container per knot-cluster through one `dialogue.importInk` command.

**Word review mode (#439).** The Word source's tracked-changes chip has a fourth choice, "Keep them as suggestions to review in place", which reads the file with `tracked: 'review'`; a source that cannot keep the changes beside the document it imports (OpenDocument) keeps its three choices. The reader returns the file twice ([import-docx.md](import-docx.md) §4). A source answers `reviewEntries(input)` with the pending review of each document the import made, and with what each document could not keep and why, and one sentence for each kind of reason: `docx-review.ts` splits the rejected document with the same rules, labels and pictures option as the accepted one, pairs each created document (`CommitPlan.written`) with the rejected plan's document that holds the rejected blocks the reader's alignment gives its own blocks and no block of another accepted document, writes both bodies the way the commit writes them and then with the picture paths the import stored them under, and derives an entry whenever the two bodies differ — the reader's change records, taken where their paragraph stands in either of the two, give a suggestion its author and date, and a pair that differs with none is still derived. A comment is placed on the passage it was written against, found inside the block the reader says it sits in; a comment whose block or passage the written body does not hold is left out and counted. A paragraph a change deleted, which only the rejected text holds, becomes a pending deletion there; a document whose blocks stand in no rejected block at all was inserted whole, and is derived against an empty rejected body; when a change to a heading or a paragraph mark splits the two plans differently, the document is imported with no entry and the reason is returned with it. The same derivation runs in the preview, before Import, so the report says how many suggestions and comments the import would keep and what it could not keep; the dialog asks again only after `binder.importTree` succeeded, hands over the bodies the project holds, and writes each entry with one `review.set` ([review.md](review.md)), so the import itself stays one undo step. A document with nothing pending, no rejected counterpart, a body the derivation cannot read, or an entry that comes back `null` is imported with no entry — never refused, and never given a guessed entry — and says which of those it was; a pair the review package would not read says why (`too-long` or `caps`). A refused `review.set` and every skipped review are reported in the completion sentence, and the imported documents stand.

## 3. Rules first, manual edits second

A chip change re-runs `plan`. The manual edits are kept apart from the rules, so the re-run can keep them: splits by block index
(`noSplit`, `sceneAt`, `chapterAt`, the shape of #266's `SplitOverrides`), and binder edits by node id (a new title, left out, a
sibling order). When the writer has made any, a rule change **asks first**: keep the edits with the new rule, discard them, or keep
the old rule. Import waits while it asks.

- **Text pane.** Each ✂ marker says why it splits ("Heading 1", "scene break "* * *"", "your split") and has `×`, which removes the
  split (a manual split is taken back; a rule's split is overridden, and the source writes the break into the scene as `***`).
  Between two blocks, hover or focus shows **+ split here** and **+ chapter here**. Clicking a block selects its node in the binder.
  An inline imported picture shows as its alt text, or as the word **Picture** when it has none; the pane never shows the internal
  `import:` ref, which stays only in the body the commit resolves.
- **Binder pane.** A `tree` with one row per node (`aria-level`, `aria-setsize`, `aria-posinset`), roving focus, and the keys:
  arrows move, Right and Left open and close a folder, F2 renames (Enter commits, Escape cancels, an input method's Enter is its
  own), Space leaves a node out (its checkbox does the same), Alt+Up and Alt+Down reorder among siblings, Ctrl+M (Cmd+M) merges a
  chapter or part with the next one. Selecting a row scrolls the text to it.
- **Virtualised.** The text pane renders only the blocks in view and a few either side, between two spacers whose heights are the
  blocks' measured heights (estimated until measured), found by binary search over prefix sums: a 200,000-word book keeps a few
  dozen blocks in the DOM.
- **Counts.** "Detected: 84,212 words · 24 chapters · 71 scenes · 3 images · 12 comments · 9 footnotes · 4 codex rows" is a live
  region, so a re-split is announced. Tab reaches every control.

## 4. Mapping, codex rows and the report

- **Fields.** Each source field becomes synopsis, keywords, status, label, POV, day, notes, or is ignored. A status or label value the project
  does not hold (by id or name) is listed with **Add it to the vocabulary**, **Use "…"** (a term the project holds), or **Ignore it**
  (the default). A field mapped to POV names a codex entry by its id, name or alias, whether the target project already holds the
  entry or this import adds it; a value that names none is listed in the losses report and left out. Because a scene holds one POV, only the first mapped value is kept;
  further values are listed there too. A field mapped to day must be a whole number inside the coherence day limits; an invalid value is
  listed there and left out rather than refusing the import, and further day values are listed the same way. When a source both
  attaches one of these declarations and exposes a field for it, the writer's explicit field mapping wins; an unattached source POV is
  validated and reported the same way.
  Participants, locations and plot threads are coherence scene metadata too; a source whose format carries them attaches them to
  the proposed document node, as the table timeline import does (import-table.md §3).
- **Codex rows.** Each row has its type and an answer: **Import**, **Skip**, **Rename** or **Import as page only**. A name that a
  codex entry or alias holds, or an earlier row of the same import, case-insensitively, starts as Skip and cannot be imported under
  that name; an import never merges into an entry (codex.md §7). An imported row cites the first imported document that holds its
  quote (its own node first); a row named nowhere in the text but with a page of its own cites that page; any other row is reported
  and not made.
- **Report.** The source's losses, each structured loss composed in the interface language (with the targets it names) and any older reader-only words kept as the fallback; the sanity flags, a fix as a button; the injection scan (`scanImport`, issue #54) over **every text the
  import writes**: each node's body, its notes and its synopsis, each codex row's name, description, aliases and page body, and the text the reader kept
  outside the tree (`scanExtra()`). A passage in the tree is named by the node it is in, with a link that selects that node; a codex
  passage is named by the entry it would land in (the name the writer chose, and the page's title when it differs), with no node. A row
  the writer skips is not scanned, since it is not imported; a row imported as a page only scans that page, not the entry name, description or aliases that stay out. Any lists the source adds come after. The text is imported as it is either way.

## 5. The commit: `binder.importTree`

The preview's in-memory `import.preview` phase is `loading`, `failed` (reading failed), `ready`, `committing`, `commit-failed`, or `closed`. A source with no loading step starts ready. Import enters `committing` synchronously, so repeated activation cannot start another write. A refused, thrown or rejected commit enters `commit-failed`, keeps the preview choices, and shows its error beside Import and Cancel; Import can be retried. Cancel and Escape close the preview during reading, ready, failed and commit-failed, but neither dismisses it while an irreversible commit is running. The dialog exposes `data-state` and announces the running import. Opening another preview replaces the current request and notifies the displaced request with `onClose(false)` once; this dismisses the preview, not a rollback of an in-flight write. A displaced request's completion still reports its success or failure on the workspace status line, but cannot change or close the newer preview. A custom source without a success sentence gets a file-naming completion notice when displaced. Phases and request ids are not persisted; the command and undo format are unchanged.

**Import** builds one command (`buildCommit`) and the target session dispatches it through `executeAsync`, its pictures staged as the shot
imports stage theirs. The **Into** choice also offers **a new project in this browser** and, where the host can choose a writable folder, **a new project in a folder**. A new project is created through the same `createProject` / `createFolderProject` path as the projects screen, with the preview's project-name field (defaulting to the file's metadata title or base name); the import is then committed into that project and the shell opens it, carrying the import’s completion notice into the opened workspace; when a newer preview has displaced the request, the project is still populated but the shell does not switch away from the newer preview. Its codex-collision choices are judged against the new empty project, not the project the dialog was opened from, while its vocabulary choices use the same built-in terms a project created through `createProject` starts with. Cancelling the folder picker writes nothing. When a refused or thrown commit leaves a newly created target unused, the dialog closes that target session before showing the failure, releasing its lease; the writer can retry the import or open the empty project from Projects. Project creation itself is not part of Undo; the imported content remains one undo step in the new project. A custom-commit source receives the target session, so dialogue-container imports keep the same current-or-new-project choice; their fixed container layout does not offer manuscript folders. A plan carrying `refusal` is not committable. Before Import is enabled, the dialog also counts the codex entries, Research pages and page text left after the row answers (including collision defaults); a batch over the shared entry, page or page-text cap is named, Import stays disabled and no partial batch is dispatched. Its params: `parentId` (the manuscript, or a folder of the manuscript: folders are appended, never merged),
`nodes` (the tree in reading order, each naming its parent folder by index; a top-level node goes under `parentId`, or under
research with `place: 'research'`; a document may carry the import scene metadata of import-table.md §4), `vocabulary` (the terms to add), `codex` (`codex.importBatch` entries, which may name an
imported document by index as `node`, other imported documents to attach as `alsoAttach`, and pending `import:` picture refs as `visualRefs`; a row may also carry outgoing relations to other rows or existing entries), and `pictures`. A codex row a writer explicitly chose may be `unattached` only when its source declares the row valid without a quotation (a Final Draft SmartType seed): it carries no document, page or citation, and the apply creates it with no attachments or sources rather than inventing one. A source may set `PreviewNode.place` to `research` on its **top-level** nodes to send its whole import to Research (a Bear `.bear2bk` backup); front and back matter also offer `manuscript` and `skip`.

- **A document's kind.** A document node may carry `kind` — `screenplay`, `av-script` or `comic-script`, the kinds `binder.create`
  takes for a document — and the apply makes that kind of document; absent, the document is prose. A folder takes no kind. The
  Highland import (screenplay.md §2.2) marks its scenes `screenplay` this way, so a script keeps its kind through the shared preview.
- **What the preview decides before the command.** A node left out is not sent, nor anything under it, nor a picture only its text
  used (the status line says so). A scene or front matter at the top of an import into the manuscript gets a folder of its own name,
  because a document goes inside a chapter. Keywords, synopsis and notes are fitted to the binder's limits. Every prose body, and every
  codex page body, is written through the editor's canonical Markdown load/save pair before the command is built, so the normalization
  a first editor save would otherwise make is part of the import's one undo step; a document with a script `kind` is not Markdown and is
  left byte for byte as its reader wrote it. Every body is then checked through the store's own save and parse (`keepsImportedBody`);
  one that would not come back unchanged — or whose canonicalization loses a construct the editor cannot represent — blocks Import and is named.
  A Research folder keeps its children under itself rather than flattening them to the Research root.
  A batch may be codex pages and entries alone; `nodes` may then be empty, and empty only means no documents, pages or entries at all. The completion count counts each codex page as the Research document it becomes.
  When the batch still carries scene metadata and no coherence file is open, the preview refuses before dispatch and says to reopen
  the project and import again; it does not drop the declarations silently or sacrifice the manuscript and codex content to the bus's
  batch refusal.
- **What the command checks** (whole batch, before anything is written; every failing node listed): the node shapes and limits, a
  parent that is an earlier folder, the chapter rule, the terms, the picture refs (`import:` tokens, each once) and staging ids, and
  the codex rows through `codex.importBatch`'s own validator against a projection in which a placeholder stands for each new
  document, after the import-only `alsoAttach` and pending-picture `visualRefs` fields are checked and held aside because the batch command itself takes only existing asset ids and one attachment. `binder.importTree` alone passes an internal option that validates the writer-confirmed `unattached` rows above; the public `codex.importBatch` command still refuses the shape. Scene metadata is checked there too: codex names become existing entry ids or pending ids of entries in the same batch,
payoff scenes become pending document ids, a thread may not be paid off by the scene that sets it up, and the coherence projection is
required whenever any node carries metadata. A node may carry `excludeFromCompile: true`, which the store writes onto the imported tree node and the binder displays; a source may also supply `#rrggbb` colours for vocabulary terms the writer chooses to add, by kind and source value. Before validation, a source's stable `pending-node:<preview id>` payoff ref is rewritten to the flattened node index after exclusions and reordering; an excluded payoff scene drops that thread. A scene reference that names a codex row the writer renamed uses the new name before validation. The store's apply checks every body's round trip again before its first write.
- **What the apply does.** The pictures first (the only await): through the picture pipeline (dedup by hash, the GPS strip), each
  `](import:…` target becoming the picture's `../assets/` path (pictures.md D5), a codex citation in that body moved with it. Then,
  synchronously: the terms, the folders and documents, the codex pages and entries (`origin: 'import'`, their pending picture refs resolved to the stored asset ids, their `alsoAttach` documents added to the citation attachment, and their relations resolved after the new entries exist; a source-supplied target-row identity is resolved after the writer's skip, rename and page-only answers, with impossible relations omitted and reported), scene metadata in the
coherence file, location-entry attachments the metadata names, and any source-declared manuscript word goals.
- **One undo.** One compensation takes back the scene metadata and entry attachments it added, the goals, the codex entries, the pages, the nodes (last first), the terms and the picture records
  (the files stay, as every picture undo leaves them). Undo returns the manifest to its bytes and every body to what it was.
- **Who may run it.** The writer: `agentRisk: 'never'`. An agent imports one document at a time through `doc.import`. The command is
  registered only with the asset port (its apply awaits), as `asset.importBatch` is: a host without the port (Node, the MCP server)
  leaves it descriptor-only.
- The `imported` mark (decisions.md, issue #54) is set here when that mark is built.

## 6. Loading

The dialog, its model and its styles are a lazy chunk, loaded the first time an import opens a preview (`ImportPreviewHost`, mounted
in the workspace, through `openImportPreview`). The first load carries only the host and the request store. A reader's own code is
its own lazy chunk (#268). The `binder.importTree` apply is fetched on the first import
commit, so the first load carries no part of the batch writer.

The plain-text, RTF, Fountain and Final Draft readers run in a `'self'` module Worker (`reader-host.ts` owns it, `reader.worker.ts` is its entry,
`reader-session.ts` is the DOM-free dispatch), so a large file never blocks typing or scrolling while it parses (#390). A Fountain or Final Draft file is parsed there once; its fixed screenplay structure needs no rule chips, and the shared preview commits it through `binder.importTree` like the other readers (#389). The Worker is
made from a same-origin URL (`reader-worker-url.ts`, `type: 'module'`), never a `blob:` URL: the CSP is
`worker-src 'self'`. Production emits its URL from the app's build graph so shared modules are shipped once. The host still starts
the Worker only on demand, and the Worker imports readers without the DOM-based module preloader. The input bytes are sent once
on `open` and cached in the Worker; a reader chip or option change re-reads that
copy through `prepare`, and a read's picture bytes are transferred back so an image-heavy RTF costs the main thread no copy. A buffer
shared by several attachments (the same picture placed twice in an `.rtfd` package) is transferred once, so the reply never lists a
duplicate transferable and the cloned views keep sharing it. Every
request has a hard timeout (a hung reader is terminated) and the dialog's Cancel terminates it too; the splitter stays on the main
thread, where it re-runs on every rule chip. **A terminated Worker holds no input**, so the host keeps the last `open` and sends it
again before the next read: after a timeout, a cancel, a Worker failure or a disposal, the writer's next option change reads the file
again instead of failing with "the import reader was not opened" (#597 F4). Reads that arrive together share one re-open, so the bytes
are not sent twice, and a re-open that fails leaves the next read free to try again. A `prepare` call that rejects or times out —
a Worker failure on a reader-chip or option re-read — does not strand the dialog on Reading…: the dialog names the failure in an
alert with a **Try again** that runs the read once more, and until it succeeds the preview keeps the last prepared settings' plan
rather than an empty document (#600). The `.rtfd` package picker (`ManuscriptImport.tsx`) reads the picked folder's bytes on the
main thread (I/O) and unpacks and parses the package in the same Worker through the archive reader (import-rtf.md §4).
