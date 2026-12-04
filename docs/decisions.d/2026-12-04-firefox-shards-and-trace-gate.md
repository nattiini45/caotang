---
section: Agent and tools
---

- [delegated 2026-12-04] Firefox's CI shards are balanced by measured duration too: `tools/ci/firefox-shards.mjs` is the same planner WebKit's and Chromium's legs use, over `tools/ci/firefox-durations.json` and four numbered legs. This supersedes only the count-based three-shard Firefox rule: every test still runs exactly once across legs, the separate Modern gate, two workers and the unchanged 40-minute job limit stay. Why: Playwright's `--shard` splits by test count, and a first third of Firefox's suite was cancelled at the limit while it was still passing tests, so the assignment had to follow measured work rather than case counts.

- [delegated 2026-12-04] A turn is recorded only if the tab was recording when it started (#1032). The tab trace drops every turn-scoped record for a turn whose `turn.start` it did not see since recording was last switched on, and the agent controller holds its own state rows until that turn's start has been written. Why: a turn sent with traces off still delivered its last controller rows after the switch came back on, so the Trace tab listed a `0 model calls` turn and the e2e case that expects "No turns traced yet" failed under a slow runner.
