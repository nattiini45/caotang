---
section: Fixed
---

- Markdown imports preserve valid YAML keys outside the project-format subset in notes, decode TOML basic-string escapes, leave literal footnote syntax in code unchanged, and keep nested archive folders as nested chapters (#942, #943, #944, #945).
- A one-note Bear `.bear2bk` backup is recognised as a backup and keeps its Bear dates in Research (#953).
- Kanka HEIC photos convert where the browser can read them; elsewhere only those photos are skipped as named losses (#901).
- Word imports no longer corrupt plain text around generated hyperlinks (#902).
- HTML imports keep blockquote and list-item paragraph boundaries and keep table text from becoming active Markdown (#827).
