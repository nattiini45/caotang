---
section: Interface shells and skins
---

- The windowed desktop is the on-use `window-manager` chunk (59.7 kB raw, 18.7 kB gzip at #986, capped at 66 kB), loaded only while Modern's Windows switch is on in a window at least 960 px wide; its chords live in `app/window-keys.ts` so the app's first load carries none of them. The first load measured 1,126.9 kB gzip and its 1,127,000 ceiling does not move; all JS measured 9,481.5 kB, so its ceiling rises to 9,577,000 (the measurement plus about 1%). Modern's first load is already above the app's first-load ceiling, so the spec's "windowed first load" line is the Modern first load plus this chunk on demand, not a new ceiling (window-manager.md §11). [bundle-raise rule 2026-12-02]
