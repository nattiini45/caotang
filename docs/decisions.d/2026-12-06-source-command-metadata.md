---
section: Project format and storage
---

- `source.annotate` takes `{ops}` as one batch of create, update and delete operations, and `source.delete` takes `{sourceId, deleteCitations?}`; citation annotations refuse deletion unless `deleteCitations` is true, and a created anchor is refused when its hashes do not name the source record’s saved bytes and reading projection. Source metadata is project state, while original bytes and reading projections remain artifact files and never enter command params. The source commands split validation at the lazy boundary: the startup descriptor closes the envelope, and the lazy apply re-runs the full pure validator before its first write, preserving zero partial effects without putting the whole schema in the first load [delegated 2026-12-06] (#833).
