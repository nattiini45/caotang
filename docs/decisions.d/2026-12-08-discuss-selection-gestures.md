---
section: Agent and tools
---

- A passage attachment's address counts pages 1-based — as the reader shows them and a writer cites them — not by the projection's 0-based storage index. The locator the assembly prints (`p. 12`) is the same number, so the page the writer reads in the prompt preview, the page in the envelope and the page a read or cite call names are one coordinate; conversion to the 0-based index happens inside the read tools, at the boundary that already knows the projection. [delegated 2026-12-08 — sources-and-evidence.md §4.1]
- A turn carrying a passage or record-excerpt attachment is tainted exactly like one carrying an MCP resource. The envelope is what makes the bytes safe to read; the taint is what keeps a write the passage smuggled in from passing under Accept edits or Auto, and a passage is imported file bytes either way. [delegated 2026-12-08 — sources-and-evidence.md §4.1]
