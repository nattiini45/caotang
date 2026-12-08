---
section: Command bus and undo
---

- An annotation's anchor moves only through `source.reanchor`, never through `source.annotate`'s update op: re-pointing rewrites what the annotation means, so it is its own write-confirm command with one undo step, validated exactly as a create's anchor is. The id, note, tags and origin survive the move, and the picker re-points an existing citation annotation of the same quote instead of creating a second one. [2026-12-09, #835]
