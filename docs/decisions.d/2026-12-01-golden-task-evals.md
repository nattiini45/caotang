---
section: Agent and tools
---

- Golden writing tasks may replay recorded real-model cassettes in CI; a request that differs from its recording fails. Why: prompt regressions are reviewed deliberately without keys or network in CI. [delegated 2026-12-01]
- Model benchmarks run locally with the developer's keys and are never a CI gate. Why: no keys in CI, no flaky gates. [delegated 2026-12-01]
