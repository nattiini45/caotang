---
section: Interface shells and skins
---

- All JS rises from 9,577,000 to 9,683,000 bytes for tabbed document windows (#988): the measurement was 9,586.9 kB. The tab strip loads as its own on-use chunk (11.4 kB raw), the window-manager chunk fell to 34.2 kB raw, and nothing new reaches the first load (1,113.1 kB gzip, under its 1,127,000 ceiling, which does not move). The ceiling is the measurement plus about 1%. [bundle-raise rule 2026-12-03]
