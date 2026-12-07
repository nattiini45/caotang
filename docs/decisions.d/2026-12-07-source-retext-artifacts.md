---
section: Project format and storage
---

- [delegated 2026-12-07] A re-extraction adds a new immutable projection artifact `sources/<id>.text.<projection hash>.json` and repoints the record's additive `text.artifact` field at it, instead of rewriting the old projection. Undo is a pure shelf-state restore and the folder-save collision rule stays as it is. A record without the field means `sources/<id>.text.json`, so a version-1 `sources.json` still opens unchanged. Projections the shelf or the undo history can no longer reach are kept files; their cleanup is follow-up #1098. Why: originals and projections are immutable (sources-and-evidence.md §2.2), so re-extraction cannot overwrite in place; decided on #833 as option 1, content-named re-extraction artifacts (#833).
