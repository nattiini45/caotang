# Performance fixture generator

`tools/perf/make-fixture.ts` writes a real Caotang project folder, deterministic from a seed, for the
performance harness (#396), the import tests and manual QA (#395). The generated project is data: commit
the generator, never the output.

## What it writes

One project folder (project-format.md §1–§3: `caotang.json`, flat `docs/`, `codex/`, plus the generator's
own `.caotang-perf-fixture.json` marker) with

| Part | Value |
|---|---|
| Prose manuscript | 300,000 words over 3 parts / 60 chapters / 300 scenes (5 scenes per chapter), 3 parts × 20 chapters |
| Script mix | 70% Latin (210,000 words / 210 scenes), 20% Chinese (60,000 / 60), 5% Arabic/Hebrew (15,000 / 15), 5% emoji/markup (15,000 / 15) |
| Largest scene | 12,000 words (Scene 151, part of the Latin share) |
| Codex | 400 entries (built-in types, some Chinese/Arabic/Hebrew names, attachments and aliases), each also written as `codex/<id>.md` |
| Screenplay | 110-page Fountain document (`kind: 'screenplay'`, `docs/<id>.fountain`), one scene heading per page |
| Dialogue | one branching Ink container (`type: 'dialogue'`, `kind: 'branching'`, `docs/<id>.ink`) that compiles |

The four script classes are the four shares of both words and scenes. Chinese scenes are ordinary unspaced
prose; their word counts use the same `Intl.Segmenter` rule as the store's `countBody` (rule version 2).
RTL scenes alternate Arabic and Hebrew sentences. Emoji/markup scenes carry Markdown emphasis, code spans,
blockquotes, list items and emoji; Latin and RTL sentences vary in length. Every scene mentions 2–4 of its
attached codex entries, mixing names and aliases with at least two in the same paragraph, and every entry is
mentioned at least once; codex `attachments` match those mentions. The screenplay and the Ink container are
separate documents under `manuscript/` and are not part of the 300,000 prose words.

## Run it

```sh
# Node 22.19 and Node 24: type stripping is on by default from Node 22.18
node tools/perf/make-fixture.ts --out .local/perf-fixture-395 --seed 395
```

`--out` is required; nothing is written into the repository by default. Write under `.local/` (ignored by
git) or an OS temp folder, and never commit the folder. `--seed` takes a string or number and defaults to
`395`. The generator writes `.caotang-perf-fixture.json` in the folder it creates: `--force` replaces an
existing non-empty folder only when that marker is a regular file with valid contents (a folder this tool
wrote) and refuses any other non-empty folder, including one whose marker is a symbolic link, without deleting
anything; without `--force` it refuses every non-empty folder. A destination that is itself a symbolic link is
refused; point `--out` at the folder instead. `--force` moves the old folder aside to a visible sibling backup
(`<out>.old`, or `<out>.old-2` and up when that name is taken), publishes the new fixture and keeps the backup;
the CLI prints its path so it can be removed by hand. A replacement is staged beside the folder first, so an
interrupted write leaves the previous fixture intact, and a failed publication leaves the staged files and
the previous fixture where they are and reports both paths and the reason. Option values must be separate
tokens (use `--out=value` or `--seed=value` when a value starts with `--` or is `-h`).
The CLI prints the fixture's summary as JSON (ids, totals, the screenplay and Ink node ids, the largest scene).

The same seed writes the same bytes, folders included; a different seed changes the ids, scene order, word
sizes and text. The folder opens in the app's own store with no load notices, orphans or encoding issues
(the marker is an unknown root file, which loaders ignore), and its manifest carries truthful
`derived.wordCounts` at rule version 2 for every document.

## Using it

- **Performance harness (#396):** run the CLI into a temp folder (or import `generateFixture(seed)` /
  `writeFixture(outDir, seed)` from `tools/perf/make-fixture.ts`) and point the harness at the folder or at
  `generateFixture(seed).files` (POSIX path → text). Use the JSON summary to locate the 12,000-word scene,
  the 110-page screenplay and the Ink container.
- **Import tests:** call `writeFixture(tempDir, seed)` in a `beforeAll` or `beforeEach` and feed the folder
  to the folder-based consumers: the store load, zip/bundle round-trip, export compile, continuity scan and
  mention/context assembly. The Scrivener and DOCX importers take those formats, not a Caotang folder, so
  use the generated prose as corpus to produce a Scrivener or DOCX input (or as the expected content on the
  export side), not the project folder itself. Remove the temp folder in `afterAll`.
  `test/perf-fixture.test.ts` is the worked example.
- **Manual QA:** generate a folder under `.local/`, open it in Caotang with **Open folder** (Chromium-based
  browser or desktop shell), and exercise opening, search, mentions, continuity scan, compile/export and
  typing in the largest scene. `--seed` gives a fresh variant; `--force` replaces an old fixture of this
  generator (it refuses a folder the generator did not write).

The repository test `test/perf-fixture.test.ts` proves byte-for-byte determinism, the totals and mix against
the store's words rule, the 12,000-word largest scene, the 110-page pagination, the Ink compile, the 400 codex
entries and that every scene mentions names and aliases (two in one paragraph), unspaced Chinese, the
`--force` marker guard, and that the store opens the folder cleanly.
