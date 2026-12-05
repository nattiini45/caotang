---
section: Project format and storage
---

- A browser project keeps the source shelf and its flat artifacts as byte-exact runtime-store data, while a folder project treats that copy as the mirror of the project files; runtime artifacts are one row per file so unrelated saves do not rewrite binary originals [delegated 2026-12-05] (#833).
