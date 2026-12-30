# The pending review (#439)

Status: **built**. `packages/review` (`@caotang/review`): the pending review of a document — what a redline left, as offsets into
that document's stored body. Pure: no DOM, no clock, no I/O and no third-party dependency, so the store, the editor's host, the
exporter and Node all run the same code.

> Cross-refs: the manifest = [project-format.md](project-format.md) §2 · the command = [command-bus.md](command-bus.md) §9 ·
> the reader's two renderings = [import-docx.md](import-docx.md) §4 · the marks = [editor-engine.md](editor-engine.md) §15 ·
> the compile = [exporter.md](exporter.md) §3.

## 1. What a review is

A document's stored body is always the **all-accepted** text: what a reader who accepted every change would read. That is the
editor's save-path rule already ([editor-engine.md](editor-engine.md) §15): `ins`/`del` never reach stored Markdown, and a body
file stays the writer's own Markdown ([project-format.md](project-format.md) §3).

A **review entry** says what is still pending against that body:

- the words a redline **inserted** — they are in the body, and the entry says where they start;
- the words it **deleted** — they are not in the body, and the entry says where they would come back;
- the **comments** a reviewer left, with the passage each was anchored to.

Nothing is duplicated. An entry holds only the changed fragments, each at an offset into the body. A document with nothing
pending has **no entry at all**, and a project with no entries writes no key.

**Why offsets and not a second copy of the text.** A second copy of a scene in the manifest would drift the moment the writer
typed. An offset that no longer matches its fragment is re-anchored or dropped, never trusted (§5).

## 2. The entry

```ts
interface ReviewSuggestion {
  id: string;                    // s1, s2, … in document order; local to the entry
  kind: 'insert' | 'delete';
  at: number;                    // UTF-16 offset into the stored body
  text: string;                  // the Markdown fragment that was inserted or deleted
  author?: string;               // the source's author; absent when it named none
  date?: string;                 // ISO-8601 as the source wrote it; absent when it named none
}
interface ReviewComment {
  id: string;                    // c1, c2, … in document order
  at: number;                    // where the anchored passage starts in the stored body
  anchor: string;                // that passage, as it stands in the body; '' when the source anchored nothing
  text: string;
  author?: string;
  date?: string;
}
interface ReviewEntry {
  suggestions: readonly ReviewSuggestion[];
  comments: readonly ReviewComment[];
}
```

An `insert` covers `[at, at + text.length)` of the body. A `delete` marks the place its text would come back, so a
**replacement is a deletion and an insertion at one offset**. Ids are local to the entry: nothing outside the project refers to
one, and they are re-minted whenever the entry is derived again.

The caps are ceilings, not targets — a scene rarely carries a dozen suggestions:

| Cap | Value |
|---|---|
| `REVIEW_SUGGESTIONS_MAX` | 2 000 suggestions per document |
| `REVIEW_COMMENTS_MAX` | 500 comments per document |
| `REVIEW_TEXT_MAX` | 20 000 characters of a suggestion's or comment's text |
| `REVIEW_AUTHOR_MAX` | 200 characters of an author's name |
| `REVIEW_ANCHOR_MAX` | 2 000 characters of a comment's anchored passage |

## 3. Deriving an entry from two texts

A redline is two texts: what the reviewer read (every change rejected) and what accepting every change gives (the stored body).
`reviewEntryOf(accepted, rejected, changes?, comments?)` derives the entry from the pair, so the same function serves an import
(the reader's two renderings) and a review the writer has since resolved (the editor's two projections).

1. **The diff** (`diff.ts`) tokenises both texts — a word, a run of spaces or one punctuation character, so a fragment that
   carries Markdown syntax is compared as the characters it is — trims the common prefix and suffix, and runs a
   longest-common-subsequence table over the changed middle. Neighbouring regions of one kind are one change, so a reworded
   phrase is one suggestion and not a scatter of tokens. Past `TOKENS_MAX` (40 000 tokens on either side), or `CELLS_MAX` (268 435 456 cells, 1 GiB), the diff refuses
   (`null`) rather than allocating a table a scene should never need.
2. **Placement** is by where each region stands in the *accepted* text: an insertion covers its own range, a deletion marks the
   place its words would come back to.
3. **Authors and dates** come from `changes`, the source's own list in document order: a derived suggestion is paired with the
   first unused source change of the same kind whose text contains it or is contained by it. A suggestion the list does not name
   keeps none — a suggestion without an author is still a suggestion.
