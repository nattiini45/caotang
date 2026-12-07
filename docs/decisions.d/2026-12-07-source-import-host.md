---
section: Project format and storage
---

- The desktop session owns source-import staging and artifact writes: extraction stays lazy in the PDF worker, staging tokens are project-scoped memory only, and command parameters never carry bytes [delegated 2026-12-07] (#833).
- Folder saves copy missing immutable source artifacts from the runtime mirror before writing shelf metadata; a same-named artifact with different bytes is a collision, not an overwrite [delegated 2026-12-07] (#833).
- The runtime artifact filesystem is bound lazily and small shared lazy modules are grouped, so the import path fits the fixed JavaScript ceilings without moving extraction or artifact writes into startup [delegated 2026-12-07] (#833).
