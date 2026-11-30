---
section: Changed
---

- **Changelog and decision entries are fragment files.** A pull request adds `changelog.d/<issue>-<slug>.md` or `docs/decisions.d/<date>-<slug>.md` instead of appending to `CHANGELOG.md` or `docs/decisions.md`, so open pull requests no longer conflict over those two files; `node tools/fragments.mjs fold` folds them in at release time, and the MCP release refuses a tag while changelog fragments are still unfolded.
