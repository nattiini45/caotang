---
section: Agent and tools
---

- [delegated 2026-12-09] The source read tools count positions in reading order rather than pages, so the model uses one shape of call for every kind: a PDF's positions are its pages, a block kind's positions are its blocks in file order, and spans, hits, observations and cite params carry the unit's address — `page` or `block` — exactly as the anchor does, because the model copies values between the rows and the two numbering schemes can never drift apart (sources-and-evidence.md §4.2, §5.1).
