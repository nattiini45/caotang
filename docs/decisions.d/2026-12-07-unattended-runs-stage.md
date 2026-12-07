---
section: Agent and tools
---

- An unattended run never approves a card: it stages every write for review in the Inbox, write-auto steps apply only when the writer ticks it for that run, and external writes are refused. The planner is told the truth about a deferred step — "staged for the writer's review, not applied" — rather than the `NOT_RUN` a cancellation carries. [delegated 2026-12-07]