4. **Comments** are placed at the passage they were anchored to, each searched from the previous comment onwards; a comment
   whose anchor is gone keeps the cursor rather than being dropped.
5. `null` when the texts cannot be diffed or a suggestion's text would exceed `REVIEW_TEXT_MAX`; a comment's text, anchor and author are clamped to their caps instead. A caller that gets `null` stores no entry.

The two walks an import compares must differ in nothing but the words a tracked change touches; that is the reader's promise
([import-docx.md](import-docx.md) §4).

## 4. Reading a body with the review applied

- `rejectedText(body, entry)` — the body as a reader who rejected every pending change sees it: inserted words taken out,
  deleted words put back. `null` when an insertion no longer stands where the entry says it does, which is how a stale entry
  announces itself.
- `pendingText(body, entry)` and `pendingSpans(body, entry)` — the body as a reader who has settled nothing sees it, with the
  spans the exporter writes as tracked changes (§7).
- `orderedSuggestions(entry)` — the order the suggestions apply in: by offset, and at one offset a deletion before an
  insertion.

## 5. An entry that no longer matches its body

The writer may edit a scene without touching a suggestion, and a file may change underneath a review. Two calls answer that:

- `entryMatches(body, entry)` — whether every insertion still stands where the entry says.
- `reanchor(body, entry)` → `{ entry, dropped }` — an insertion whose text moved is looked for again (near where it was, then
  from the cursor), and one whose text is gone is dropped. A deletion has no text in the body to look for, so it keeps its
  offset. A suggestion that would land before one already placed is dropped with the count rather than kept where it cannot
  stand. Comments are looked for again near their offset. An entry with nothing left is `null`.

**Who re-anchors.** The app, when it opens a document that holds an entry, and the exporter, when it compiles one — each writes
or logs what it dropped. A plain edit does not rewrite the entry, so the manifest is never rewritten on every keystroke; the
safety net is this section, not a store-side repair.

## 6. Reading and writing an entry

- `readEntry(value)` — the strict reader: every field checked, an entry that cannot be read is `null` rather than a
  half-trusted review, unknown keys are dropped and text is clamped to the caps, as the manifest's other additive keys are.
- `writeEntry(entry)` — the fields it holds, in a fixed order, and nothing it does not.

The entry lives in the manifest's additive `review` key, `Record<docId, ReviewEntry>` ([project-format.md](project-format.md)
§2): no `formatVersion` bump, an unreadable entry dropped on load with a warning, an id that is not a document kept as written
and read by nobody, and a deleted document's entry removed with the node. It is written by `review.set`
([command-bus.md](command-bus.md) §9), which is the writer's alone: an agent's suggestions land in the editor's review layer and
are written here by the app, never by the agent.

## 7. Where a review is used

| Where | What it does |
|---|---|
| **Import** ([import-docx.md](import-docx.md) §4, [import-preview.md](import-preview.md)) | The reader's `review` mode reads the file twice — accepted and rejected — and the preview derives an entry per imported document and writes it after `binder.importTree`. |
| **Editor** ([editor-engine.md](editor-engine.md) §15) | Opening a document that holds an entry shows it as suggestion marks (`showReview`); after a resolution the app recomputes the entry from the editor's two projections (`getContent()`, `review.rejectedBody()`) and writes it with `review.set`. An agent edit does not resolve it: while its marks are on screen the editor replaces the text and answers `reason: 'review'` with `unsettled`, and the app keeps the entry and re-anchors it the next time the document is opened (§5). |
| **Export** ([exporter.md](exporter.md) §3) | A DOCX compile writes each document's pending suggestions as Word tracked changes and its comments as Word comments; every other format exports the accepted body, unchanged. |

## 8. What a review does not hold

- **No second copy of the text**, and no per-project review history: an entry is one document's pending state, and it is gone
  when the last suggestion is settled.
- **No pictures inside a tracked change.** A review holds words, and the two texts an entry is derived from must differ in
  nothing else, so the reader leaves such a picture out of both walks and says so as a loss.
- **No marks in the body.** `ins`/`del` never reach stored Markdown; a review is manifest state beside a plain body file.
- **No agent authorship.** `review.set` is user-only; the agent's own suggestions are the editor layer's, and the app persists
  whatever is pending on screen.

## 9. Tests

`packages/review/test/entry.test.ts`: the entry two texts describe (a pure insertion, a pure deletion, a replacement at one
offset, authors and dates paired, an unnamed change), the rejected and pending readings, ordering, re-anchoring (moved text,
gone text, out-of-order dropped), the caps, and the strict reader and canonical writer.
