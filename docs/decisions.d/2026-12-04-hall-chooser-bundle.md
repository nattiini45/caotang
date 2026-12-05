---
section: Distribution and licensing
---

- All JS rises from 9,683,000 to 9,786,000 bytes for the hall chooser (halls.md §5.3), measured at 9,690,987 bytes on the merge with H-6 [delegated 2026-12-04]. The `hall-chooser-lazy` chunk (6,576 B raw) holds the chips, its own catalogue and the one `hall.apply` its create commits, and it gets a named `BUDGET.lazy` cap of 6,650 bytes. Optimisations tried first: the chooser and its apply are one chunk behind one lazy import, because two chunks cost 4.5 kB more and each needed the definition parser; the chooser reads a definition through `app/hall-model.ts`, the reader the shells' live order already uses, so the parser is in the shared `src` chunk once rather than twice; the stylesheet travels with the chunk, so the entry stylesheet does not move; and hall definitions are fetched assets, so no definition is in any chunk. The first-load ceiling does not move: 1,125,079 B gzip measured against 1,127,000, with main at 1,124,904.
