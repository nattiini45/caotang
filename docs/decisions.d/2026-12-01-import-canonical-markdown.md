---
section: Imports
---

- The shared import preview writes every prose document body and codex page body through the editor's canonical Markdown load/save pair before building `binder.importTree`; screenplay, AV-script and comic-script bodies are not Markdown and stay byte for byte as their readers wrote them. Why: a normalization write on first open must belong to the import's one undo step, not become a separate write that Undo reaches first (#950). [delegated 2026-12-01]
