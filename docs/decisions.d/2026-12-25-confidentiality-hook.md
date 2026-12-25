---
section: Providers
---

- A `provider.before` hook event with a `confidentiality` check carries a project's local-only provider lock and party pseudonym map; the event accepts only that check, and its `localOnly` lock refuses a non-local call whatever `onBlock` says. The gateway reads the policy from the open project's hooks before each call (installed at project open and cleared at close in the app and the SDK), refuses a non-local target before any key reveal or socket, applies the map around cloud calls only with case- and composition-insensitive whole-word matching, and refuses what it cannot rewrite (a tool name, opaque reasoning). The map is hook data in the manifest and holds names only, never a key or token. [delegated 2026-12-25]
