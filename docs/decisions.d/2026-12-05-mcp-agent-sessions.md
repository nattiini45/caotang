---
section: Agent and tools
---

- External harnesses stage writes in a session and commit once: one confirmation, one save, one undo group; sessions live in memory only and end with the process. A direct write outside a session is an explicit opt-in (`--direct-writes` or `CAOTANG_MCP_ALLOW_DIRECT_WRITES=true`) and is off by default. [owner]
