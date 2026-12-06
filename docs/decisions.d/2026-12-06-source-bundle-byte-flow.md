---
section: Project format and storage
---

- A bundle import and export carries `sources.json` as bytes rather than decoded text, so even a damaged shelf survives the round trip byte-for-byte for the ordinary recovery path to judge after import [delegated 2026-12-06] (#833).
- Foreign files beneath `sources/` are preserved where they are but are not bundle artifacts, because the bundle carries only the flat opaque-id source originals and projections the shelf owns [delegated 2026-12-06] (#833).
