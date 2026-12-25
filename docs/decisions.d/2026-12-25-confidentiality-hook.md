---
section: Providers
---

- A `provider.before` hook event with a `confidentiality` check carries a project's local-only provider lock and party pseudonym map. The gateway reads the policy from the open project's hooks before each call, refuses a non-local target before any key reveal or socket, and applies the map around cloud calls only. The map is hook data in the manifest and holds names only, never a key or token. [delegated 2026-12-25]
