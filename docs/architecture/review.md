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
  before?: string;               // the body text immediately before `at`, up to 80 characters; absent in an entry written before contexts were kept
  after?: string;                // the body text immediately after the suggestion's place: after `at + text.length` for an insertion, after `at` for a deletion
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
one; a derivation mints them in document order, and a suggestion that survives a re-derivation keeps the id its source gave it,
so a change keeps its identity across a resolution. The two context fields are what lets a deletion — which has no words in the
body to look for — be found again after an edit (§5); an entry written before they were kept has neither, and such a deletion
can only keep its offset.

The caps are ceilings, not targets — a scene rarely carries a dozen suggestions:

| Cap | Value |
|---|---|
| `REVIEW_SUGGESTIONS_MAX` | 2 000 suggestions per document |
| `REVIEW_COMMENTS_MAX` | 500 comments per document |
| `REVIEW_TEXT_MAX` | 20 000 characters of a suggestion's or comment's text |
| `REVIEW_AUTHOR_MAX` | 200 characters of an author's name |
| `REVIEW_ANCHOR_MAX` | 2 000 characters of a comment's anchored passage |
| `REVIEW_CONTEXT_MAX` | 80 characters of the body on each side of a suggestion's place |

## 3. Deriving an entry from two texts

A redline is two texts: what the reviewer read (every change rejected) and what accepting every change gives (the stored body).
`deriveReview(accepted, rejected, changes?, comments?, space?)` derives the entry from the pair, so the same function serves an import
(the reader's two renderings) and a review the writer has since resolved (the editor's two projections). `reviewEntryOf` answers
with the entry alone, for a caller that needs no report. A source may say more than the words: a change can carry the `id` it
had and the offset `at` it stood at, and a comment the offset `at` where its anchored passage starts in the accepted body.
`space` says where those offsets stand when that is not `accepted` itself: `{ body }` names the earlier body they were taken from,
and every offset is mapped into `accepted` before it is used — a region of the diff covers the half-open interval `[aFrom, aTo)` of
the earlier body, so the first character that still stands after a deletion keeps its place and an insertion, which covers no
character of the earlier body, claims no offset of it; an offset inside a deletion has no place in the accepted text, and the end of
the earlier body maps to the end of the accepted one; `{ unknown: true }` says the caller cannot name that body, and then no
offset of one text is compared with an offset of the other. An import passes neither, because its offsets stand in the accepted text.

1. **The diff** (`diff.ts`) tokenises both texts — a word, a run of spaces or one punctuation character, so a fragment that
   carries Markdown syntax is compared as the characters it is, and a token is a whole character, so an emoji is never cut into
   its two surrogate halves while every offset stays a UTF-16 offset — trims the common prefix and suffix, and runs a
   longest-common-subsequence table over the changed middle. Neighbouring regions of one kind are one change, so a reworded
   phrase is one suggestion and not a scatter of tokens. Tokenising stops at `TOKENS_MAX` (40 000 tokens on either side), and
   past `CELLS_MAX` (4 194 304 cells, 16 MiB — a changed middle of about 2 000 tokens a side) the diff refuses (`null`) rather
   than allocating a table that would stall the renderer the import runs on. What one side still holds when the other is used up
   stands where the changed middle ends, before the common suffix.
2. **Placement** is by where each region stands in the *accepted* text: an insertion covers its own range, a deletion marks the
   place its words would come back to.
3. **Authors and dates** come from `changes`, the source's own list in document order: a derived suggestion is paired with an
   unused source change of the same kind whose text contains it or is contained by it, and a change that is nothing but whitespace
   is compared as it stands so the reviewer's space keeps its reviewer. When several sources name the same words, only the offsets
   they carry can tell them apart, and only once `space` has brought each of them into the accepted text: the nearest is taken, and a
   tie, a source whose place in the accepted text cannot be told, or a caller that cannot name the body the sources stood in, leaves
   the suggestion without an author rather than crediting the wrong reviewer. An insertion source is read over the whole of its words in the body the sources stood in: the first of its characters that still stands in the accepted text places it, and only a source none of whose characters stands any more is no candidate for an insertion — that change was undone, and an insertion that still stands in the text is another reviewer's; an offset that cannot be told because the text around it changed leaves the attribution unset. A source whose words were replaced by other words is not undone: where the deletion that took its words out stands together with an insertion as a replacement, the words of it that survived place it — a prefix that began where the deleted words began stands where the inserted ones begin, and a suffix that ended where the deleted words ended stands at the end of the inserted ones — and a replacement that keeps none of its words, or one whose words stand inside the deleted text and can be placed either way, leaves its place unknown rather than gone, so it stays a candidate and a suggestion it cannot be told apart from another is left without an author. A replacement the source's span runs into is read before a character of that span which still stands further on — the space a mark carries behind its word — so a shortened insertion keeps the place of the words that survived instead of being put behind them. A source that names an id gives the derived
   suggestion that id. A suggestion the list does not name keeps none — a suggestion without an author is still a suggestion.
