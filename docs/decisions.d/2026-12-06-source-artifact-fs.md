---
section: Project format and storage
---

- The runtime source artifact set has an artifact-filesystem binding, so shelf rotation and projection writes can use one file row at a time instead of copying every source artifact on each save [delegated 2026-12-06] (#833).
