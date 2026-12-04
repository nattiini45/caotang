---
section: Distribution and licensing
---

- All JS rises from 9,683,000 to 9,786,000 bytes for the hall chooser (halls.md §5.3), measured at 9,689,100 bytes on the merge with the `hall.apply` apply [delegated 2026-12-04]. The `hall-chooser-lazy` chunk (15.8 kB raw) holds the chips, its own catalogue, the one `hall.apply` its create commits and the definition parser it shares with the shells' live order; it gets a named `BUDGET.lazy` cap of 15,950 bytes. Optimisations tried first: the chooser and its apply are one chunk behind one lazy import (two chunks cost 4.5 kB more and still needed the parser), the parser is imported statically there rather than dynamically (which took a 9.4 kB shared `src` chunk out of the build), the stylesheet travels with the chunk so the entry stylesheet does not move, and hall definitions are fetched assets so no definition is in a chunk. The first-load ceiling does not move: 1,124.6 kB gzip measured against 1,127,000.