4. **Comments** are placed where the source says their anchored passage starts — the offset `space` mapped into the accepted text —
   so a comment on an unchanged body annotates the passage it was written against and not an earlier one that reads the same. When
   the body has moved and the passage no longer stands where the source said, the comment is placed only where the body holds that
   passage **exactly once**; a passage that reads the same in several places cannot be told apart, so the comment is **dropped and
   counted** — never placed at a guess. So is a comment whose anchored passage is gone from the body, and one that anchored nothing
   and was given no place.
5. `deriveReview` answers `{ entry, droppedComments, refused }`: `entry` is `null` when nothing is pending — the two texts are alike
   and no comment is left to place — `refused` is `'too-long'` when the pair cannot be diffed and `'caps'` when a cap would be
   exceeded, and `droppedComments` counts the comments that could not be placed. A comment's text, anchor and author are clamped
   to their caps instead, at a character boundary. A caller that gets a refusal stores no entry and says what it kept and what it
   dropped.

The two walks an import compares must differ in nothing but the words a tracked change touches; that is the reader's promise
([import-docx.md](import-docx.md) §4).

## 4. Reading a body with the review applied

- `rejectedText(body, entry)` — the body as a reader who rejected every pending change sees it: inserted words taken out,
  deleted words put back. `null` when an insertion no longer stands where the entry says it does, or when a suggestion's place
  falls between the two halves of a surrogate pair, which is how a stale entry announces itself.
- `pendingText(body, entry)` and `pendingSpans(body, entry)` — the body as a reader who has settled nothing sees it, with the
  spans the exporter writes as tracked changes (§7).
- `orderedSuggestions(entry)` — the order the suggestions apply in: by offset, and at one offset a deletion before an
  insertion.

## 5. An entry that no longer matches its body

The writer may edit a scene without touching a suggestion, and a file may change underneath a review. Two calls answer that:

- `entryMatches(body, entry)` — whether every insertion still stands over its own words, every deletion still stands between the
  text it was derived with, and every comment still stands over its anchored passage.
