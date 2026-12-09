---
section: Agent and tools
---

- A Claude Code plugin imports as an ordinary extension bundle through a synthesis step: its skills come over unchanged, its commands become user-only skills, a remote MCP server becomes a suggestion without any credential, and everything else — agents, shell hooks, stdio servers, LSP servers, unknown parts and the front-matter keys the import does not carry — is listed on the card as skipped, never dropped silently. The bundle pin covers the synthesised bytes, so one plugin pins one way on every import (#62).
