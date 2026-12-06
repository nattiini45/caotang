---
section: Project format and storage
---

- A bundle import and export carries `sources.json` as bytes rather than decoded text, so even a damaged shelf survives the round trip byte-for-byte for the ordinary recovery path to judge after import [delegated 2026-12-06] (#833).
