---
section: MCP server and client
---

- [delegated 2026-12-09] A project may carry an extension in `.agents/extensions/<name>/`, but never the consent to it: the folder round-trips byte-for-byte with saves, copies, exports and bundles, the app never writes into it, and an extension the writer has not reviewed is inactive and named in a banner. The review opens the normal install card over the carried bytes, saying in plain words that approving installs the extension for every project on this machine and naming the project it came from; a different pin under an installed name is the update's diff card, and the consent record stays app-scoped with no project key. Why: Captain Patrick's decision on #62 (Reading A) — approval installs at app scope as §3.4 and §7 are written, and project-scoped activation is not built.
