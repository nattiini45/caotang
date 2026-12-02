---
section: Interface shells and skins
---

- The on-use `window-manager` chunk's cap rises from 66 kB to 67.4 kB: with the saved layout (#987) and its own English message catalogue (i18n.md §3.3), which moved the desktop's strings out of the first load, it measures 66.7 kB raw. Nothing left to trim without cutting the feature; the cap is the measurement plus about 1%. The first load stays under its 1,127,000 ceiling. [bundle-raise rule 2026-12-02]
