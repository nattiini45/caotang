---
section: Imports
---

- [delegated 2026-12-01] An inline imported picture shows in the preview text pane as its alt text, or **Picture** when the alt is empty (#949). Why: the internal `import:` token is commit machinery, not writer-facing content; the underlying body keeps the token so the commit can resolve it to the stored asset.
