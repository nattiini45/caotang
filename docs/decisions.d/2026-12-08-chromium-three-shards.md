---
section: Distribution and licensing
---

- [delegated 2026-12-08] Chromium's CI suite runs in three duration-balanced shards rather than two (#1100). This supersedes only the two-shard Chromium scheduling rule: every spec is still assigned exactly once by `tools/ci/shard-plan.mjs`, the separate Modern gate, two workers, retries and the unchanged 45-minute job limit stay, and `tools/ci/chromium-shards.mjs` takes the same `--shard=<n>/3` fallback Firefox's and WebKit's tools do when no plan can be built. Why: the two-shard assignment was balanced, so what pushed shard 1/2 to 37–42 minutes of its 45-minute limit on main and past it on #1093 was the suite's total size, not imbalance — Chromium's measured worker time had grown to about 150 minutes, which no two-way split fits, and three legs bring the slowest recent run to about 25.
