---
section: Project format and storage
---

- `source.rename` and `source.setMeta` are ordinary project commands: a no-op rename or metadata patch is refused, `null` clears an editable metadata field, and one undo restores the source shelf as it was [delegated 2026-12-07] (#833).
- Source metadata years use the citation year range of 1 to 2200, so a shelf record and a codex citation cannot disagree about what a year is (#833).
- Source tags share the shelf annotation tag limit of 80 characters each so editable shelf metadata stays bounded and portable (#833).
- The Sources view responds to the width of its own centre pane rather than the whole viewport; when the reader and inspector cannot keep a usable measure beside the shelf, they stack in one scrollable column (#833).
