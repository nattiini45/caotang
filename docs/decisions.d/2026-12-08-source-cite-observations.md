---
section: Agent and tools
---

- `source.cite`'s observation table is rebuilt on a resume by deriving it from the replayed conversation rather than persisted in the run log: the log already carries every `source.read` and `source.search` result verbatim, so the same rows the live turn recorded are read back out of them and no log version bump or new event shape is needed. The table records spans only (`{sourceId, page, from, to}`) and the cite check re-reads the projection at cite time, because the projection is the stored text either way and keeping a copy per observation would only let the two disagree. `source.read`'s result gains a `spans` array so both the live recording and the derivation — and the model itself — can address a passage inside a multi-page answer. [delegated 2026-12-08 — sources-and-evidence.md §5.1]
