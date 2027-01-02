---
section: Project format and storage
---

- The raw `vendor-store` chunk cap rises to 801,000 bytes and `package-shared` to 550,000 for the Word redline's review (#439): 792,539 and 544,428 bytes raw measured on this branch over main 2207edc28, where main measures 780,472 and 541,799. What grows is `review.set`'s apply, the manifest's read and write of the additive `review` key, the entry reader the project validator runs on every load, and the descriptor the bus registers at start. Tried first: marking `packages/review` side-effect-free in the build's tree-shaking changed no byte of the build (measured); the validator, the manifest writer and the registry are on the project-load path, so none of them can load on use. The first-load ceiling stays at 1,131,000 bytes gzip (1,115.2 kB measured, main 1,108.2 kB) and all JS at 11,845,000 bytes (11,684.9 kB measured). [bundle-raise rule 2027-01-01]
