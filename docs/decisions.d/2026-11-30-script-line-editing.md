---
section: Media track
---

- [delegated 2026-11-30] Ink and AV line-level editing replaces only the parser-identified words of one existing physical line: an Ink row replaces the speakable `from`…`to` span and an AV row replaces the words after the label and before the timing brackets and trailing `sl_`/`sc_` tag, each together with its separating whitespace so ordinary typing cannot swallow or duplicate a space; speakers, choice brackets, conditions, diverts, indentation, labels, timings and ids stay untouched. Headings, structure, insertion, deletion and reordering remain in the raw Source/Ink text. Why: one line can then be edited without reflowing a script or inventing a second line-id scheme, while branching and segment structure remain in the text formats whose syntax defines them (#365).
