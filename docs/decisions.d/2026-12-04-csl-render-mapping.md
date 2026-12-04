---
section: Export
---

- A citation renders to the prose pipeline's `Run[]` with two substitutions, because `Run` carries no small caps or underline and a citation needs no new inline type: small caps become upper case and underline becomes `em` [delegated 2026-12-04] (#426).
- CSL's `disambiguate-add-names`, `disambiguate-add-givenname` and `collapse` are read but not applied by `@caotang/csl`, and `renderDocument` names them in `unsupported` so a compile log can say which part of a style it did not apply, rather than rendering a citation cluster that looks right and is not [delegated 2026-12-04] (#426).
