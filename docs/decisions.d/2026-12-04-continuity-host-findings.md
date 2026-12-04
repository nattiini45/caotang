---
section: Agent and tools
---

- [delegated 2026-12-04] `continuity.apply` persists host-model findings only after citation verification: every cited title must resolve to exactly one document in the briefed scope, and its quote must occur exactly once, verbatim, in a cited document. Once verified, findings are derived state: the apply writes one `llm` run in the existing review categories (`timeline` as timeline-plot, `characters` as characterization, `props` and `custom` as factual) and upserts the findings without confirmation, changing no manuscript or codex text and making no undo entry; dismissal and fixed verdicts remain writer decisions in the existing findings lifecycle. Why: the legacy continuity reply names titles and one quoted span, while `coherence.json` needs document ids and exact offsets, so unverified model citations must never enter the project.
