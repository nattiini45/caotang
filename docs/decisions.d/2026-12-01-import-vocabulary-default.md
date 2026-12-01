---
section: Imports
---

- [delegated 2026-12-01] An unknown mapped status or label starts as **Ignore it** in the shared import preview (#927). Why: imported files are untrusted and vocabulary is project-wide writer-facing state, so an import never adds a term without the writer choosing **Add it to the vocabulary** or **Use "…"**; the conservative loss is visible beside the mapping control and can be changed before Import.
