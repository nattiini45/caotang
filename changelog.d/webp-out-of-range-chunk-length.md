---
section: Fixed
---

- A WebP with an out-of-range chunk length no longer hangs the import: it is refused instead of clamped, so the metadata strip never returns bytes it could not walk.
