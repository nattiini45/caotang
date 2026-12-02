---
section: Interface localisation
---

- A lazy chunk has its own message catalogue, loaded with the chunk: `apps/desktop/src/i18n/chunk-catalogues.json` names the chunk and the files only it loads, Lingui extracts those into `locales/<locale>/chunks/<name>.po` and keeps them out of the entry catalogue, and the chunk registers its catalogue with the runtime before its first render. It is one general mechanism for any lazy chunk; Settings is the first. A language switch loads every registered chunk's catalogue before it activates, and German stays complete in every catalogue (i18n.md §3.3). This replaces "lazy views share the global catalog". [owner 2026-12-02]
