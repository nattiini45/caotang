---
section: MCP server and client
---

- MCP resources and prompts stay writer-picked: a resource is read only after the writer picks it, and a connected-server prompt's returned messages are shown in full before the writer sends them; attachments are verbatim untrusted data in L7, never trimmed, with at most eight per turn so an interrupted run can be replayed exactly [delegated 2026-12-06] (#77).
