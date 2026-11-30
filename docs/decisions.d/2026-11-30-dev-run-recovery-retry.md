---
section: Agent and tools
---

- In the dev server a failed run-recovery load is retried by importing the source module with a fresh query, as the build does with its chunk URL; Vitest keeps the ordinary import, so its module mocks still apply. [owner 2026-11-30; #591]
