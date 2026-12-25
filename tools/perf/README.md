# Performance fixture generator

`tools/perf/make-fixture.ts` writes a real Caotang project folder, deterministic from a seed, for the
performance harness (#396), the import tests and manual QA (#395). The generated project is data: commit
the generator, never the output.

## What it writes

One project folder (project-format.md §1–§3: `caotang.json`, flat `docs/`, `codex/`) with

| Part | Value |
|---|---|
| Prose manuscript | 300,000 words over 3 parts / 60 chapters / 300 scenes (5 scenes per chapter), 3 parts × 20 chapters |
| Script mix | 70% Latin (210,000 words / 210 scenes), 20% Chinese (60,000 / 60), 5% Arabic/Hebrew (15,000 / 15), 5% emoji/markup (15,000 / 15) |
| Largest scene | 12,000 words (Scene 151, part of the Latin share) |
| Codex | 400 entries (built-in types, some Chinese/Arabic/Hebrew names, attachments and aliases), each also written as `codex/<id>.md` |
| Screenplay | 110-page Fountain document (`kind: 'screenplay'`, `docs/<id>.fountain`), one scene heading per page |
| Dialogue | one branching Ink container (`type: 'dialogue'`, `kind: 'branching'`, `docs/<id>.ink`) that compiles |

The four script classes are the four shares of both words and scenes. Chinese scenes use one Han character per
whitespace token with punctuation attached, so the store's words rule (`countBody`, rule version 2) counts each
token as exactly one word on any host; RTL scenes alternate Arabic and Hebrew sentences; emoji/markup scenes carry
Markdown emphasis, code spans, blockquotes, list items and emoji. The screenplay and the Ink container are
separate documents under `manuscript/` and are not part of the 300,000 prose words.

## Run it

```sh
# Node 24: run the TypeScript directly
node tools/perf/make-fixture.ts --out .local/perf-fixture-395 --seed 395

# Node 22.19 and later 22.x: type stripping is behind the flag
node --experimental-strip-types tools/perf/make-fixture.ts --out .local/perf-fixture-395 --seed 395
```

`--out` is required; nothing is written into the repository by default. Write under `.local/` (ignored by
git) or an OS temp folder, and never commit the folder. `--seed` takes a string or number and defaults to
`395`. `--force` replaces an existing non-empty folder; without it the tool refuses to write into one.
The CLI prints the fixture's summary as JSON (ids, totals, the screenplay and Ink node ids, the largest scene).

The same seed writes the same bytes, folders included; a different seed changes the ids, scene order, word
sizes and text. The folder opens in the app's own store with no load notices, orphans or encoding issues, and
its manifest carries truthful `derived.wordCounts` at rule version 2 for every document.

## Using it

- **Performance harness (#396):** run the CLI into a temp folder (or import `generateFixture(seed)` /
  `writeFixture(outDir, seed)` from `tools/perf/make-fixture.ts`) and point the harness at the folder or at
  `generateFixture(seed).files` (POSIX path → text). Use the JSON summary to locate the 12,000-word scene,
  the 110-page screenplay and the Ink container.
- **Import tests:** call `writeFixture(tempDir, seed)` in a `beforeAll` or `beforeEach` and feed the folder
  to the importer under test (Scrivener, DOCX, bundle/zip, export compile, continuity scan); remove the temp
  folder in `afterAll`. `test/perf-fixture.test.ts` is the worked example.
- **Manual QA:** generate a folder under `.local/`, open it in Caotang with **Open folder** (Chromium-based
  browser or desktop shell), and exercise opening, search, continuity scan, compile/export and typing in the
  largest scene. `--seed` gives a fresh variant; `--force` replaces an old one.

The repository test `test/perf-fixture.test.ts` proves byte-for-byte determinism, the totals and mix against
the store's words rule, the 12,000-word largest scene, the 110-page pagination, the Ink compile, the 400 codex
entries and that the store opens the folder cleanly.