- `reanchor(body, entry)` → `{ entry, dropped, droppedComments }` — an insertion whose text moved is looked for again. The insertions that read the same are read as one group, once: every place their text stands in the body, which marks' words stand around each of them, and — read backwards from the last mark — how far each mark may stand while every mark after it keeps a place it can stand on: what a mark passes on to the marks before it is the last place it can stand on itself — the last place its bound leaves it where it has one, else the place its own words name, which it takes rather than be dropped and which replaces what the marks after it asked for, since it stands there whatever they need — and a mark that can stand nowhere passes nothing on, so it never costs the marks before it theirs. A mark that passes something on — a bound, or the place its own words name — costs the marks before it a place only while it can stand there itself: where, when it comes to be placed, the place its own words name lies behind the cursor or two of the places it may stand on are equally near — among the occurrences its own words name, among those that stand in its context, or among those left for it by distance — the mark stands nowhere, and the plan is read again without it — the marks before it are bounded by what the marks after it asked for again, so a mark that is dropped never costs an earlier mark the place it reserved. A named mark passes neither its bound nor the place its own words name on, while the occurrences only its own words name stay its own. A reading names every mark it could not place although the plan counted on it or could not tell apart, and every mark it dropped although that mark passes something on to the marks before it — a dropped mark costs them a place it will not use. The plan is read again along the chain the refusals of each reading name first, and breadth-first over the states that name one refusal more: a state is read at most once, the marks after a refusal are placed again before anything else is tried, since a refusal can hang on the cursor and an earlier refusal moves it, and the reading that drops fewest marks wins — among readings that drop as many, the one that named fewest refusals, so a recovery in one part of the body never masks a suggestion in another one that never needed to move. A state the chain read is expanded from what it offered, which costs no read, once the search over the states the first reading's refusals name is done: a refusal an evaluated state exposes is not skipped, and a reading that search found is never pushed out of the reads the plan may be given by the states the chain exposes. The plan is read again at most twice for every mark of the entry and 64 times more. What a deletion is looked for in — the places its whole context stands in, and the last two places each of its sides stands in, which is all that tells whether one value stands from a place on — is read once for every context the entry kept around its deletions, not for every mark and every reading of the plan. The places a text stands in, which marks' words stand around each of them and the places each mark's own words name do not depend on which marks the plan counts on, and are read once for the whole re-anchoring; only the bounds are read again, and the places a mark may stand on between the cursor and its bound are read by search rather than by walking the occurrences of the text. An occurrence that only one mark's words name is that mark's own, and no other mark may take it, whichever side of that mark it stands. An entry that kept the words around it is placed where those words stand and no later mark's words name as well (the nearest such occurrence when there are several), before anything is reserved for the later marks, so a mark is never moved onto another reviewer's copy nor dropped because a later mark has nowhere to go; an occurrence several marks name is not any mark's own. Any other mark is placed among the occurrences that leave the marks after it theirs — never one that ends behind an occurrence only a later mark names, and never one that leaves a later mark no place that does not overlap it (occurrences can overlap, `aa` stands four times in `aaaaa`, and only the ones that do not can hold marks side by side); where neither is left the suggestion is dropped and counted, and the later marks keep the places they need. A mark that kept no words around its suggestion — an entry written before contexts were kept — names no occurrence at all, contests none, and is looked for by its own text: an exact match at or after the cursor, then near where it was (from `max(cursor, at − 400)`), then from the cursor on, among the occurrences that are left; an insertion of nothing keeps its own place when that still fits, else the first place near where it was, then from the cursor on. An ambiguous tie is refused rather than guessed, and one whose text is gone
  is dropped. A deletion has no words in the body to look for, so it is placed by the text that stood around it: the whole context
  when the entry kept **both** sides and that text stands in the body (the nearest occurrence when there are several), one side
  alone when that side stands exactly once **and the deleted words do not already stand beside that place** — a place read from one
  side alone is a guess, and where the words it would put back already stand there, rejecting the mark would put them in the text
  twice — and dropped when neither does: an ambiguous placement is refused rather than guessed, and an entry written without
  context can only keep its offset. A side the entry kept as nothing is the edge of the body the suggestion stood in: where its own place still fits, that edge still holds and the other side still stands beside it, the deletion is kept where it is, whatever else in the body reads the same — the guards are for a place that must be looked for again, not for one that never left. Comments keep an exact match, are placed where the body holds their passage exactly once when the body moved, and are
  dropped when their passage is gone or reads the same in several places. A suggestion that would land before one already placed is dropped with the count
  rather than kept where it cannot stand. An entry with nothing left is `null`.

**Who re-anchors.** The app, when it opens a document that holds an entry, and the exporter, when it compiles one — each writes
or logs what it dropped: the app reports the suggestions and the comments it could not place in the body, and the exporter writes
them into the compile log. A plain edit does not rewrite the entry, so the manifest is never rewritten on every keystroke; the
safety net is this section, not a store-side repair.

The app also re-derives the entry while the marks are on screen — after a resolution, and after an undo or redo that brought its
marks back or took them away — and writes it only when the store's own report says the body write did not fail and that the
store holds the accepted text of the pair it derived from. A resolution derives from the entry the manifest held before it; a
history transaction derives from the entry the document opened with and the body that entry's offsets stand in, so a suggestion
that comes back after more than one undo still finds the reviewer who made it. A failed or conflicting write, a store that holds another body and a
refused `review.set` each leave that resolution to be asked for again — from the projections the editor holds then, so typing since
the resolution is part of the pair the entry is derived from and the choice is not lost. An entry is never written against a body the
store does not hold.

## 6. Reading and writing an entry

