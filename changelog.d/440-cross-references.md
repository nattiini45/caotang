---
section: Added
---

- Cross-references in a compile: label a figure `{#fig:name}`, a table caption `{#tbl:name}` or a heading `{#clause:name}` (or `{#sec:name}`), and write `@fig:name` in the text; the compile resolves it to `Figure 3`, `Table 2` or `Clause 14.2`. Labelled captions are numbered — with Word `SEQ` fields in Word files — Word, Markdown and plain text add a list of figures and a list of tables, and a new coherence check, `reference.unresolved`, warns about a reference that names no label (#440).
