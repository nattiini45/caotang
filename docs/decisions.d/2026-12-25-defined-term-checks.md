---
section: Coherence
---

- Defined-term checks read only codex `term` entries: a term's spellings are its name and aliases, its definition is the `definition` detail field, and the place it is defined is the earliest declared `sources` entry in a scanned document. Where no definition source is declared the check notes it and compares nothing; no definition or use is inferred from the prose. Five ids are appended to the registry (`term.used-not-defined`, `term.defined-not-used`, `term.defined-twice`, `term.capitalisation`, `term.used-before-definition`), each with a `coherence.term.*` message reference and a type label ([coherence.md](../architecture/coherence.md) §5.1, §5.4). [delegated 2026-12-25]