- `readEntry(value)` — the strict reader: every field checked, an entry that cannot be read is `null` rather than a
  half-trusted review, unknown keys are dropped, text is clamped to the caps at a character boundary, and a fragment with a lone
  surrogate — which no run of text could carry — is not read, as the manifest's other additive keys are.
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
| **Editor** ([editor-engine.md](editor-engine.md) §15) | Opening a document that holds an entry shows it as suggestion marks (`showReview`); after a resolution the app recomputes the entry from the editor's two projections (`getContent()`, `review.rejectedBody()`) and writes it with `review.set`. The pair is captured at the gesture and its body write starts there, so a resolution made just before the writer leaves the document is still committed; the entry is written only when the store's report says the write did not fail and that the store holds the accepted text of that pair, and only for the newest resolution — one made while a write is in flight is not recorded until its own body is stored. A resolution the store does not confirm is kept and asked for again when the document's save is clean, from the projections the editor holds then. Undo and redo of a resolution bring its marks back or take them away, and the entry follows them, keeping the author and date of the entry the document opened with, however many resolutions were made and undone in between. A resolution is answered only for the stored review whose marks were on screen when it was made: marks of an agent's edit, and text replaced under the marks by a rebase or a restore, are none. An agent edit does not resolve it: while its marks are on screen the editor replaces the text and answers `reason: 'review'` with `unsettled`, and the app keeps the entry and re-anchors it the next time the document is opened (§5). |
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
`packages/review/test/anchoring.test.ts`: a deletion that follows the text around it and is refused when its place cannot be
told, a deletion whose words already stand in the body and is dropped rather than marked a second time — including one whose
context names a single side — a repeated insertion that keeps its later match, a repeated insertion placed where the words the
entry kept around it stand and refused on an ambiguous tie, two identical insertions whose context stands nowhere and each of which keeps an occurrence, three identical insertions of which only two occurrences stand, where the later two keep them and the first is dropped and counted, three identical insertions whose occurrences overlap, where the later two keep the places that do not overlap and the first is dropped and counted, two identical insertions of which only the first one's copy stands in its own context, where the first keeps its mark and the second is dropped and counted, two identical insertions of which the first one's words stand nowhere and the second one's words name one occurrence, where the first takes the place before it and the second keeps its own, a mark whose every place is a later mark's own, which is dropped and counted rather than taking it, a mark whose place no later mark needs, which is kept although a later mark of the same group has no place of its own, every mark of a group kept although a middle mark's own words stand on both sides of the last one's place, a first mark kept at its own offset although a later mark of the group has no place of its own, an earlier mark's own place left to it although a later mark's words stand nowhere, three identical insertions of which the last one's words name one occurrence, where the first two take the places before it and the last keeps its own, a thousand identical marks over a thousand places, which are read once rather than mark by mark, a mark whose own words surround it though a later identical mark kept no words around its copy, where the first keeps its mark and the contextless one is dropped and counted, a middle mark whose own place cannot be told, where the plan is read again and the place a later mark reserved is kept, a later mark kept on its own place although the mark the plan counted on can no longer stand there, an earlier insertion kept although a tied mark with a bound of its own is dropped, a thousand marks whose own places lie behind the cursor, which are read once although every mark of them is named in turn, a review a tied mark would have cleared, where the plan is read again and one mark keeps a place, a mark the plan read again can stand on, which is not named together with an earlier refusal, a mark in another part of the body that a dropped mark would have cost its place, five hundred tied marks over four thousand places, which are read by search although the cursor never moves, a state the chain already read, which is expanded so that a refusal it exposes is not skipped, two readings that drop as many marks, of which the one that named fewer refusals wins, six hundred tied marks beside six hundred deletions, which are read without looking for a deletion's context again for every reading, eight hundred deletions whose entry kept the same words around them, which share what they are looked for in, a deletion kept at the edge of the body where its own place, edge and context still stand, a trailing deletion that stays before the common suffix, an emoji that
is never cut into surrogate halves, a surviving suggestion credited to the reviewer who made it, a comment placed where the source
put it, a comment whose passage no longer stands where the entry says and is dropped when the body holds it in several places, and
the diff budget.
`packages/review/test/derivation.test.ts`: what a derivation reports beside its entry — the comments it dropped, and why it
refused — a source list whose offsets stand in an earlier body, which keeps each suggestion with its own reviewer, a source whose words were all taken out of that body, which is not credited with an insertion that still stands, a partly retained insertion, which keeps its own reviewer though its first word is gone, a source whose words were shortened by a replacement, which keeps its own reviewer and id, a source whose words were replaced by other words, which stays a candidate without a place so that a suggestion it cannot be told apart from another is left without an author, a source whose mark carries its trailing space, which keeps the place of the words that survived the replacement, and a source
offset that stands at the edge of a change, which keeps a comment on the first character that still stands and maps the end of the
earlier body to the end of the accepted one.
