---
section: Product and principles
---

- [delegated 2026-12-25] The research record (#836) raises two bundle caps by their measured growth: `vendor-store` from 745,000 to 760,000 bytes raw (751.7 kB measured: the record's file reader, its two commands' descriptors and lazy validator, and the zip's root-file additions) and the lazy `SourceShelf` chunk from 14,000 to 22,000 bytes raw (21.7 kB measured: the Research record pane, its catalogue texts and the cited-answer component now shared by the agent and sources chunks). The first load stays under the 1,127,000 gzip ceiling (1,122.6 kB measured) and all JS under 11,845,000 (11,589.3 kB measured). Tried and rejected: the store applies and runtime writer already load on use behind dynamic imports, the record pane is the lazy view's own code, and the shared cited-answer strings belong in the entry catalogue so neither chunk renders a message its catalogue lacks. [sources-and-evidence.md §6.1]
