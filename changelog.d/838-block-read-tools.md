---
section: Added
---

- The agent reads a pinned plain-text source as it reads a PDF: `source.list` maps its blocks as positions in reading order, `source.read` returns a position range, `source.search` finds passages in it, and `source.cite` verifies a quote against a block — and the citation chip opens the block reader at the passage.
