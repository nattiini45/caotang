---
section: Command bus and undo
---

- A command descriptor carries its own closed key set (`params`) and node footprint (`footprint`), and `DECLARED_PARAMS` and `FOOTPRINT_CLASS` are derived from the descriptors rather than kept as parallel hand-written tables. A descriptor without `params` keeps its row in `packages/bus/src/declared-rows.ts` until the row moves onto it. A command with no `footprint` is `global` (a view command is `none`), so a new command no longer has to be classified by hand to compile; global is the answer the table already gave every unclassified command. [delegated 2026-12-10]
- On 2026-12-19 the transitional `packages/bus/src/declared-rows.ts` was removed: every command descriptor carries its own `params`, and `DECLARED_PARAMS` derives only from each descriptor's own `params` (see `docs/architecture/command-bus.md`).
