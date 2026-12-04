---
section: Distribution and licensing
---

- A hall's starter adds the `hall.apply` apply to the project store, measured at 728.0 kB raw in the `vendor-store` first-load chunk against 719.1 kB on main, so that chunk's cap moves to 736,000 bytes [delegated 2026-12-04]. The apply reuses the store's own node, filter and hook helpers and validates each part through the command it stands for, so no second validator ships; the hall definitions are fetched files, and the first-load gzip ceiling does not move.
