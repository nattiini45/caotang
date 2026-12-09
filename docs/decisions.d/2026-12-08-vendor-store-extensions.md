---
section: Project format and storage
---

- The raw `vendor-store` chunk cap rises to 745,000 bytes for the `extension.install`, `extension.setEnabled` and `extension.remove` commands (#62): 737.6 kB raw measured on the rebase onto main after the first-load slimming, where that main measures 736.3 kB and the store package's own source is unchanged — what grows is the tree-shaken residue the new command surface references. The first-load ceiling stays at 1,127,000 bytes gzip (1,118.7 kB measured). Why: what remains after the applies, the staging and the whole interface were kept in lazy chunks is the irreducible cost of three rows in the command surface, and the feature is the spec's own (extensions.md §4). [bundle-raise rule 2026-12-08]
