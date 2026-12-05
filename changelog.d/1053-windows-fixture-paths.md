---
section: Fixed
---

- **The Scrivener import suite passes on Windows again (#1053).** It turned its fixture URL into a path with `fileURLToPath` instead of reading the URL's `pathname`, and a repo-level test now fails on any file that reads `.pathname` off an `import.meta.url` URL.
