---
section: Project format and storage
---

- `source.import` and `source.importBatch` carry only a staging token, file name and `via`; original PDF bytes and their reading projection stay in the host's staging port and never become command params [delegated 2026-12-07] (#833).
- The source import applies are an explicit composition-root registration while no host can yet stage and write source artifacts, so the commands stay descriptor-only rather than shipping an unreachable apply [delegated 2026-12-07] (#833).
