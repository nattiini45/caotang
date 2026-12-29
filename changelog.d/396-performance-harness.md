---
section: Added
---

- A performance harness measures cold start, typing latency, longest task and memory on the 300,000-word fixture for the web build and the desktop shell, with budgets in `perf/baseline.json`, an A/B against `main` on every pull request that fails on a regression over 10 % or a 1.5× absolute ceiling, and a nightly three-OS soak recorded in `perf/history.jsonl` (#396).
