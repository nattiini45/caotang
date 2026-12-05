---
section: Added
---

- External MCP agents can stage writes in an agent session and commit them as one reviewed change: one confirmation, one save and one undo group. Direct writes outside a session stay available only through the explicit `--direct-writes` opt-in.
