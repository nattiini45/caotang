---
section: Interface localisation
---

- The picker's completion figures and the in-app help-link table are derived from the committed `.po` catalogues and the guides at dev, build and test time through the `virtual:caotang/i18n-stats` and `virtual:caotang/guide-status` modules (`tools/vite-plugin-derived-i18n.mjs`), not committed as `locales/stats.json` and `guide-status.json`; a failed derivation fails the build or test rather than serving empty or stale numbers. Why: both files changed on nearly every catalogue or guide edit, so open pull requests conflicted on generated lines. `--write-stats` and `--write-status` are removed. [delegated 2026-12-26]
