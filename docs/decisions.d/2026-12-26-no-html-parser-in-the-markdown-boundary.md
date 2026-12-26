---
section: Editor
---

- The Markdown boundary ships no HTML parser: the pinned `@handlewithcare/remark-prosemirror` is patched so its stock raw-HTML handler, which Caotang's own replaces, no longer imports one; `htmlHandlers` is not supported [delegated 2026-12-26].
