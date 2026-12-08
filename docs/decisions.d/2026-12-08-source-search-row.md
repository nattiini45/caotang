---
section: Agent and tools
---

- `source.search` rides the existing retrieval Worker rather than a per-call index in the port: the spec's §7 table names the Worker and "the existing index, one more text source", and the pinned set of a turn is small but re-searched often, so the worker caches units keyed by the projection's sha256 and a re-extraction re-indexes by that key rather than by time or invalidation messages. A scan pinned into a search is refused naming the re-extraction as the fix, matching the shelf's scan affordances; an index that cannot answer is an unavailable refusal, never a silently empty result, because "no hits" and "search is broken" must not read the same. [delegated 2026-12-08 — sources-and-evidence.md §4.2, §7]
