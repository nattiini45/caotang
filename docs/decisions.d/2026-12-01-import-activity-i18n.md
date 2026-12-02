---
section: Imports
---

- `binder.importTree` stores a `MessageRef` beside its English activity digest, with one ICU message for each codex/picture combination, and the bus's activity scope preserves `summaryRef` into the row; rows written before a digest had a reference still render their stored English. Why: activity and Undo summaries are writer-facing interface text, while the stored row must remain understandable to MCP/CLI/SDK readers (#951). The first-load gzip ceiling rises from 1,126,000 to 1,127,000 because the compiled English catalogue's four plural import digests must precede first paint: measured 1,126,150 bytes against main's 1,125,848. [delegated 2026-12-01]
