---
section: Imports
---

- Twine's shared `[[…]]` link syntax is portable across story formats, so imports keep it as choices everywhere while only the named format's own logic is stripped; published Twine HTML is scanned as inert text in the import worker, never as a document that can run scripts (#285).
- Twine's format-aware reader and published-HTML archive parsing are on-use code: measured at 9,618,819 bytes of JavaScript on the merge with the video-prompt work, they fit inside that work's all-JavaScript ceiling, while first load stays 1,119,745 bytes gzip under its fixed ceiling (#285).
