---
section: Project format and storage
---

- A project folder and its stored copy are the same book for opening only when their source shelf files are byte-identical; otherwise the writer chooses which version to keep rather than losing a shelf or artifact silently [delegated 2026-12-06] (#833).
- Folder source artifacts copy into the runtime store one file at a time rather than as one in-memory shelf snapshot, because a shelf may hold many bounded but large PDFs [delegated 2026-12-06] (#833).
