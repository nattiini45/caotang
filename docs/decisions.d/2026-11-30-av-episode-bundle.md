---
section: Distribution and licensing
---

- [bundle-raise rule 2026-11-30] The all-JavaScript ceiling is 9,425,000 bytes for the AV episode view: 9,337,745 bytes measured, plus about 1%. The growth is the lazy `ScriptView` chunk (10.5 kB raw), the ui-sdk segmented control it uses (4.2 kB raw) and the English catalogue strings; the parser stays in the existing on-use script chunk, the route and create menu do not import it, the view stylesheet is a separate on-use chunk, and no dependency was added.
