---
section: Distribution and licensing
---

- [delegated 2026-12-21] WebKit's CI suite runs in four duration-balanced shards rather than three, like Firefox's. This supersedes only the three-shard WebKit scheduling rule: every spec is still assigned exactly once by `tools/ci/shard-plan.mjs`, and the separate Modern gate, two workers, test deadlines, retries, the unchanged 40-minute job limit and the `--shard=<n>/4` fallback stay. `tools/ci/webkit-durations.json` is re-measured as the median of three recent runs. Why: the suite had outgrown three legs, which took up to 40 minutes and were cancelled at the limit, and 65 of its specs had no measurement, so the assignment weighed them all as a median spec.
