---
section: Export
---

- Citations use Caotang's own engine for a closed CSL 1.0.2 subset (`@caotang/csl`, csl.md), not a citeproc. The subset takes multi-key `cs:sort`, every CSL variable in an element of its kind and every `choose` condition including `position`, because each of the six shipped styles needs them; `cs:institution`, `cs:institution-part`, `cs:alternative`, `cs:name-part`, seasons, eras, raw dates and unknown elements and variables are refused by name [delegated 2026-12-04] (#426).
