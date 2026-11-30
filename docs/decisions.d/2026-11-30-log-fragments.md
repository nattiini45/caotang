---
section: Distribution and licensing
---

- [delegated 2026-11-30] New changelog and decision entries are fragment files (`changelog.d/`, `docs/decisions.d/`) with a front-matter `section`, folded into `CHANGELOG.md` and `docs/decisions.md` by `node tools/fragments.mjs fold` when a release is cut; `pnpm verify` checks every fragment, `tools/release.mjs check` refuses a tag while changelog fragments are unfolded, and repository tests that look for a line read each log as folded. Why: every pull request appended to the same two files, so each merge put every other open pull request into conflict and cost it a full CI and review run.
