---
section: Product and principles
---

- [delegated 2026-12-26] The performance harness's budgets are the desktop epic's (#16): typing p95 ≤ 16 ms, p99 ≤ 33 ms and no task over 50 ms; cold start to interactive p50 ≤ 1.5 s and p95 ≤ 2.0 s; memory ≤ 450 MB after 10 minutes and under 5 % growth over 30 minutes. They live in `perf/baseline.json` (#396). Why: the issue names those gates; changing one is a decisions change and the pull request must say why.
- [delegated 2026-12-26] A pull request runs the web and desktop scenarios twice in one Linux job — against `main`'s build and its own — and fails on a regression over 10 % against main or a value over 1.5× its budget's absolute ceiling when main is inside that ceiling; when main is already over the ceiling only the regression fails, and the nightly run reports over-budget values (failing only when a measurement is missing) so a known breach does not turn every run red before it is fixed; a non-zero value against a zero base counts as a regression, and a missing surface result (`web.json` or `desktop.json`) fails the run (#396).
- [delegated 2026-12-26] The nightly soak history is appended to `perf/history.jsonl` on the `perf/history` branch and opened or updated as a pull request by the `history` job of `perf.yml`; the workflow never pushes to `main` (#396).
