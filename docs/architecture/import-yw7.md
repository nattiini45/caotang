# The yWriter import (#291)

The writer opens a `.yw7` file — a yWriter 7 project kept as a single XML file (UTF-8 or UTF-16; the mobile app writes
UTF-16) — from **Import yWriter…** in the manuscript menu. The whole import is the shared preview of
[import-preview.md](import-preview.md): nothing is written until Import, which commits one `binder.importTree` with one
undo. The reader runs in the preview's Worker and was written from the file format alone — the upstream application is
GPL — with the shared XML and text readers doing the decode and the tag walking (`@caotang/import-read`).

§1 What it reads. The `YWRITER7` element's `CHAPTERS`, `SCENES`, `CHARACTERS`, `LOCATIONS`, `ITEMS`, `PROJECT` and
`PROJECTNOTES` sections, in document order. A chapter lists its scenes by `Scenes/ScID` into `SCENES`; a scene a
chapter never lists lands in an "Unsorted" chapter at the end. A `CHAPTER` with `SectionStart` opens a part; its own
title is the part's title, and the scenes it lists stay under a chapter of that title.

§2 Chapters and scenes. A chapter or scene's `Title` is its name and its `Desc` its synopsis. A title longer than the shared binder limit is shortened to 200 characters and the loss is reported, because the read-only preview cannot offer a repair edit. A scene's `SceneContent`
is its body: `[i]`/`[b]` and `[h1]`–`[h3]` become Markdown emphasis and headings, while literal prose is escaped so it cannot become Markdown by accident. A synopsis is plain text, so formatting marks there keep only their words. Underlining is dropped and unknown
paired markup is dropped while its words are kept; both are counted in the losses. Semicolon-separated `Tags` become
keywords, `Goal`, `Conflict`, `Outcome` and `Notes` the scene's notes, and a `Status` of 1-5 a status through the
preview's field mapping (Outline, Draft, 1st Edit, 2nd Edit, Done). An `Unused` scene
stays in the manuscript with an `unused`, `notes` or `to-do` keyword matching its yWriter scene type; Caotang has no compile exclusion, so this approximation is named in
the losses and the writer may delete the scene after the import.

A chapter is notes when `ChapterType` is 1 or, without it, legacy `Type` is 1; to-do when `ChapterType` is 2; unused
when its `Unused` element is present. Notes, to-do and unused chapters become Research documents with their scenes'
text and notes inside them, and `PROJECTNOTES` notes become Research documents.

§3 Declarations and dates. A scene's `Characters` and `Items` resolve to codex entry names and are declared
`expectedPresent`; its `Locations` resolve separately as scene-location attachments (the ids restart per list). The
first character is the scene's `pov`. Without `SpecificDateTime`, `Day` is the scene's `dayOffset`; `Hour` and `Minute`
are kept in the notes and named in the losses. With `SpecificDateTime`, or with legacy `Date`/`Time` fields when no
`SpecificDateTime` element exists, the calendar date becomes an epoch day and the preview offers a **Day zero** chip:
the earliest dated scene by default, or any dated scene the writer chooses. When more than thirty dated scenes exist, a second **Dated scenes** choice pages them in source order thirty at a time, so the day-zero choice stays small and every dated scene remains reachable. `dayOffset` is the difference from that
day zero and may be negative. A time of day is kept in the notes and named in the losses. `LastsDays` is
`durationDays`; `LastsHours` and `LastsMinutes` are kept in the notes and named in the losses.

§4 Codex. `CHARACTERS`, `LOCATIONS` and `ITEMS` become codex rows — character, location, object — `AKA` their aliases
(one yWriter alternate name each), and `Desc`, `Bio`, `Goals`, `Notes` and `FullName` sections on each entry's own page, which is always
created (`preferPage`). A project with rows but no chapters, scenes or Research documents opens with an empty preview tree and commits those rows' pages through the shared codex/page-only `binder.importTree` batch (import-preview.md §5). A named `ImageFile` is reported; the picture is not in the file.

§5 Project fields. `PROJECT`'s title and author are exposed through the preview source's metadata hook and kept with
the word target and its deadline on a Research document named "yWriter project". They do not overwrite the open
project's own metadata, and the word target does not become a writing goal.

§6 Losses and refusals. The preview's loss list names the dropped underline and unknown markup, the calendar dates,
clock times and sub-day lengths that the timeline cannot represent, the pictures that are named but absent, every
chapter the import moved to Research, every notes, to-do or unused scene whose compile behaviour is approximated by a keyword, a scene too long for one scene's limit, over-long chapter and scene titles shortened to the binder limit, and every synopsis, scene note or codex field too long to keep whole. A
file that is not a `YWRITER7`/`YW7` document, an XML file that does not parse, and one over the text cap are refused
before the preview opens; a file with no chapters, scenes or entries reads as empty.
