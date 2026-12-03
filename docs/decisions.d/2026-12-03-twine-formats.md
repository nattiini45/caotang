---
section: Imports
---

- Twine's shared `[[…]]` link syntax is portable across story formats, so imports keep it as choices everywhere while only the named format's own logic is stripped; published Twine HTML is scanned as inert text in the import worker, never as a document that can run scripts (#285).
- Twine's format-aware reader and published-HTML archive parsing are on-use code: measured at 9,616,422 bytes of JavaScript on the merge with the tabbed-window work, they fit inside that work's all-JavaScript ceiling, while the fixed first-load ceiling stays unchanged at 1,118,993 bytes gzip (#285).
