---
section: Agent and tools
---

- Source pins join the one-request pin mechanism as their own bounded list (`pinnedSourcesPerTurn` 3) rather than sharing the three document-pin slots, ordered by stable id after the document pins: the shelf's limit constant predates the design and reading the two bounds as separate keeps a document-heavy request from squeezing a source out. Source pins and writer exclusions of them mirror the document rules; a pin for a source the shelf does not hold vanishes as a document pin for a missing node does. [delegated 2026-12-08 — sources-and-evidence.md §4.1]
- `AgentTask.attachments` widens structurally rather than by a discriminant on the existing MCP resource shape: old v3 turn records carry no `kind`, so narrowing reads `sourceId`/`recordId` presence and everything else stays an MCP resource, and no migration touches the run log. The three-attachment bound counts source passages and record excerpts across both kinds; MCP resources keep their own existing rules. [delegated 2026-12-08 — sources-and-evidence.md §4.1]
