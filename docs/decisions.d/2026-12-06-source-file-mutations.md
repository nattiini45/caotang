---
section: Project format and storage
---

- Source artifacts are addressable one row at a time in the runtime store: reads and path listings do not migrate a database that has no artifact store, and write/removal batches touch only their own rows in one transaction [delegated 2026-12-06] (#833).
