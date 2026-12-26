---
section: Added
---

- A quick scan now finds placeholders left in the text — `[Party to confirm]`, `NTD:`, `TODO`, `TBD`, `XX`, `[insert …]` and `____` — as a warning finding on the Findings tab that quotes the line it is on.
- Projects started from the Professional hall carry a default `export.before` hook, **No placeholders before compile**, that blocks compiling while a selected document holds one of those placeholders, or when the selection is too large to sweep; the compile dialog offers **Compile anyway**, and the hook can be edited or deleted in Settings › Hooks.
